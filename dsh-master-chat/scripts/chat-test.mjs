/**
 * Orchestration tests: create, send, wait, read, stop.
 *
 * Every case runs against the fake host, so the assertions are about the calls
 * the plugin makes and the records it keeps — not about a model, a disk or a
 * session log being there.
 */
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as chat from '../lib/chat.js';
import { openChatStore } from '../lib/store.js';
import { assert, assertEqual, assertRejects, run, test } from './assert.mjs';
import { assistantEvent, createFakeHost, userMessage } from './fake-harness.mjs';

/**
 * One host plus a real link table in a throwaway directory.
 *
 * @returns `{host, store, runtime, dir, cleanup}`.
 */
async function setup(options = {}) {
	const host = await createFakeHost();
	const dir = await mkdtemp(path.join(tmpdir(), 'master-chat-chat-'));
	const store = await openChatStore({ file: path.join(dir, 'links.json') });
	const runtime = {
		agents: host.ctx.agents,
		agentPresets: host.ctx.agentPresets,
		agentDefaultModel: host.ctx.agentDefaultModel,
		sessionController: host.ctx.sessionController,
		sessionTitle: host.ctx.sessionTitle,
		sessionQuery: host.ctx.sessionQuery,
		workspaceRegistry: host.ctx.workspaceRegistry,
		logger: host.ctx.logger,
		watchers: new Map(),
		questions: new Map()
	};
	return {
		host,
		store,
		runtime,
		dir,
		async cleanup() {
			await store.flush().catch(() => {});
			await host.close();
			await rm(dir, { recursive: true, force: true });
		}
	};
}

/** A master chat with a folder. */
function master(host, sessionId = 'session-master', cwd = host.root) {
	return host.makeSession(sessionId, { cwd, agentPreset: 'default' });
}

test('extractPreview returns the last thing the chat said', async () => {
	const events = [
		assistantEvent('first answer', 1),
		{ type: 'user/message', seq: 2, time: 2, data: userMessage('do more') },
		assistantEvent('   ', 3),
		assistantEvent('second answer', 4)
	];
	assertEqual(chat.extractPreview(events), 'second answer', 'last non-empty answer');
	assertEqual(chat.extractPreview([]), undefined, 'no events, no preview');
	assertEqual(chat.extractPreview([assistantEvent('', 1)]), undefined, 'an empty answer is not a preview');
});

test('extractPreview bounds what it returns', async () => {
	const preview = chat.extractPreview([assistantEvent('x'.repeat(10_000), 1)]);
	assertEqual(preview.length, 1_200, 'preview is capped');
});

test('extractMessages keeps the instruction and the answers, oldest first', async () => {
	const events = [
		{ type: 'user/message', seq: 1, time: 1, data: userMessage('build the parser') },
		assistantEvent('working on it', 2),
		// An injected message is not the chat's instruction; the master did not write it.
		{ type: 'user/message', seq: 3, time: 3, data: { ...userMessage('context injection'), source: { kind: 'system' } } },
		assistantEvent('done', 4)
	];
	assertEqual(
		chat.extractMessages(events, 6),
		[
			{ role: 'user', text: 'build the parser', at: 1 },
			{ role: 'assistant', text: 'working on it', at: 2 },
			{ role: 'assistant', text: 'done', at: 4 }
		],
		'messages'
	);
	assertEqual(chat.extractMessages(events, 1).map((message) => message.text), ['build the parser', 'done'], 'limit keeps the newest answer');
	assertEqual(chat.extractMessages([], 3), [], 'empty log');
});

test('ensureWorkspace reuses a registered folder and creates a missing one', async () => {
	const { host, runtime, cleanup } = await setup();
	try {
		const existing = await runtime.workspaceRegistry.create(host.root);
		assertEqual((await chat.ensureWorkspace(runtime, host.root)).id, existing.id, 'the same folder is the same workspace');

		const fresh = path.join(host.root, 'nested', 'project');
		const workspace = await chat.ensureWorkspace(runtime, fresh);
		assertEqual(workspace.path, fresh, 'workspace path');
		const info = await stat(fresh);
		assert(info.isDirectory(), 'the folder was created');
	} finally {
		await cleanup();
	}
});

test('depthOf reads the link table, then the session header', async () => {
	const { host, store, runtime, cleanup } = await setup();
	try {
		master(host);
		store.upsert({ id: 'session-chat-a', parentId: 'session-master', depth: 2 });
		assertEqual(chat.depthOf(runtime, store, 'session-chat-a'), 2, 'from the link');
		const child = host.makeSession('session-chat-b', { cwd: host.root, delegationDepth: 1 });
		assert(child !== undefined, 'session exists');
		assertEqual(chat.depthOf(runtime, store, 'session-chat-b'), 1, 'from the header');
		assertEqual(chat.depthOf(runtime, store, 'session-master'), 0, 'a top-level chat is depth 0');
	} finally {
		await cleanup();
	}
});

