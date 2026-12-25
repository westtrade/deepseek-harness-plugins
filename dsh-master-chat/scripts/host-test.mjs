/**
 * Host tests: the plugin surface a model and the panel actually touch.
 *
 * These cases install the plugin with `apply()` and then drive it the way the
 * harness does — tools through their `execute`, the panel through its HTTP
 * routes — so a registration mistake or a schema the harness would reject shows
 * up here rather than in a live session.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { TEAM_ACTION_PREFIX, TEAM_PATH, apply, inject, name } from '../lib/index.js';
import { assert, assertEqual, assertRejects, run, test } from './assert.mjs';
import { assistantEvent, createFakeHost, makeRequest, makeResponse } from './fake-harness.mjs';

/** Let queued promise callbacks run, for work the plugin starts on its own. */
const tick = () => new Promise((resolve) => setImmediate(resolve));

/** Install the plugin against a fake host and a throwaway link table. */
async function install(config = {}) {
	const host = await createFakeHost();
	const dir = await mkdtemp(path.join(tmpdir(), 'master-chat-host-'));
	const storePath = path.join(dir, 'links.json');
	await apply(host.ctx, { storePath, ...config });
	host.makeSession('session-master', { cwd: host.root, agentPreset: 'default' });
	return {
		host,
		dir,
		storePath,
		tool: (toolName) => {
			const definition = host.state.tools.get(toolName);
			assert(definition !== undefined, `tool "${toolName}" is registered`);
			return definition;
		},
		call: (toolName, args, sessionId = 'session-master') =>
			host.state.tools.get(toolName).execute(args, { agent: { id: sessionId }, signal: new AbortController().signal }),
		async cleanup() {
			await host.close();
			// The plugin's own table may still have a coalesced write in flight.
			await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
		}
	};
}

/** Invoke the route a real request would reach. */
async function callRoute(host, routePath, method, url, body) {
	const route = host.match(new URL(url, 'http://localhost').pathname);
	assert(route !== undefined, `a route answers "${url}" (registered under "${routePath}")`);
	const res = makeResponse();
	await route.handler(makeRequest(method, url, body), res);
	return res.captured;
}

test('the plugin declares its identity and its services', async () => {
	assertEqual(name, 'master-chat', 'plugin name');
	assert(inject.includes('agents'), 'needs the agent registry');
	assert(inject.includes('sessionController'), 'needs the composer path');
	assert(inject.includes('webServer'), 'needs the panel API');
	assert(inject.includes('workspaceRegistry'), 'needs the folder registry');
});

test('all eight tools register with schemas the harness accepts', async () => {
	const { host, cleanup } = await install();
	try {
		assertEqual(
			[...host.state.tools.keys()].sort(),
			['chat_ask', 'chat_create', 'chat_list', 'chat_notify', 'chat_read', 'chat_send', 'chat_stop', 'chat_wait'],
			'tool names'
		);
		for (const definition of host.state.tools.values()) {
			assert(typeof definition.description === 'string' && definition.description.length > 40, `${definition.name}: description`);
			assertEqual(definition.parameters.type, 'object', `${definition.name}: parameters are object-rooted`);
			assert(typeof definition.output.render === 'function', `${definition.name}: render`);
			// Waiting tools must declare a budget above their own wait ceiling,
			// or the harness's timeout policy kills the call before it can answer.
			if (['chat_ask', 'chat_create', 'chat_send', 'chat_wait'].includes(definition.name)) {
				assert(definition.timeoutMs > 600_000, `${definition.name}: timeoutMs covers the wait ceiling`);
			}
		}
		assertEqual(host.state.routes.length, 2, 'two panel routes');
	} finally {
		await cleanup();
	}
});

test('chat_create starts a chat and reports it', async () => {
	const { host, call, cleanup } = await install();
	try {
		const result = await call('chat_create', { task: 'Write the tests', title: 'Tester' });
		assert(result.chat.id.startsWith('session-chat-'), 'the result carries the new id');
		assertEqual(result.chat.title, 'Tester', 'title');
		assertEqual(result.chat.status, 'running', 'it is working');
		assertEqual(result.chat.depth, 1, 'one level down');
		assertEqual(result.chat.workspace, host.root, 'in the master folder');
		assertEqual(result.reply, undefined, 'no reply without wait');

		const text = host.state.tools.get('chat_create').output.render({}, result);
		assert(text[0].text.includes('Started a chat'), 'the render names the action');
		assert(text[0].text.includes('session-chat-'), 'the render carries the id');
	} finally {
		await cleanup();
	}
});

test('chat_create gives the chat a role it can read', async () => {
	const { host, call, cleanup } = await install();
	try {
		const result = await call('chat_create', {
			task: 'Review the diff',
			title: 'Reviewer',
			role: 'reviewer who only reads diffs and never edits'
		});
		assertEqual(result.chat.role, 'reviewer who only reads diffs and never edits', 'the result carries the role');
		assertEqual(
			host.state.followups[0].message.content,
			[{ type: 'text', text: 'Your role: reviewer who only reads diffs and never edits\n\nReview the diff' }],
			'the role is the first thing the chat reads'
		);
		const rendered = host.state.tools.get('chat_create').output.render({}, result);
		assert(rendered[0].text.includes('role: reviewer who only reads diffs'), 'the render repeats the role');

		const listed = await call('chat_list', {});
		assertEqual(listed.chats[0].role, 'reviewer who only reads diffs and never edits', 'chat_list carries it too');
	} finally {
		await cleanup();
	}
});

test('chat_create with wait returns the first answer', async () => {
	const { host, call, cleanup } = await install();
	try {
		const creating = call('chat_create', { task: 'Say hello', wait: true, timeoutMs: 5_000 });
		// The child id is only known once the call created it; finish whatever
		// chat appears next.
		await new Promise((resolve) => setTimeout(resolve, 10));
		const childId = [...host.state.agents.keys()].find((id) => id !== 'session-master');
		host.emit(childId, assistantEvent('hello there', 3));
		host.finish(childId);
		const result = await creating;
		assertEqual(result.reply, 'hello there', 'the answer came back in the call');
		assertEqual(result.timedOut, undefined, 'no timeout');
	} finally {
		await cleanup();
	}
});

test('chat_create can put the chat in another folder', async () => {
	const { host, call, cleanup } = await install();
	try {
		const result = await call('chat_create', { task: 'x', workspace: 'sub/dir' });
		assertEqual(result.chat.workspace, path.join(host.root, 'sub', 'dir'), 'a relative folder resolves against the master');
	} finally {
		await cleanup();
	}
});

test('chat_send reaches a chat by id and by title', async () => {
	const { host, call, cleanup } = await install();
	try {
		const created = await call('chat_create', { task: 'first', title: 'Researcher' });
		host.finish(created.chat.id);

		const byTitle = await call('chat_send', { chat: 'Researcher', message: 'dig deeper' });
		assertEqual(byTitle.chat.id, created.chat.id, 'resolved by title');
		assertEqual(host.state.prompts[0].content, [{ type: 'text', text: 'dig deeper' }], 'the message was delivered');

		host.finish(created.chat.id);
		const byId = await call('chat_send', { chat: created.chat.id, message: 'and again' });
		assertEqual(byId.chat.id, created.chat.id, 'resolved by id');
		assertEqual(host.state.prompts.length, 2, 'two deliveries');
	} finally {
		await cleanup();
	}
});

test('chat_send can steer a message directly instead of queuing it', async () => {
	const { host, call, tool, cleanup } = await install();
	try {
		const definition = tool('chat_send');
		assertEqual(definition.parameters.properties.mode.enum, ['queue', 'steer'], 'the mode enum is in the schema');
		const created = await call('chat_create', { task: 'first', title: 'Worker' });
		host.finish(created.chat.id);

		const result = await call('chat_send', { chat: 'Worker', message: 'turn left now', mode: 'steer' });
		assertEqual(host.state.prompts.at(-1).mode, 'steer', 'the harness got a steer prompt');
		assertEqual(host.state.steers.length, 1, 'the agent was steered directly');
		assertEqual(host.state.steers[0].message.content, [{ type: 'text', text: 'turn left now' }], 'the message text');
		const text = definition.output.render({ mode: 'steer' }, result)[0].text;
		assert(text.includes('steered into its current turn'), 'the render says it was steered');

		host.finish(created.chat.id);
		const queued = await call('chat_send', { chat: 'Worker', message: 'next task' });
		assertEqual(host.state.prompts.at(-1).mode, 'queue', 'the default is still queue');
		const queuedText = definition.output.render({}, queued)[0].text;
		assert(queuedText.includes('queued'), 'the render says it was queued');

		await assertRejects(
			() => call('chat_send', { chat: 'Worker', message: 'x', mode: 'later' }),
			/mode must be "queue" or "steer"/,
			'an unknown mode is refused'
		);
	} finally {
		await cleanup();
	}
});