test('createChild creates an ordinary chat and starts it once', async () => {
	const { host, store, runtime, cleanup } = await setup();
	try {
		master(host);
		const link = await chat.createChild(runtime, store, {
			parentId: 'session-master',
			task: 'Build the parser',
			title: 'Parser',
			maxDepth: 3,
			maxChildren: 24
		});

		assert(link.id.startsWith('session-chat-'), `session id has the plugin prefix: ${link.id}`);
		const request = host.state.creates[0];
		assertEqual(request.meta.cwd, host.root, 'the child works in the parent folder');
		assertEqual(request.meta.parentSession, 'session-master', 'the lineage points at the master');
		assertEqual(request.meta.delegationDepth, 1, 'depth is one below the master');
		assertEqual(request.meta.agentPreset, 'default', 'the preset is inherited');
		assertEqual(request.meta.origin, undefined, 'the child is NOT a subagent');
		assertEqual(host.state.mounted, ['default'], 'the preset was mounted');
		assertEqual(host.state.renames, [{ sessionId: link.id, title: 'Parser' }], 'the title was set');
		assertEqual(host.state.workspaces[0].sessionIds, [link.id], 'the session was attached to the folder');

		assertEqual(host.state.followups.length, 1, 'exactly one followup');
		const followup = host.state.followups[0];
		assertEqual(followup.sessionId, link.id, 'the followup went to the child');
		assertEqual(followup.message.content, [{ type: 'text', text: 'Build the parser' }], 'the task is the message');
		assertEqual(followup.message.source.kind, 'user', 'the task reads as a user message');
		assertEqual(followup.message.source.masterSessionId, 'session-master', 'the message records the master');

		const stored = store.get(link.id);
		assertEqual(stored.parentId, 'session-master', 'stored parent');
		assertEqual(stored.title, 'Parser', 'stored title');
		assertEqual(stored.depth, 1, 'stored depth');
		assertEqual(stored.workspace, host.root, 'stored folder');
		assertEqual(stored.status, 'running', 'a started chat is running');
		assertEqual(stored.origin, 'tool', 'stored origin');
	} finally {
		await cleanup();
	}
});

test('createChild without a task creates an idle chat', async () => {
	const { host, store, runtime, cleanup } = await setup();
	try {
		master(host);
		const link = await chat.createChild(runtime, store, { parentId: 'session-master', maxDepth: 3 });
		assertEqual(host.state.followups.length, 0, 'nothing was started');
		assertEqual(store.get(link.id).status, 'idle', 'the chat is idle');
	} finally {
		await cleanup();
	}
});

test('createChild honors the depth and count limits', async () => {
	const { host, store, runtime, cleanup } = await setup();
	try {
		master(host);
		store.upsert({ id: 'session-chat-deep', parentId: 'session-master', depth: 3 });
		await assertRejects(
			() => chat.createChild(runtime, store, { parentId: 'session-chat-deep', task: 'x', maxDepth: 3 }),
			/chats may nest at most 3 level/,
			'depth limit'
		);

		store.upsert({ id: 'session-chat-b', parentId: 'session-master', depth: 1 });
		await assertRejects(
			() => chat.createChild(runtime, store, { parentId: 'session-master', task: 'x', maxDepth: 3, maxChildren: 2 }),
			/already has 2 child chat/,
			'child limit'
		);
		assertEqual(host.state.creates.length, 0, 'a refused call creates nothing');
	} finally {
		await cleanup();
	}
});

test('createChild needs a folder', async () => {
	const { host, store, runtime, cleanup } = await setup();
	try {
		// A caller with no header cwd and no explicit workspace.
		const bare = host.makeSession('session-bare', {});
		bare.session.header.cwd = undefined;
		await assertRejects(
			() => chat.createChild(runtime, store, { parentId: 'session-bare', task: 'x' }),
			/no folder for the new chat/,
			'missing folder'
		);
	} finally {
		await cleanup();
	}
});

test('a failed create leaves no record, no attachment and no live chat', async () => {
	const { host, store, runtime, cleanup } = await setup();
	try {
		master(host);
		const original = runtime.workspaceRegistry.create;
		runtime.workspaceRegistry.create = async (dir) => {
			const workspace = await original(dir);
			workspace.attachSession = async () => {
				throw new Error('disk went away');
			};
			return workspace;
		};
		await assertRejects(
			() => chat.createChild(runtime, store, { parentId: 'session-master', task: 'x' }),
			/disk went away/,
			'the failure surfaces'
		);
		assertEqual(store.list(), [], 'no ghost record');
		assertEqual(host.state.disposed.length, 1, 'the half-created chat was disposed');
		assertEqual([...host.state.agents.keys()], ['session-master'], 'no live chat is left behind');
	} finally {
		await cleanup();
	}
});