test('a chat may only reach the chats below it', async () => {
	const { host, call, cleanup } = await install();
	try {
		host.makeSession('session-other', { cwd: host.root });
		// A chat created by someone else is invisible to this master.
		const created = await call('chat_create', { task: 'x', title: 'Mine' });
		const store = await import('../lib/store.js');
		assert(store !== undefined, 'store importable');
		const link = host.state.tools.get('chat_list');
		assert(link !== undefined, 'tool exists');

		await assertRejects(() => call('chat_send', { chat: 'not-mine', message: 'hi' }), /no chat "not-mine" below this one/, 'unknown title');
		await assertRejects(() => call('chat_read', { chat: 'session-other' }), /no chat "session-other" below this one/, 'foreign id');
		assertEqual(created.chat.status, 'running', 'the created chat is unaffected');
	} finally {
		await cleanup();
	}
});

test('an ambiguous title asks for the id', async () => {
	const { host, call, cleanup } = await install();
	try {
		await call('chat_create', { task: 'a', title: 'Same' });
		await call('chat_create', { task: 'b', title: 'Same' });
		const error = await assertRejects(() => call('chat_wait', { chat: 'Same', timeoutMs: 1_000 }), /several chats are titled "Same"/, 'ambiguous');
		assert(error.message.includes('session-chat-'), 'the message offers the ids');
		host.finish([...host.state.agents.keys()][1]);
		host.finish([...host.state.agents.keys()][2]);
	} finally {
		await cleanup();
	}
});

test('chat_list reports children, chat_read reports text', async () => {
	const { host, call, cleanup } = await install();
	try {
		const created = await call('chat_create', { task: 'build', title: 'Builder' });
		host.emit(created.chat.id, assistantEvent('built it', 4));
		host.finish(created.chat.id);
		// The watcher records the answer once the chat settles.
		await new Promise((resolve) => setTimeout(resolve, 20));
		const list = await call('chat_list', {});
		assertEqual(list.chats.map((entry) => entry.id), [created.chat.id], 'one child');
		assertEqual(list.chats[0].preview, 'built it', 'the list carries the last answer');

		const read = await call('chat_read', { chat: created.chat.id });
		assertEqual(read.messages, [{ role: 'assistant', text: 'built it' }], 'the answer');
		const rendered = host.state.tools.get('chat_read').output.render({}, read);
		assert(rendered[0].text.includes('Answer:'), 'the render labels the answer');
	} finally {
		await cleanup();
	}
});

test('chat_list can walk the whole subtree', async () => {
	const { host, call, cleanup } = await install();
	try {
		const parent = await call('chat_create', { task: 'x', title: 'Parent' });
		const nested = await call('chat_create', { task: 'y', title: 'Nested' }, parent.chat.id);
		const direct = await call('chat_list', {});
		assertEqual(direct.chats.map((entry) => entry.id), [parent.chat.id], 'direct children only');
		const all = await call('chat_list', { includeDescendants: true });
		assertEqual(all.chats.map((entry) => entry.id), [parent.chat.id, nested.chat.id], 'the subtree');
		host.finish(parent.chat.id);
		host.finish(nested.chat.id);
	} finally {
		await cleanup();
	}
});

test('chat_stop cancels the chat it names', async () => {
	const { host, call, cleanup } = await install();
	try {
		const created = await call('chat_create', { task: 'long job' });
		const stopped = await call('chat_stop', { chat: created.chat.id });
		assertEqual(stopped.chat.status, 'idle', 'it is idle afterwards');
		assertEqual(host.state.cancels, [created.chat.id], 'the harness cancelled it');
	} finally {
		await cleanup();
	}
});

test('the master tells its team who is working, without waking anybody', async () => {
	const { host, call, tool, cleanup } = await install();
	try {
		const first = await call('chat_create', { task: 'A', title: 'Alpha' });
		const second = await call('chat_create', { task: 'B', title: 'Beta' });
		host.state.followups.length = 0;

		const outcome = await call('chat_notify', { note: 'Alpha owns parser.js, Beta owns lexer.js' });
		assertEqual([...outcome.notified].sort(), [first.chat.id, second.chat.id].sort(), 'both members were told');
		assertEqual(host.state.followups.length, 0, 'nobody got a new turn');
		assertEqual(host.state.injected.length, 2, 'two context notes');
		assertEqual(host.state.injected[0].message.source.form, 'notice', 'folded as context, not as a user message');
		const rendered = tool('chat_notify').output.render({}, outcome);
		assert(rendered[0].text.includes('Told 2 chat(s)'), `the model sees what happened: ${rendered[0].text}`);
		assert(rendered[0].text.includes('none of them was woken'), 'and that it cost nobody a turn');

		const one = await call('chat_notify', { note: 'only you', chats: ['Beta'] });
		assertEqual(one.notified, [second.chat.id], 'a title narrows the note');
	} finally {
		await cleanup();
	}
});

test('the team is created on the child preset, never on the master\'s', async () => {
	const { host, call, cleanup } = await install();
	try {
		host.state.presets.add('master');
		host.makeSession('session-boss', { cwd: host.root, agentPreset: 'master' });
		const created = await call('chat_create', { task: 'work' }, 'session-boss');
		assertEqual(host.state.creates.at(-1).meta.agentPreset, 'standard', 'the member gets the working preset');
		assert(created.chat.id.startsWith('session-chat-'), 'the member exists');
	} finally {
		await cleanup();
	}
});

test('a master with no team cannot notify one', async () => {
	const { call, cleanup } = await install();
	try {
		await assertRejects(() => call('chat_notify', { note: 'hello' }), /no team yet/u, 'an empty team is refused');
	} finally {
		await cleanup();
	}
});

test('a tool called outside a chat is refused', async () => {
	const { host, cleanup } = await install();
	try {
		const definition = host.state.tools.get('chat_create');
		await assertRejects(() => definition.execute({ task: 'x' }, {}), /needs to run inside a chat/, 'no calling agent');
	} finally {
		await cleanup();
	}
});

test('the configured depth limit is enforced', async () => {
	const { call, cleanup } = await install({ maxDepth: 1 });
	try {
		const child = await call('chat_create', { task: 'x' });
		await assertRejects(() => call('chat_create', { task: 'y' }, child.chat.id), /at most 1 level/, 'a grandchild is refused');
	} finally {
		await cleanup();
	}
});

test('a chat asks its master a question and gets the answer', async () => {
	const { host, call, cleanup } = await install();
	try {
		const created = await call('chat_create', { task: 'work', title: 'Worker' });
		host.finish(created.chat.id);
		const asking = call('chat_ask', { question: 'Which file should I change?', timeoutMs: 5_000 }, created.chat.id);
		await tick();
		// The master is woken with the question and told how to answer it.
		assertEqual(host.state.prompts.length, 1, 'the master is woken once');
		const text = host.state.prompts[0].content[0].text;
		assert(text.includes('Which file should I change?'), 'the question travels');
		assert(text.includes(created.chat.id), 'the asking chat is named');
		assert(text.includes('chat_send'), 'the master is told how to answer');

		const delivered = await call('chat_send', { chat: created.chat.id, message: 'parser.mjs' });
		assertEqual(delivered.chat.question, undefined, 'the chat is no longer waiting');
		assertEqual(await asking, { answer: 'parser.mjs' }, 'the answer reaches the asking chat');
		// Answering must not also queue a turn: the chat is mid-turn.
		assertEqual(host.state.prompts.length, 1, 'no second delivery');
	} finally {
		await cleanup();
	}
});

test('a chat with no creator cannot ask', async () => {
	const { call, cleanup } = await install();
	try {
		await assertRejects(
			() => call('chat_ask', { question: 'Who am I?' }),
			/nobody above it/u,
			'the top-level chat is told to use ask_user_question'
		);
	} finally {
		await cleanup();
	}
});