test('a chat that cannot be titled is still created', async () => {
	const { host, store, runtime, cleanup } = await setup();
	try {
		master(host);
		host.ctx.sessionTitle.rename = () => {
			throw new Error('title service is down');
		};
		const link = await chat.createChild(runtime, store, { parentId: 'session-master', task: 'x', title: 'Broken title' });
		assert(store.get(link.id) !== undefined, 'the chat survives a cosmetic failure');
		assert(
			host.state.logs.some((entry) => entry.level === 'warn' && entry.message.includes('could not title')),
			'the failure is logged'
		);
	} finally {
		await cleanup();
	}
});

test('sendToChild queues one message through the composer path', async () => {
	const { host, store, runtime, cleanup } = await setup();
	try {
		master(host);
		const link = await chat.createChild(runtime, store, { parentId: 'session-master', task: 'first' });
		host.finish(link.id);
		await chat.sendToChild(runtime, store, { sessionId: link.id, text: 'second' });
		const prompt = host.state.prompts[0];
		assertEqual(prompt.sessionId, link.id, 'target chat');
		assertEqual(prompt.mode, 'queue', 'queued, not steered');
		assertEqual(prompt.content, [{ type: 'text', text: 'second' }], 'the message text');
		assertEqual(store.get(link.id).status, 'running', 'the chat is running again');
	} finally {
		await cleanup();
	}
});

test('sendToChild steers a message straight into the current turn when asked', async () => {
	const { host, store, runtime, cleanup } = await setup();
	try {
		master(host);
		const link = await chat.createChild(runtime, store, { parentId: 'session-master', task: 'first' });
		host.finish(link.id);
		const followups = host.state.followups.length;
		await chat.sendToChild(runtime, store, { sessionId: link.id, text: 'change course', mode: 'steer' });
		const prompt = host.state.prompts.at(-1);
		assertEqual(prompt.sessionId, link.id, 'target chat');
		assertEqual(prompt.mode, 'steer', 'steered, not queued');
		assertEqual(host.state.steers.length, 1, 'the agent was steered directly');
		assertEqual(
			host.state.steers[0].message.content,
			[{ type: 'text', text: 'change course' }],
			'the steered text'
		);
		assertEqual(host.state.followups.length, followups, 'nothing was queued as a new turn');
		assertEqual(store.get(link.id).status, 'running', 'the chat is running');
	} finally {
		await cleanup();
	}
});

test('sendToChild rejects an unknown delivery mode', async () => {
	const { host, store, runtime, cleanup } = await setup();
	try {
		master(host);
		const link = await chat.createChild(runtime, store, { parentId: 'session-master', task: 'first' });
		host.finish(link.id);
		await assertRejects(
			() => chat.sendToChild(runtime, store, { sessionId: link.id, text: 'x', mode: 'later' }),
			/unknown delivery mode "later"/,
			'invalid mode'
		);
	} finally {
		await cleanup();
	}
});

test('sendToChild reports a chat that no longer exists', async () => {
	const { host, store, runtime, cleanup } = await setup();
	try {
		master(host);
		store.upsert({ id: 'session-chat-gone', parentId: 'session-master', depth: 1 });
		await assertRejects(
			() => chat.sendToChild(runtime, store, { sessionId: 'session-chat-gone', text: 'hello' }),
			/no longer exists/,
			'missing chat'
		);
		assertEqual(store.get('session-chat-gone').lastError, 'this chat no longer exists', 'the reason is recorded');
	} finally {
		await cleanup();
	}
});

test('sendToChild refuses an archived chat', async () => {
	const { host, store, runtime, cleanup } = await setup();
	try {
		master(host);
		store.upsert({ id: 'session-chat-a', parentId: 'session-master', depth: 1 });
		host.state.archived.push('session-chat-a');
		await assertRejects(
			() => chat.sendToChild(runtime, store, { sessionId: 'session-chat-a', text: 'hello' }),
			/is archived/,
			'archived chat'
		);
	} finally {
		await cleanup();
	}
});

test('waitForChild returns at once when the chat is not working', async () => {
	const { host, store, runtime, cleanup } = await setup();
	try {
		master(host);
		const link = await chat.createChild(runtime, store, { parentId: 'session-master' });
		const outcome = await chat.waitForChild(runtime, store, { sessionId: link.id, timeoutMs: 1_000 });
		assertEqual(outcome, { status: 'idle', timedOut: false }, 'idle immediately');
	} finally {
		await cleanup();
	}
});

test('waitForChild returns when the chat finishes', async () => {
	const { host, store, runtime, cleanup } = await setup();
	try {
		master(host);
		const link = await chat.createChild(runtime, store, { parentId: 'session-master', task: 'work' });
		host.emit(link.id, assistantEvent('the answer', 5));
		setTimeout(() => host.finish(link.id), 10);
		const outcome = await chat.waitForChild(runtime, store, { sessionId: link.id, timeoutMs: 5_000 });
		assertEqual(outcome, { status: 'idle', timedOut: false }, 'finished');
		assertEqual(store.get(link.id).preview, 'the answer', 'the answer was captured');
	} finally {
		await cleanup();
	}
});