test('the panel shows who is waiting for an answer, and answers from there', async () => {
	const { host, call, cleanup } = await install();
	try {
		const created = await call('chat_create', { task: 'work', title: 'Worker' });
		host.finish(created.chat.id);
		const asking = call('chat_ask', { question: 'Ship it?', timeoutMs: 5_000 }, created.chat.id);
		await tick();

		const listed = await callRoute(host, TEAM_PATH, 'GET', `${TEAM_PATH}?sessionId=session-master`);
		assertEqual(listed.status, 200, 'ok');
		assertEqual(listed.payload.children[0].question, 'Ship it?', 'the question is in the payload');

		const answered = await callRoute(host, TEAM_ACTION_PREFIX, 'POST', `${TEAM_ACTION_PREFIX}/${created.chat.id}/message`, {
			sessionId: 'session-master',
			message: 'yes, ship it'
		});
		assertEqual(answered.status, 200, 'the panel answered');
		assertEqual(await asking, { answer: 'yes, ship it' }, 'the answer reaches the chat');
	} finally {
		await cleanup();
	}
});

test('a question left at the end of a turn reaches the master on its own', async () => {
	const { host, call, cleanup } = await install();
	try {
		const created = await call('chat_create', { task: 'work', title: 'Worker' });
		host.emit(created.chat.id, assistantEvent('I can do it two ways.\n\nWhich one?', Date.now(), 9));
		host.finish(created.chat.id);
		for (let index = 0; index < 50 && host.state.prompts.length === 0; index += 1) await tick();
		assertEqual(host.state.prompts.length, 1, 'the master was woken');
		assertEqual(host.state.prompts[0].sessionId, 'session-master', 'the chat that created it is woken');
		const text = host.state.prompts[0].content[0].text;
		assert(text.includes('Which one?'), 'with the question');
	} finally {
		await cleanup();
	}
});

test('the panel lists a chat team', async () => {
	const { host, call, cleanup } = await install();
	try {
		const created = await call('chat_create', { task: 'x', title: 'Panel child' });
		const ok = await callRoute(host, TEAM_PATH, 'GET', `${TEAM_PATH}?sessionId=session-master`);
		assertEqual(ok.status, 200, 'ok');
		assertEqual(ok.payload.sessionId, 'session-master', 'the master id');
		assertEqual(ok.payload.children.map((entry) => entry.id), [created.chat.id], 'the child');
		assertEqual(ok.payload.children[0].title, 'Panel child', 'with its title');
		assertEqual(ok.payload.limits, { maxDepth: 3, maxChildren: 24 }, 'the limits are reported');
		assertEqual(ok.headers['cache-control'], 'no-store', 'the panel must not cache');

		const missing = await callRoute(host, TEAM_PATH, 'GET', TEAM_PATH);
		assertEqual(missing.status, 400, 'sessionId is required');
		assertEqual(missing.payload.field, 'sessionId', 'the field is named');
		host.finish(created.chat.id);
	} finally {
		await cleanup();
	}
});

test('the panel answers even when the chat itself is too busy to describe', async () => {
	const { host, call, cleanup } = await install();
	// The deadline is a real timer, and Node's AbortSignal timers do not hold
	// the loop open: keep the process alive long enough for it to fire.
	const keepAlive = setTimeout(() => {}, 5_000);
	try {
		const created = await call('chat_create', { task: 'x', title: 'Panel child' });
		// The panel polls while its own chat is working; reading that chat's log
		// can wait on the running turn, and the panel must not hang on it.
		host.state.slowTitles.add('session-master');
		const started = Date.now();
		const ok = await callRoute(host, TEAM_PATH, 'GET', `${TEAM_PATH}?sessionId=session-master`);
		assertEqual(ok.status, 200, 'the panel still answers');
		assertEqual(ok.payload.children.map((entry) => entry.id), [created.chat.id], 'with the team');
		assertEqual(ok.payload.parent.cwd, host.root, 'and the folder it already knew');
		assert(Date.now() - started < 5_000, 'without waiting on the stuck read');
		host.finish(created.chat.id);
	} finally {
		clearTimeout(keepAlive);
		await cleanup();
	}
});