test('waitForChild reports a timeout while the chat keeps working', async () => {
	const { host, store, runtime, cleanup } = await setup();
	try {
		master(host);
		const link = await chat.createChild(runtime, store, { parentId: 'session-master', task: 'slow work' });
		const outcome = await chat.waitForChild(runtime, store, { sessionId: link.id, timeoutMs: 1_000 });
		assertEqual(outcome, { status: 'running', timedOut: true }, 'still running');
		host.finish(link.id);
	} finally {
		await cleanup();
	}
});

test('waitForChild stops on the caller abort', async () => {
	const { host, store, runtime, cleanup } = await setup();
	try {
		master(host);
		const link = await chat.createChild(runtime, store, { parentId: 'session-master', task: 'slow work' });
		const controller = new AbortController();
		setTimeout(() => controller.abort(), 20);
		await assertRejects(
			() => chat.waitForChild(runtime, store, { sessionId: link.id, timeoutMs: 5_000, signal: controller.signal }),
			/abort/i,
			'the abort surfaces'
		);
		host.finish(link.id);
	} finally {
		await cleanup();
	}
});

test('readChild returns the instruction and the answers', async () => {
	const { host, store, runtime, cleanup } = await setup();
	try {
		master(host);
		const link = await chat.createChild(runtime, store, { parentId: 'session-master', task: 'build it' });
		host.emit(link.id, assistantEvent('built it', 9));
		const read = await chat.readChild(runtime, store, { sessionId: link.id, limit: 3 });
		assertEqual(read.messages.map((message) => message.text), ['built it'], 'answers only when no instruction event exists');
		assertEqual(read.preview, 'built it', 'preview');
	} finally {
		await cleanup();
	}
});

test('readChild survives an unreadable log', async () => {
	const { host, store, runtime, cleanup } = await setup();
	try {
		master(host);
		store.upsert({ id: 'session-chat-a', parentId: 'session-master', depth: 1, preview: 'stored answer' });
		host.ctx.sessionQuery.readSession = async () => {
			throw new Error('log is corrupt');
		};
		const read = await chat.readChild(runtime, store, { sessionId: 'session-chat-a' });
		assertEqual(read.messages, [], 'no messages, no throw');
		assertEqual(read.preview, 'stored answer', 'the stored preview stands in');
	} finally {
		await cleanup();
	}
});

test('stopChild cancels a running chat and is quiet otherwise', async () => {
	const { host, store, runtime, cleanup } = await setup();
	try {
		master(host);
		const link = await chat.createChild(runtime, store, { parentId: 'session-master', task: 'work' });
		assertEqual(await chat.stopChild(runtime, store, { sessionId: link.id }), 'idle', 'stopped');
		assertEqual(host.state.cancels, [link.id], 'the harness was asked to cancel');
		assertEqual(store.get(link.id).status, 'idle', 'the record is idle');
		assertEqual(await chat.stopChild(runtime, store, { sessionId: link.id }), 'idle', 'stopping an idle chat is a no-op');
		assertEqual(host.state.cancels.length, 1, 'no second cancel');
	} finally {
		await cleanup();
	}
});

test('resolveTitles reads the batch answer in request order', async () => {
	const { host, store, runtime, cleanup } = await setup();
	try {
		master(host);
		store.upsert({ id: 'session-chat-a', parentId: 'session-master', depth: 1, title: 'Stored' });
		store.upsert({ id: 'session-chat-b', parentId: 'session-master', depth: 1 });
		host.state.titles.set('session-chat-a', 'Generated title');
		const titles = await chat.resolveTitles(runtime, ['session-chat-a', 'session-chat-b']);
		assertEqual(titles.get('session-chat-a'), 'Generated title', 'the live title wins over the stored one');
		assertEqual(titles.has('session-chat-b'), false, 'a chat with no title is absent');
	} finally {
		await cleanup();
	}
});

test('listChildren reports direct children or the whole subtree', async () => {
	const { host, store, runtime, cleanup } = await setup();
	try {
		master(host);
		store.upsert({ id: 'session-chat-a', parentId: 'session-master', depth: 1, title: 'A' });
		store.upsert({ id: 'session-chat-a1', parentId: 'session-chat-a', depth: 2, title: 'A1' });
		const direct = await chat.listChildren(runtime, store, { parentId: 'session-master' });
		assertEqual(direct.map((entry) => entry.id), ['session-chat-a'], 'direct children');
		const all = await chat.listChildren(runtime, store, { parentId: 'session-master', includeDescendants: true });
		assertEqual(all.map((entry) => entry.id), ['session-chat-a', 'session-chat-a1'], 'subtree');
		assertEqual(all[1].depth, 2, 'each entry carries its depth');
	} finally {
		await cleanup();
	}
});