test('the panel can create a chat', async () => {
	const { host, cleanup } = await install();
	try {
		const created = await callRoute(host, TEAM_PATH, 'POST', TEAM_PATH, {
			sessionId: 'session-master',
			task: 'Do the thing',
			title: 'From the panel',
			role: 'the one who does the thing'
		});
		assertEqual(created.status, 200, 'ok');
		assertEqual(created.payload.chat.title, 'From the panel', 'created');
		assertEqual(created.payload.chat.role, 'the one who does the thing', 'the typed role is kept');
		assertEqual(created.payload.chat.status, 'running', 'started');
		assertEqual(host.state.followups.length, 1, 'one message was sent');
		host.finish(created.payload.chat.id);
	} finally {
		await cleanup();
	}
});

test('the panel can message and stop its own chat', async () => {
	const { host, call, cleanup } = await install();
	try {
		const created = await call('chat_create', { task: 'x' });
		host.finish(created.chat.id);

		const sent = await callRoute(host, TEAM_ACTION_PREFIX, 'POST', `${TEAM_ACTION_PREFIX}/${created.chat.id}/message`, {
			sessionId: 'session-master',
			message: 'keep going'
		});
		assertEqual(sent.status, 200, 'message accepted');
		assertEqual(host.state.prompts.at(-1).content, [{ type: 'text', text: 'keep going' }], 'delivered');

		const stopped = await callRoute(host, TEAM_ACTION_PREFIX, 'POST', `${TEAM_ACTION_PREFIX}/${created.chat.id}/stop`, {
			sessionId: 'session-master'
		});
		assertEqual(stopped.status, 200, 'stop accepted');
		assertEqual(stopped.payload.chat.status, 'idle', 'it is idle');
	} finally {
		await cleanup();
	}
});

test('the panel cannot act on a chat from another team', async () => {
	const { host, call, cleanup } = await install();
	try {
		host.makeSession('session-other', { cwd: host.root });
		const created = await call('chat_create', { task: 'x' }, 'session-other');
		const refused = await callRoute(host, TEAM_ACTION_PREFIX, 'POST', `${TEAM_ACTION_PREFIX}/${created.chat.id}/message`, {
			sessionId: 'session-master',
			message: 'hi'
		});
		assertEqual(refused.status, 404, 'not part of this team');
		assertEqual(host.state.prompts.length, 0, 'nothing was delivered');
		host.finish(created.chat.id);
	} finally {
		await cleanup();
	}
});

test('the panel API rejects the wrong method and the wrong action', async () => {
	const { host, cleanup } = await install();
	try {
		const wrongMethod = await callRoute(host, TEAM_PATH, 'DELETE', TEAM_PATH);
		assertEqual(wrongMethod.status, 405, 'method not allowed');
		assertEqual(wrongMethod.headers.allow, undefined, 'the allow header is on the payload in this harness');
		assertEqual(wrongMethod.payload.allow, 'GET, HEAD, POST', 'the allowed methods');

		const unknown = await callRoute(host, TEAM_ACTION_PREFIX, 'POST', `${TEAM_ACTION_PREFIX}/session-chat-a/rename`, { sessionId: 'session-master' });
		assertEqual(unknown.status, 404, 'unknown action');

		const notPost = await callRoute(host, TEAM_ACTION_PREFIX, 'GET', `${TEAM_ACTION_PREFIX}/session-chat-a/stop`);
		assertEqual(notPost.status, 405, 'actions are POST only');
	} finally {
		await cleanup();
	}
});

test('a chat left running by a previous process is marked idle on start', async () => {
	const host = await createFakeHost();
	const dir = await mkdtemp(path.join(tmpdir(), 'master-chat-host-'));
	const storePath = path.join(dir, 'links.json');
	try {
		// A table from an earlier run: the chat is gone, the record is stale.
		const { openChatStore } = await import('../lib/store.js');
		const before = await openChatStore({ file: storePath });
		before.upsert({ id: 'session-chat-stale', parentId: 'session-master', depth: 1, status: 'running' });
		before.upsert({ id: 'session-chat-live', parentId: 'session-master', depth: 1, status: 'running' });
		await before.flush();

		host.makeSession('session-chat-live', { cwd: host.root });
		host.state.agents.get('session-chat-live').status = 'running';
		await apply(host.ctx, { storePath });

		const after = await openChatStore({ file: storePath });
		assertEqual(after.get('session-chat-stale').status, 'idle', 'the dead chat is idle');
		assertEqual(after.get('session-chat-live').status, 'running', 'the live chat is left alone');
	} finally {
		await host.close();
		await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
	}
});

await run('host');