test('a watcher records the answer when a chat settles on its own', async () => {
	const { host, store, runtime, cleanup } = await setup();
	try {
		master(host);
		const link = await chat.createChild(runtime, store, { parentId: 'session-master', task: 'work' });
		assertEqual(host.state.followups.length, 1, 'the chat was started');
		host.emit(link.id, assistantEvent('unsupervised answer', 7));
		host.finish(link.id);
		// The watcher was started by createChild; give it a turn to run.
		await new Promise((resolve) => setTimeout(resolve, 20));
		assertEqual(store.get(link.id).preview, 'unsupervised answer', 'the answer landed without a wait call');
		assertEqual(store.get(link.id).status, 'idle', 'the record settled to idle');
	} finally {
		await cleanup();
	}
});

test('extractFailure reads why a turn died', async () => {
	const failed = [
		assistantEvent('partial', 1),
		{ type: 'turn/end', seq: 2, time: 2, data: { turn: 1, reason: { kind: 'error', error: { message: 'prompt variable "{{model}}" has no value', code: 'UNKNOWN' } } } }
	];
	assertEqual(chat.extractFailure(failed), 'prompt variable "{{model}}" has no value', 'the error message');
	assertEqual(
		chat.extractFailure([{ type: 'turn/end', seq: 1, time: 1, data: { turn: 1, reason: { kind: 'completed' } } }]),
		undefined,
		'a finished turn is not a failure'
	);
	assertEqual(chat.extractFailure([]), undefined, 'no events, no failure');
	assertEqual(chat.extractFailure([{ type: 'turn/end', seq: 1, time: 1, data: { turn: 1, reason: { kind: 'error' } } }]), 'the turn failed', 'an error without a message still says something');
});

test('capturePreview records a failed turn and clears it after a good one', async () => {
	const { host, store, runtime, cleanup } = await setup();
	try {
		master(host);
		const link = await chat.createChild(runtime, store, { parentId: 'session-master', task: 'go' });
		host.emit(link.id, { type: 'turn/end', seq: 1, time: 1, data: { turn: 1, reason: { kind: 'error', error: { message: 'boom' } } } });
		await chat.capturePreview(runtime, store, link.id);
		assertEqual(store.get(link.id).lastError, 'boom', 'the failure is recorded where the panel can show it');
		host.emit(link.id, assistantEvent('all good', 2), { type: 'turn/end', seq: 3, time: 3, data: { turn: 2, reason: { kind: 'completed' } } });
		await chat.capturePreview(runtime, store, link.id);
		assertEqual(store.get(link.id).lastError, undefined, 'a later good turn clears the failure');
		assertEqual(store.get(link.id).preview, 'all good', 'and the answer is recorded');
	} finally {
		await cleanup();
	}
});

test('modelOptionsFor picks the caller choice, then this chat, then the default', async () => {
	const { runtime, cleanup } = await setup();
	try {
		assertEqual(chat.modelOptionsFor(runtime, undefined, 'p', 'm'), { provider: 'p', model: 'm' }, 'an explicit model wins');
		assertEqual(chat.modelOptionsFor(runtime, { options: { provider: 'pp', model: 'mm' } }, undefined, undefined), { provider: 'pp', model: 'mm' }, 'otherwise the model this chat uses');
		assertEqual(
			chat.modelOptionsFor(runtime, { options: { provider: 'pp', model: 'mm', reasoningEffort: 'high' } }, undefined, undefined),
			{ provider: 'pp', model: 'mm', reasoningEffort: 'high' },
			'the reasoning effort comes with it'
		);
		assertEqual(chat.modelOptionsFor(runtime, undefined, undefined, undefined), { provider: 'test-provider', model: 'test-model' }, 'otherwise the deployment default');
		assertEqual(chat.modelOptionsFor({ ...runtime, agentDefaultModel: undefined }, undefined, undefined, undefined), undefined, 'nothing known at all');
	} finally {
		await cleanup();
	}
});

test('createChild always passes a model down', async () => {
	const { host, store, runtime, cleanup } = await setup();
	try {
		master(host);
		await chat.createChild(runtime, store, { parentId: 'session-master', task: 'work' });
		// A chat created with no model cannot assemble its prompt at all: the
		// deployment persona references `{{model}}` and its first turn dies.
		assertEqual(host.state.creates.at(-1).agentOptions, { provider: 'test-provider', model: 'test-model' }, 'the deployment default is passed');
		await chat.createChild(runtime, store, { parentId: 'session-master', task: 'work', provider: 'p', model: 'm' });
		assertEqual(host.state.creates.at(-1).agentOptions, { provider: 'p', model: 'm' }, 'an explicit model wins');
	} finally {
		await cleanup();
	}
});

test('a child inherits the model of the chat that created it', async () => {
	const { host, store, runtime, cleanup } = await setup();
	try {
		host.makeSession('session-master', { cwd: host.root, agentPreset: 'default' }, { provider: 'parent-provider', model: 'parent-model' });
		await chat.createChild(runtime, store, { parentId: 'session-master', task: 'work' });
		assertEqual(host.state.creates.at(-1).agentOptions, { provider: 'parent-provider', model: 'parent-model' }, 'the child runs on the same model');
		assertEqual(store.childrenOf('session-master')[0].provider, 'parent-provider', 'and the record says so');
	} finally {
		await cleanup();
	}
});

test('looksLikeQuestion reads the end of an answer', async () => {
	assertEqual(chat.looksLikeQuestion('Which file should I change?'), true, 'a plain question');
	assertEqual(chat.looksLikeQuestion('Done.\n\nShould I also update the tests?'), true, 'a question on the last line');
	assertEqual(chat.looksLikeQuestion('Should I update the tests?\n\nThat is all.'), false, 'a question in the middle is not the ending');
	assertEqual(chat.looksLikeQuestion('**Which one?**'), true, 'trailing markdown does not hide it');
	assertEqual(chat.looksLikeQuestion('I changed the file.'), false, 'a statement is not a question');
	assertEqual(chat.looksLikeQuestion('   '), false, 'empty text');
});

test('lastAssistantMessage carries the sequence of the answer', async () => {
	const events = [assistantEvent('first', 1, 4), { type: 'user/message', seq: 5, time: 5, data: userMessage('go on') }, assistantEvent('second?', 6, 7)];
	assertEqual(chat.lastAssistantMessage(events), { text: 'second?', seq: 7 }, 'the last answer and its seq');
	assertEqual(chat.lastAssistantMessage([]), undefined, 'nothing said yet');
});

test('a chat asks its creator and waits for the answer', async () => {
	const { host, store, runtime, cleanup } = await setup();
	try {
		master(host);
		store.upsert({ id: 'session-child', parentId: 'session-master', depth: 1, title: 'Worker', createdAt: 1 });
		const asking = chat.askParent(runtime, store, { sessionId: 'session-child', question: 'Which folder should I write to?', timeoutMs: 5_000 });
		await new Promise((resolve) => setImmediate(resolve));
		// The creator is woken with the question, told who is asking and how to answer.
		assertEqual(host.state.prompts.length, 1, 'the creator is woken once');
		assertEqual(host.state.prompts[0].sessionId, 'session-master', 'the message goes to the creator');
		const text = host.state.prompts[0].content[0].text;
		assert(text.includes('Which folder should I write to?'), 'the question travels');
		assert(text.includes('session-child'), 'the asking chat is named');
		assert(text.includes('chat_send'), 'the creator is told how to answer');
		assertEqual(store.get('session-child').pendingQuestion, 'Which folder should I write to?', 'the wait is recorded for the panel');
		assertEqual(store.get('session-child').questionsAsked, 1, 'the question is counted');

		assertEqual(chat.answerQuestion(runtime, store, 'session-child', 'the project folder'), true, 'the answer lands');
		assertEqual(await asking, { answer: 'the project folder' }, 'the chat receives the answer');
		assertEqual(store.get('session-child').pendingQuestion, undefined, 'and stops waiting');
		assertEqual(chat.answerQuestion(runtime, store, 'session-child', 'again'), false, 'there is nothing left to answer');
	} finally {
		await cleanup();
	}
});

test('an unanswered question gives up at the deadline', async () => {
	const { host, store, runtime, cleanup } = await setup();
	try {
		master(host);
		store.upsert({ id: 'session-child', parentId: 'session-master', depth: 1, createdAt: 1 });
		const outcome = await chat.askParent(runtime, store, { sessionId: 'session-child', question: 'Anyone?', timeoutMs: 1_000 });
		assertEqual(outcome, { timedOut: true }, 'a deadline is reported, not thrown');
		assertEqual(store.get('session-child').pendingQuestion, undefined, 'and the wait is cleared');
	} finally {
		await cleanup();
	}
});

test('a chat with no creator has nobody to ask', async () => {
	const { store, runtime, cleanup } = await setup();
	try {
		await assertRejects(
			() => chat.askParent(runtime, store, { sessionId: 'session-root', question: 'Hello?', timeoutMs: 1_000 }),
			/nobody above it/u,
			'a top-level chat cannot ask a parent'
		);
	} finally {
		await cleanup();
	}
});

test('sending to a blocked chat answers its question instead of queueing', async () => {
	const { host, store, runtime, cleanup } = await setup();
	try {
		master(host);
		store.upsert({ id: 'session-child', parentId: 'session-master', depth: 1, createdAt: 1 });
		const asking = chat.askParent(runtime, store, { sessionId: 'session-child', question: 'Name it?', timeoutMs: 5_000 });
		await new Promise((resolve) => setImmediate(resolve));
		await chat.sendToChild(runtime, store, { sessionId: 'session-child', text: 'call it parser.mjs' });
		assertEqual(await asking, { answer: 'call it parser.mjs' }, 'the message becomes the answer');
		// A queued turn would have pushed a second prompt; the answer must not.
		assertEqual(host.state.prompts.length, 1, 'no extra turn was started');
	} finally {
		await cleanup();
	}
});

test('a question at the end of a turn is forwarded to the creator once', async () => {
	const { host, store, runtime, cleanup } = await setup();
	try {
		master(host);
		store.upsert({ id: 'session-child', parentId: 'session-master', depth: 1, title: 'Worker', createdAt: 1 });
		host.emit('session-child', assistantEvent('I can do it two ways.\n\nWhich one do you want?', 1, 3));
		assertEqual(await chat.forwardQuestion(runtime, store, 'session-child'), true, 'the question is forwarded');
		assertEqual(host.state.prompts.length, 1, 'the creator is woken once');
		const text = host.state.prompts[0].content[0].text;
		assert(text.includes('Which one do you want?'), 'the question travels');
		assert(text.includes('session-child'), 'the asking chat is named');
		assertEqual(store.get('session-child').forwardedSeq, 3, 'the answer is marked as forwarded');
		assertEqual(await chat.forwardQuestion(runtime, store, 'session-child'), false, 'the same answer is not forwarded twice');
		assertEqual(host.state.prompts.length, 1, 'still one message');
	} finally {
		await cleanup();
	}
});

test('only real questions are forwarded', async () => {
	const { host, store, runtime, cleanup } = await setup();
	try {
		master(host);
		store.upsert({ id: 'session-child', parentId: 'session-master', depth: 1, createdAt: 1 });
		host.emit('session-child', assistantEvent('I finished the parser.', 1, 1));
		assertEqual(await chat.forwardQuestion(runtime, store, 'session-child'), false, 'a statement is not a question');

		// A failed turn reports an error; its text is not a question to answer.
		host.emit(
			'session-child',
			assistantEvent('Should I retry?', 2, 2),
			{ type: 'turn/end', seq: 3, time: 3, data: { turn: 1, reason: { kind: 'error', error: { message: 'model died' } } } }
		);
		assertEqual(await chat.forwardQuestion(runtime, store, 'session-child'), false, 'a failed turn is not forwarded');
		assertEqual(host.state.prompts.length, 0, 'nothing woke the creator');

		store.upsert({ id: 'session-loose', parentId: 'session-master', depth: 1, createdAt: 2 });
		host.emit('session-loose', assistantEvent('Anyone there?', 4, 4));
		assertEqual(await chat.forwardQuestion({ ...runtime, forwardQuestions: false }, store, 'session-loose'), false, 'forwarding can be switched off');
	} finally {
		await cleanup();
	}
});

test('a chat cannot ask more questions than the limit allows', async () => {
	const { host, store, runtime, cleanup } = await setup();
	try {
		master(host);
		store.upsert({ id: 'session-child', parentId: 'session-master', depth: 1, createdAt: 1 });
		host.emit('session-child', assistantEvent('Which one?', 1, 1));
		const limited = { ...runtime, maxQuestions: 1 };
		assertEqual(await chat.forwardQuestion(limited, store, 'session-child'), true, 'the first question goes through');
		host.emit('session-child', assistantEvent('And which folder?', 2, 2));
		assertEqual(await chat.forwardQuestion(limited, store, 'session-child'), false, 'the next one is refused');
		assertEqual(host.state.prompts.length, 1, 'the creator was not woken again');
		assertEqual(store.get('session-child').forwardedSeq, 1, 'and the answer stays unmarked, so a higher limit could still forward it');
	} finally {
		await cleanup();
	}
});

test('a role travels in front of the first message and is kept', async () => {
	const { host, store, runtime, cleanup } = await setup();
	try {
		master(host);
		const link = await chat.createChild(runtime, store, {
			parentId: 'session-master',
			task: 'Build the parser',
			role: '  reviewer who only reads diffs  ',
			maxDepth: 3
		});
		assertEqual(
			host.state.followups[0].message.content,
			[{ type: 'text', text: 'Your role: reviewer who only reads diffs\n\nBuild the parser' }],
			'the role opens the message the chat actually receives'
		);
		const stored = store.get(link.id);
		assertEqual(stored.role, 'reviewer who only reads diffs', 'the role is stored trimmed');
		assertEqual(stored.roleSent, true, 'the role was delivered with that message');
	} finally {
		await cleanup();
	}
});

test('a chat created with only a role stays idle and hears the role with its first message', async () => {
	const { host, store, runtime, cleanup } = await setup();
	try {
		master(host);
		const link = await chat.createChild(runtime, store, { parentId: 'session-master', role: 'the one who writes the migration', maxDepth: 3 });
		assertEqual(host.state.followups.length, 0, 'nothing was started');
		assertEqual(store.get(link.id).roleSent, false, 'the role is not delivered yet');

		await chat.sendToChild(runtime, store, { sessionId: link.id, text: 'Start with the users table' });
		assertEqual(
			host.state.prompts[0].content,
			[{ type: 'text', text: 'Your role: the one who writes the migration\n\nStart with the users table' }],
			'the first message carries the role'
		);
		assertEqual(store.get(link.id).roleSent, true, 'and it is marked as delivered');

		await chat.sendToChild(runtime, store, { sessionId: link.id, text: 'Now the orders table' });
		assertEqual(host.state.prompts[1].content, [{ type: 'text', text: 'Now the orders table' }], 'later messages are plain');
	} finally {
		await cleanup();
	}
});

test('a blank role is not stored at all', async () => {
	assertEqual(chat.normalizeRole('   '), undefined, 'whitespace is not a role');
	assertEqual(chat.normalizeRole(undefined), undefined, 'nothing is not a role');
	assertEqual(chat.normalizeRole(' a '.repeat(400)).length, 400, 'a long role is bounded');
	assertEqual(chat.composeTask('Do it', undefined), 'Do it', 'no role leaves the task alone');
});

test('a team member runs on the configured preset, not on the master\'s', async () => {
	const { host, store, runtime, cleanup } = await setup();
	try {
		host.state.presets.add('master');
		host.makeSession('session-master', { cwd: host.root, agentPreset: 'master' });
		const link = await chat.createChild(runtime, store, {
			parentId: 'session-master',
			task: 'Do it',
			preset: 'standard'
		});
		assert(link.id.startsWith('session-chat-'), 'the member exists');
		assertEqual(host.state.creates[0].meta.agentPreset, 'standard', 'the member is not on the management preset');
		assertEqual(host.state.mounted, ['standard'], 'the member preset was mounted');
	} finally {
		await cleanup();
	}
});

test('an unavailable child preset falls back instead of failing the creation', async () => {
	const { host, runtime, cleanup } = await setup();
	try {
		host.state.presets.add('master');
		assertEqual(await chat.resolveChildPreset(runtime, 'standard', { agentPreset: 'master' }), 'standard', 'a known preset wins');
		assertEqual(await chat.resolveChildPreset(runtime, 'nope', { agentPreset: 'master' }), 'master', 'an unknown one falls back to the parent');
		assertEqual(await chat.resolveChildPreset(runtime, undefined, { agentPreset: 'master' }), 'master', 'nothing configured keeps inheritance');
		assert(host.state.logs.some((entry) => String(entry.message).includes('preset "nope" is not available')), 'the miss is logged');
	} finally {
		await cleanup();
	}
});

test('a team note is injected as context, not delivered as work', async () => {
	const { host, store, runtime, cleanup } = await setup();
	try {
		master(host);
		const first = await chat.createChild(runtime, store, { parentId: 'session-master', task: 'A', title: 'Alpha' });
		const second = await chat.createChild(runtime, store, { parentId: 'session-master', task: 'B', title: 'Beta' });
		host.state.followups.length = 0;

		const outcome = await chat.notifyTeam(runtime, store, {
			parentId: 'session-master',
			note: 'Alpha edits parser.js; Beta edits lexer.js'
		});
		assertEqual([...outcome.notified].sort(), [first.id, second.id].sort(), 'both members were told');
		assertEqual(host.state.followups.length, 0, 'nobody got a new turn');
		assertEqual(host.state.prompts.length, 0, 'nothing was queued either');
		assertEqual(host.state.injected.length, 2, 'two context notes');
		const note = host.state.injected[0].message;
		assertEqual(note.source.kind, 'plugin', 'the note reads as plugin context');
		assertEqual(note.source.plugin, 'master-chat', 'the plugin is named');
		assertEqual(note.source.form, 'notice', 'it renders as a collapsed row');
		assert(note.source.summary.includes('Team note'), 'with a one-line account');
		assertEqual(note.content, [{ type: 'text', text: 'Alpha edits parser.js; Beta edits lexer.js' }], 'the note travels whole');
	} finally {
		await cleanup();
	}
});

test('a team note can be narrowed, and needs a team', async () => {
	const { host, store, runtime, cleanup } = await setup();
	try {
		master(host);
		await assertRejects(
			() => chat.notifyTeam(runtime, store, { parentId: 'session-master', note: 'anybody there?' }),
			/no team yet/u,
			'a chat with no team cannot notify one'
		);
		const first = await chat.createChild(runtime, store, { parentId: 'session-master', task: 'A', title: 'Alpha' });
		await chat.createChild(runtime, store, { parentId: 'session-master', task: 'B', title: 'Beta' });

		const byTitle = await chat.notifyTeam(runtime, store, { parentId: 'session-master', note: 'only you', targets: ['alpha'] });
		assertEqual(byTitle.notified, [first.id], 'a title picks one member, case-insensitively');
		const byId = await chat.notifyTeam(runtime, store, { parentId: 'session-master', note: 'only you', targets: [first.id] });
		assertEqual(byId.notified, [first.id], 'an id picks the same one');
		await assertRejects(
			() => chat.notifyTeam(runtime, store, { parentId: 'session-master', note: 'hello', targets: ['Gamma'] }),
			/no chat of this team matches/u,
			'an unknown target is refused'
		);
		await assertRejects(
			() => chat.notifyTeam(runtime, store, { parentId: 'session-master', note: '   ' }),
			/needs a note/u,
			'an empty note is refused'
		);
	} finally {
		await cleanup();
	}
});

await run('chat');
