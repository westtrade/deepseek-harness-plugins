/**
 * Chat orchestration: create a chat, talk to it, wait for it, read it.
 *
 * The harness already knows how to run a chat; this module is the thin part
 * that a *master* chat needs on top — spawning a child in a folder, handing it
 * one user message, and learning when it is done. Everything here works through
 * the injected services (`agents`, `sessionController`, `sessionTitle`,
 * `sessionQuery`, `workspaceRegistry`, `agentPresets`) so the plugin stays a
 * plain host module with no package imports.
 *
 * Two rules shape the code:
 *
 * - A child is an ordinary chat. It is created with a `parentSession` link and
 *   without `origin: 'subagent'`, so it shows up in the sidebar and the chat
 *   list like any other conversation — the person can open it, type into it and
 *   close it, and the master's tools keep working on the same session.
 * - Cancelling the master's turn never cancels a child. Creation and waiting
 *   honor the caller's abort signal, but the child's own work is its own.
 */
import { randomUUID } from 'node:crypto';
import { PREVIEW_MAX_CHARS, QUESTION_MAX_CHARS, ROLE_MAX_CHARS } from './store.js';

/** Default deadline for one `wait` call. */
export const DEFAULT_WAIT_TIMEOUT_MS = 120_000;

/** Hard ceiling for one `wait` call. */
export const MAX_WAIT_TIMEOUT_MS = 600_000;

/**
 * How long to watch for a just-sent message to actually wake the child.
 *
 * `followup`/`prompt` wake the driver synchronously, but the status flips on
 * the driver's own turn; without this grace a fast `wait` could read the
 * previous answer as the reply to the new message.
 */
const START_GRACE_MS = 2_000;

/** Poll step while waiting for the driver to start. */
const POLL_MS = 50;

/** Bound on the text one read returns per message. */
export const MESSAGE_MAX_CHARS = 4_000;

/** Default deadline for one `chat_ask` call. */
export const DEFAULT_QUESTION_TIMEOUT_MS = 300_000;

/** Hard ceiling for one `chat_ask` call. */
export const MAX_QUESTION_TIMEOUT_MS = 600_000;

/**
 * How a message is delivered into a chat: `queue` waits for the chat's next
 * turn, `steer` puts it into the current turn at its next step.
 */
export const SEND_MODES = ['queue', 'steer'];

/**
 * How long a title read may take before it is abandoned.
 *
 * Titles come from the session log, and reading the log of a chat that is busy
 * right now can wait until it yields. The panel polls this every few seconds,
 * so an unbounded wait would leave it spinning forever.
 */
export const TITLE_TIMEOUT_MS = 2_000;

/** Sleep helper. */
export function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * A chat's role, cleaned up for use.
 *
 * The role is free text — "reviewer who only reads diffs", "the one who writes
 * the migration" — so it is trimmed, bounded, and dropped when it is blank.
 *
 * @returns the role, or undefined when there is none worth keeping.
 */
export function normalizeRole(role) {
	if (typeof role !== 'string') return undefined;
	const text = role.trim().slice(0, ROLE_MAX_CHARS);
	return text === '' ? undefined : text;
}

/**
 * The first instruction a new chat receives, with its role in front.
 *
 * A chat has no access to this conversation, so its role has to travel with the
 * text: without that the role would be a label in the panel and nothing more.
 */
export function composeTask(task, role) {
	const body = typeof task === 'string' ? task.trim() : '';
	const about = normalizeRole(role);
	if (about === undefined) return body;
	return body === '' ? `Your role: ${about}` : `Your role: ${about}\n\n${body}`;
}

/** Build one user message the way the harness's own user RPC does. */
function userMessage(text, extra) {
	return Object.freeze({
		id: randomUUID(),
		role: 'user',
		content: Object.freeze([Object.freeze({ type: 'text', text })]),
		source: Object.freeze({ kind: 'user', ...extra })
	});
}

/** Join the text blocks of one message. */
function textOf(message) {
	const blocks = Array.isArray(message?.content) ? message.content : [];
	return blocks
		.filter((block) => block?.type === 'text' && typeof block.text === 'string')
		.map((block) => block.text)
		.join('\n')
		.trim();
}

/**
 * The last thing a chat said, from its event log.
 *
 * @param events - the session's events.
 * @returns the last non-empty assistant text, or undefined.
 */
export function extractPreview(events) {
	for (let index = events.length - 1; index >= 0; index -= 1) {
		const event = events[index];
		if (event?.type !== 'assistant/message') continue;
		const text = textOf(event.data?.message);
		if (text !== '') return text.slice(0, PREVIEW_MAX_CHARS);
	}
	return undefined;
}

/**
 * Why a chat's last turn failed, from its event log.
 *
 * A chat that dies on its first turn otherwise looks exactly like a chat that
 * simply has nothing to say yet: `idle`, no answer, no preview. Reading the
 * turn's error turns that silence into something the master and the panel can
 * show.
 *
 * @param events - the session's events.
 * @returns the error message of the last failed turn, or undefined.
 */
export function extractFailure(events) {
	for (let index = events.length - 1; index >= 0; index -= 1) {
		const event = events[index];
		if (event?.type !== 'turn/end') continue;
		const reason = event.data?.reason;
		if (reason?.kind !== 'error') return undefined;
		const message = reason.error?.message ?? reason.message;
		return typeof message === 'string' && message !== '' ? message.slice(0, PREVIEW_MAX_CHARS) : 'the turn failed';
	}
	return undefined;
}

/**
 * The messages of a chat, oldest first, trimmed for a tool result.
 *
 * Only the assistant's answers and the most recent instruction are returned:
 * the master wrote the instruction, so repeating the whole transcript would
 * spend context on text it already has.
 *
 * @param events - the session's events.
 * @param limit - how many assistant messages to keep.
 * @returns `[{role, text, at}]`.
 */
export function extractMessages(events, limit) {
	const assistant = [];
	let lastUser;
	for (const event of events) {
		if (event?.type === 'assistant/message') {
			const text = textOf(event.data?.message);
			if (text !== '') assistant.push({ role: 'assistant', text: text.slice(0, MESSAGE_MAX_CHARS), at: event.time });
			continue;
		}
		if (event?.type === 'user/message' && event.data?.source?.kind === 'user') {
			const text = textOf(event.data);
			if (text !== '') lastUser = { role: 'user', text: text.slice(0, MESSAGE_MAX_CHARS), at: event.time };
		}
	}
	const tail = assistant.slice(-Math.max(1, limit));
	return lastUser === undefined ? tail : [lastUser, ...tail];
}

/**
 * The last thing a chat said, with the sequence number that identifies it.
 *
 * The sequence is what makes question forwarding idempotent: the same answer
 * must never wake the creator twice, and a restarted plugin must not repeat a
 * question it already forwarded.
 *
 * @param events - the session's events.
 * @returns `{text, seq}` for the last non-empty assistant message, or undefined.
 */
export function lastAssistantMessage(events) {
	for (let index = events.length - 1; index >= 0; index -= 1) {
		const event = events[index];
		if (event?.type !== 'assistant/message') continue;
		const text = textOf(event.data?.message);
		if (text === '') continue;
		return { text, seq: Number.isInteger(event.seq) ? event.seq : index };
	}
	return undefined;
}

/**
 * Whether a chat's answer ends by asking something.
 *
 * A chat has no way to block on a question in prose: it finishes its turn and
 * waits. The only signal is the text itself, so the last line is checked for a
 * question mark, allowing the markdown and quote characters that usually trail
 * one.
 *
 * @param text - the assistant's answer.
 * @returns true when the answer reads as a question.
 */
export function looksLikeQuestion(text) {
	const trimmed = String(text ?? '').trim();
	if (trimmed === '') return false;
	const lines = trimmed.split('\n').map((line) => line.trim()).filter((line) => line !== '');
	const last = lines[lines.length - 1] ?? '';
	const stripped = last.replace(/[*_`"')»”]+$/u, '').trim();
	return stripped.endsWith('?') || stripped.endsWith('？');
}

/** Deliver one message into a session through the composer's own admission path. */
async function promptSession(runtime, sessionId, text, signal) {
	await runtime.sessionController.prompt(
		{
			requestId: randomUUID(),
			sessionId,
			mode: 'queue',
			content: [{ type: 'text', text }]
		},
		signal ?? new AbortController().signal
	);
}

/** The question a chat is currently waiting on, when it is waiting. */
export function pendingQuestionOf(runtime, sessionId) {
	const pending = runtime.questions?.get(sessionId);
	return pending === undefined ? undefined : pending.question;
}

/** How a chat is described inside a message to its creator. */
function askerLabel(store, sessionId) {
	const title = store.get(sessionId)?.title;
	return title === undefined ? `Chat ${sessionId}` : `Chat "${title}" (${sessionId})`;
}

/**
 * Ask the chat that created this one a question and wait for its answer.
 *
 * The creator is woken with the question as a normal message — it sees who is
 * asking and answers with `chat_send`, whose text becomes this call's result.
 * The answer is not recorded as a user message in the child's transcript: the
 * child is mid-turn, so the tool result *is* the answer.
 *
 * @param options.sessionId - the asking chat.
 * @param options.question - the question, with the context needed to answer it.
 * @param options.timeoutMs - how long to wait; clamped.
 * @param options.signal - aborting gives up waiting without cancelling anyone.
 * @returns `{answer}` or `{timedOut: true}`.
 */
export async function askParent(runtime, store, { sessionId, question, timeoutMs, signal }) {
	const text = String(question ?? '').trim().slice(0, QUESTION_MAX_CHARS);
	if (text === '') throw new Error('pass the question to ask');
	const link = store.get(sessionId);
	if (link === undefined) {
		throw new Error('this chat was not created by another chat, so there is nobody above it to ask; use ask_user_question when only the person can decide');
	}
	if (runtime.questions?.has(sessionId) === true) {
		throw new Error('this chat is already waiting for an answer to an earlier question; wait for it or finish the turn without it');
	}
	if (runtime.questions === undefined) runtime.questions = new Map();

	const limit = Math.min(Math.max(1_000, Number.isInteger(timeoutMs) ? timeoutMs : DEFAULT_QUESTION_TIMEOUT_MS), MAX_QUESTION_TIMEOUT_MS);
	let settle;
	const answered = new Promise((resolve) => {
		settle = resolve;
	});
	let timer;
	const timeout = new Promise((resolve) => {
		timer = setTimeout(() => resolve('timeout'), limit);
	});
	const aborted = new Promise((resolve) => {
		if (signal?.aborted === true) resolve('aborted');
		else signal?.addEventListener('abort', () => resolve('aborted'), { once: true });
	});
	const entry = {
		question: text,
		parentId: link.parentId,
		timer,
		resolve(answer) {
			settle({ answer });
		}
	};
	runtime.questions.set(sessionId, entry);
	store.patch(sessionId, {
		pendingQuestion: text,
		askedAt: Date.now(),
		questionsAsked: (link.questionsAsked ?? 0) + 1
	});

	try {
		await promptSession(
			runtime,
			link.parentId,
			`${askerLabel(store, sessionId)} is waiting for your answer before it can continue.\n\nIts question:\n${text}\n\nAnswer it with chat_send(chat: "${sessionId}", message: "..."). Your message becomes that chat's answer and it continues at once. If only the person can decide this, ask the person first (ask_user_question) and then send their decision the same way.`,
			signal
		);
	} catch (error) {
		cleanup();
		store.patch(sessionId, { pendingQuestion: undefined, askedAt: undefined });
		throw new Error(`could not reach the chat that created this one: ${String(error?.message ?? error)}`);
	}

	let outcome;
	try {
		outcome = await Promise.race([answered, timeout, aborted]);
	} finally {
		clearTimeout(timer);
	}
	if (outcome === 'aborted') {
		cleanup();
		store.patch(sessionId, { pendingQuestion: undefined, askedAt: undefined });
		signal?.throwIfAborted();
	}
	cleanup();
	store.patch(sessionId, { pendingQuestion: undefined, askedAt: undefined });
	return outcome === 'timeout' ? { timedOut: true } : outcome;

	/** Forget the pending question once it is settled, whichever way it went. */
	function cleanup() {
		if (runtime.questions.get(sessionId) === entry) runtime.questions.delete(sessionId);
	}
}

/**
 * Hand an answer to a chat that is blocked on a question.
 *
 * @returns true when there was a question to answer, so the caller must not
 *   also queue the text as a new message: the chat is mid-turn.
 */
export function answerQuestion(runtime, store, sessionId, text) {
	const pending = runtime.questions?.get(sessionId);
	if (pending === undefined) return false;
	runtime.questions.delete(sessionId);
	clearTimeout(pending.timer);
	store.patch(sessionId, { pendingQuestion: undefined, askedAt: undefined });
	pending.resolve(text);
	return true;
}

/**
 * Forward a chat's unanswered question to the chat that created it.
 *
 * A chat that ends its turn on a question has nobody to answer it, so the
 * creator is woken with the question and can answer with `chat_send` — or pass
 * it on to the person when only they can decide. This is deliberately quiet:
 * a failure to wake the creator must not break the child's turn.
 *
 * @returns true when a question was forwarded.
 */
export async function forwardQuestion(runtime, store, sessionId) {
	if (runtime.forwardQuestions === false) return false;
	const link = store.get(sessionId);
	if (link === undefined) return false;
	// A blocked `chat_ask` already woke the creator; forwarding it again would
	// put the same question in front of it twice.
	if (runtime.questions?.has(sessionId) === true) return false;
	let events;
	try {
		const snapshot = await runtime.sessionQuery.readSession(sessionId);
		events = snapshot?.events ?? [];
	} catch (error) {
		runtime.logger?.warn?.(`master-chat: could not read chat "${sessionId}" for a question: ${String(error)}`);
		return false;
	}
	// A turn that failed did not ask anything; its error is reported instead.
	if (extractFailure(events) !== undefined) return false;
	const last = lastAssistantMessage(events);
	if (last === undefined || !looksLikeQuestion(last.text)) return false;
	if (typeof link.forwardedSeq === 'number' && last.seq <= link.forwardedSeq) return false;
	const asked = link.questionsAsked ?? 0;
	if (Number.isInteger(runtime.maxQuestions) && asked >= runtime.maxQuestions) {
		runtime.logger?.warn?.(`master-chat: chat "${sessionId}" has asked ${asked} question(s), the maximum; not forwarding another`);
		return false;
	}
	// Claim the question before waking anyone: two watchers must not both send it.
	store.patch(sessionId, { forwardedSeq: last.seq, questionsAsked: asked + 1 });
	const question = last.text.slice(0, QUESTION_MAX_CHARS);
	try {
		await promptSession(
			runtime,
			link.parentId,
			`${askerLabel(store, sessionId)} has finished its turn and is waiting for an answer.\n\nIt asked:\n${question}\n\nAnswer it with chat_send(chat: "${sessionId}", message: "..."). If only the person can decide this, ask the person first (ask_user_question) and then send their answer the same way.`,
			undefined
		);
	} catch (error) {
		runtime.logger?.warn?.(`master-chat: could not forward the question of chat "${sessionId}": ${String(error)}`);
		return false;
	}
	return true;
}

/** Resolve or create the workspace entity for one absolute directory. */
export async function ensureWorkspace(runtime, dir) {
	const existing = runtime.workspaceRegistry.list().find((workspace) => workspace.path === dir);
	if (existing !== undefined) return existing;
	// `workspaceRegistry.create` requires the directory to exist; a chat may
	// legitimately be asked for a folder the person has not created yet.
	const { mkdir } = await import('node:fs/promises');
	await mkdir(dir, { recursive: true });
	return await runtime.workspaceRegistry.create(dir);
}

/** How deep a chat sits: its own link, or its header when it predates us. */
export function depthOf(runtime, store, sessionId) {
	const link = store.get(sessionId);
	if (link !== undefined) return link.depth;
	const agent = runtime.agents.get(sessionId);
	const header = agent?.session?.header;
	return Number.isInteger(header?.delegationDepth) ? header.delegationDepth : 0;
}

/** The default preset of this deployment, when the service is there. */
export async function defaultPresetId(runtime) {
	if (runtime.agentPresets === undefined) return undefined;
	try {
		const preset = await runtime.agentPresets.resolve(undefined);
		return typeof preset?.id === 'string' ? preset.id : undefined;
	} catch (error) {
		runtime.logger?.warn?.(`master-chat: no usable agent preset, running without one: ${String(error)}`);
		return undefined;
	}
}

/**
 * Capture what a chat just said into its link record.
 *
 * Called whenever a chat settles: the panel and `chat_list` then read one small
 * file instead of folding every child's log on every poll.
 */
export async function capturePreview(runtime, store, sessionId) {
	const link = store.get(sessionId);
	if (link === undefined) return undefined;
	let preview;
	let failure;
	try {
		const snapshot = await runtime.sessionQuery.readSession(sessionId);
		const events = snapshot?.events ?? [];
		preview = extractPreview(events);
		failure = extractFailure(events);
	} catch (error) {
		runtime.logger?.warn?.(`master-chat: could not read chat "${sessionId}": ${String(error)}`);
		return undefined;
	}
	store.patch(sessionId, {
		// A chat that was woken again while its answer was being read is
		// running: reporting it idle would hide the work it just started.
		status: runtime.agents.get(sessionId)?.status === 'running' ? 'running' : 'idle',
		preview,
		lastError: failure
	});
	return preview;
}

/**
 * Watch one chat until it is idle, then record its answer.
 *
 * One watcher per chat: several callers may wait on the same child, and the
 * answer only needs to be captured once. The watcher outlives the tool call
 * that started it on purpose — a chat created with `wait: false` must still
 * show its answer in the panel when it finishes.
 *
 * @param runtime - resolved services.
 * @param store - the link table.
 * @param sessionId - the chat to watch.
 * @returns the shared promise, or undefined when the chat is not live.
 */
export function watchChat(runtime, store, sessionId) {
	const inFlight = runtime.watchers.get(sessionId);
	if (inFlight !== undefined) return inFlight;
	const agent = runtime.agents.get(sessionId);
	if (agent === undefined) return undefined;
	const watching = (async () => {
		try {
			await agent.whenIdle();
		} catch (error) {
			runtime.logger?.warn?.(`master-chat: waiting for chat "${sessionId}" failed: ${String(error)}`);
		} finally {
			runtime.watchers.delete(sessionId);
		}
		await capturePreview(runtime, store, sessionId);
		await forwardQuestion(runtime, store, sessionId);
	})();
	runtime.watchers.set(sessionId, watching);
	return watching;
}

/**
 * Wait for a just-woken chat to actually start working.
 *
 * @returns true when the agent reports `running`.
 */
async function waitUntilStarted(agent, signal) {
	const deadline = Date.now() + START_GRACE_MS;
	while (agent.status !== 'running') {
		if (signal?.aborted === true) return false;
		if (Date.now() >= deadline) return false;
		await sleep(POLL_MS);
	}
	return true;
}

/**
 * The model a child chat runs on: the caller's explicit choice, else the model
 * this chat is already using, else the deployment default.
 *
 * This is not a preference. A chat created with no model at all cannot assemble
 * its system prompt — the deployment persona references `{{model}}` — and its
 * very first turn dies with `prompt variable "{{model}}" has no value`. So a
 * model is always passed down explicitly.
 *
 * @param runtime - resolved services.
 * @param parentAgent - the calling agent, when it is live.
 * @param provider - the provider the caller asked for, if any.
 * @param model - the model id the caller asked for, if any.
 * @returns `{provider, model, reasoningEffort?}`, or undefined when nothing is known.
 */
export function modelOptionsFor(runtime, parentAgent, provider, model) {
	if (typeof provider === 'string' && provider !== '' && typeof model === 'string' && model !== '') {
		return { provider, model };
	}
	const inherited = parentAgent?.options;
	if (typeof inherited?.provider === 'string' && inherited.provider !== '' && typeof inherited?.model === 'string' && inherited.model !== '') {
		return inherited.reasoningEffort === undefined
			? { provider: inherited.provider, model: inherited.model }
			: { provider: inherited.provider, model: inherited.model, reasoningEffort: inherited.reasoningEffort };
	}
	try {
		const selection = runtime.agentDefaultModel?.currentSelection?.();
		if (typeof selection?.provider === 'string' && selection.provider !== '' && typeof selection?.model === 'string' && selection.model !== '') {
			return { provider: selection.provider, model: selection.model };
		}
	} catch (error) {
		runtime.logger?.warn?.(`master-chat: could not read the default model: ${String(error)}`);
	}
	return undefined;
}

/**
 * The preset a team member runs on.
 *
 * A master runs a management preset on purpose, and that preset has no
 * delegation tools. A member must NOT inherit it: the team is exactly where the
 * subagents live, so a member left on the master's composition could not spawn
 * one. A configured `childPreset` therefore wins over inheritance, and an
 * unavailable one falls back to what the deployment does by default rather than
 * failing the creation.
 *
 * @returns the preset id to mount, or undefined to let the harness decide.
 */
export async function resolveChildPreset(runtime, requested, parentHeader) {
	if (typeof requested === 'string' && requested !== '') {
		try {
			const preset = await runtime.agentPresets?.resolve(requested);
			if (typeof preset?.id === 'string') return preset.id;
		} catch (error) {
			runtime.logger?.warn?.(`master-chat: preset "${requested}" is not available, falling back to the parent's: ${String(error)}`);
		}
	}
	if (typeof parentHeader?.agentPreset === 'string') return parentHeader.agentPreset;
	return await defaultPresetId(runtime);
}

/**
 * Create a child chat.
 *
 * @param runtime - resolved services.
 * @param store - the link table.
 * @param options - parent id, task text, title, role, folder, model, preset, limits.
 * @returns the stored link record.
 */
export async function createChild(runtime, store, options) {
	const { parentId, task, title, role, workspace, provider, model, preset: wantedPreset, origin = 'tool', signal, maxDepth, maxChildren } = options;
	const about = normalizeRole(role);
	const depth = depthOf(runtime, store, parentId) + 1;
	if (Number.isInteger(maxDepth) && depth > maxDepth) {
		throw new Error(`this chat is already ${depth - 1} level(s) deep; chats may nest at most ${maxDepth} level(s)`);
	}
	const siblings = store.childrenOf(parentId);
	if (Number.isInteger(maxChildren) && siblings.length >= maxChildren) {
		throw new Error(`this chat already has ${siblings.length} child chat(s), the maximum; stop or reuse one instead of creating another`);
	}

	const parentAgent = runtime.agents.get(parentId);
	const parentHeader = parentAgent?.session?.header;
	const dir = workspace ?? parentHeader?.cwd;
	if (typeof dir !== 'string' || dir === '') {
		throw new Error('no folder for the new chat: pass an absolute "workspace" path');
	}
	const preset = await resolveChildPreset(runtime, wantedPreset, parentHeader);
	const workspaceEntity = await ensureWorkspace(runtime, dir);

	const sessionId = `session-chat-${randomUUID().replace(/-/g, '').slice(0, 12)}`;
	const agentOptions = modelOptionsFor(runtime, parentAgent, provider, model);
	const handle = await runtime.agents.create({
		sessionId,
		meta: {
			cwd: workspaceEntity.path,
			parentSession: parentId,
			delegationDepth: depth,
			...(preset === undefined ? {} : { agentPreset: preset })
		},
		...(agentOptions === undefined ? {} : { agentOptions }),
		setup: async (agentCtx) => {
			if (preset !== undefined) await runtime.agentPresets.mount(agentCtx, preset);
		}
	});

	let attached = false;
	try {
		signal?.throwIfAborted();
		await workspaceEntity.attachSession(sessionId);
		attached = true;
		if (typeof title === 'string' && title.trim() !== '') {
			try {
				runtime.sessionTitle?.rename(handle.agent.session, title.trim());
			} catch (error) {
				// A title is cosmetic; a chat that exists must not be thrown away for it.
				runtime.logger?.warn?.(`master-chat: could not title chat "${sessionId}": ${String(error)}`);
			}
		}
		store.upsert({
			id: sessionId,
			parentId,
			title: typeof title === 'string' && title.trim() !== '' ? title.trim() : undefined,
			role: about,
			workspace: workspaceEntity.path,
			depth,
			preset,
			provider: agentOptions?.provider,
			model: agentOptions?.model,
			status: 'idle',
			origin,
			createdAt: Date.now()
		});
		// A role alone is not work: the chat waits, and its first real message
		// carries the role instead (see sendToChild).
		const instruction = typeof task === 'string' && task.trim() !== '' ? composeTask(task, about) : '';
		if (instruction !== '') {
			// Exactly one followup: a second call would queue for the NEXT turn.
			handle.agent.followup(userMessage(instruction, { masterSessionId: parentId }));
			store.patch(sessionId, { status: 'running', lastError: undefined, ...(about === undefined ? {} : { roleSent: true }) });
			if (await waitUntilStarted(handle.agent, signal)) {
				watchChat(runtime, store, sessionId);
			} else {
				store.patch(sessionId, { status: 'idle' });
			}
		}
	} catch (error) {
		// Roll a half-created chat back so a failed call leaves no ghost session.
		store.remove(sessionId);
		if (attached) {
			try {
				await workspaceEntity.detachSession(sessionId);
			} catch (detachError) {
				runtime.logger?.warn?.(`master-chat: detach for chat "${sessionId}" failed: ${String(detachError)}`);
			}
		}
		try {
			await handle.dispose();
		} catch (disposeError) {
			runtime.logger?.warn?.(`master-chat: disposal for chat "${sessionId}" failed: ${String(disposeError)}`);
		}
		throw error;
	}

	return store.get(sessionId);
}

/** Whether a chat has been archived (hidden) by the person. */
export function isArchived(runtime, sessionId) {
	try {
		const archived = runtime.workspaceRegistry?.archivedSessionIds;
		return Array.isArray(archived) && archived.includes(sessionId);
	} catch {
		return false;
	}
}

/** Whether a delivery failure means "that chat is not there any more". */
export function isMissingChat(error) {
	const code = typeof error?.code === 'string' ? error.code : '';
	if (code === 'session/not-found' || code === 'SESSION_NOT_FOUND') return true;
	const message = String(error?.message ?? error);
	return /session\s+"[^"]*"\s+not found|unknown session|is archived/i.test(message);
}

/**
 * Deliver one message into a child chat.
 *
 * `sessionController.prompt` is the Web composer's own admission path: it uses
 * the live agent when there is one and resumes a stored session otherwise, so
 * a child created in an earlier run of the harness still receives messages.
 *
 * `mode` picks the delivery path: `queue` (default) holds the message for the
 * chat's next turn; `steer` injects it at the next step of the turn the chat is
 * running now, so a working chat sees it at once instead of after its turn.
 *
 * @returns the updated link record.
 */
export async function sendToChild(runtime, store, { sessionId, text, signal, mode }) {
	const delivery = mode === undefined ? 'queue' : mode;
	if (delivery !== 'queue' && delivery !== 'steer') {
		throw new Error(`unknown delivery mode "${String(mode)}"; use "queue" or "steer"`);
	}
	if (isArchived(runtime, sessionId)) {
		throw new Error(`chat "${sessionId}" is archived; open it first or create a new one`);
	}
	// A chat blocked in `chat_ask` is mid-turn: the text is the answer it waits
	// for, so handing it over completes that call instead of starting a turn.
	if (answerQuestion(runtime, store, sessionId, text)) {
		store.patch(sessionId, { lastError: undefined });
		return store.get(sessionId);
	}
	// A chat created with a role but no task has not heard its role yet: the
	// first message carries it, so the role is not just a label in the panel.
	const link = store.get(sessionId);
	const withRole = link !== undefined && link.role !== undefined && link.roleSent !== true;
	const body = withRole ? composeTask(text, link.role) : text;
	try {
		await runtime.sessionController.prompt(
			{
				requestId: randomUUID(),
				sessionId,
				mode: delivery,
				content: [{ type: 'text', text: body }]
			},
			signal ?? new AbortController().signal
		);
	} catch (error) {
		if (isMissingChat(error)) {
			store.patch(sessionId, { lastError: 'this chat no longer exists' });
			throw new Error(`chat "${sessionId}" no longer exists; call chat_list for the chats that do`);
		}
		throw error;
	}
	store.patch(sessionId, { status: 'running', lastError: undefined, ...(withRole ? { roleSent: true } : {}) });
	const agent = runtime.agents.get(sessionId);
	if (agent !== undefined) {
		if (await waitUntilStarted(agent, signal)) watchChat(runtime, store, sessionId);
		else store.patch(sessionId, { status: 'idle' });
	}
	return store.get(sessionId);
}

/** Bound on one notification note. */
export const NOTIFY_MAX_CHARS = 1_000;

/**
 * One injected note, shaped as a collapsed context row.
 *
 * `kind: 'plugin'` with a `notice` form is what the Chat view folds into a
 * one-line row: a notification is context, not something the person said, so it
 * must not look like a message from them.
 */
function noticeMessage(text, summary) {
	return Object.freeze({
		id: randomUUID(),
		role: 'user',
		content: Object.freeze([Object.freeze({ type: 'text', text })]),
		source: Object.freeze({ kind: 'plugin', plugin: 'master-chat', form: 'notice', summary })
	});
}

/**
 * Tell the team who is working, without handing anybody more work.
 *
 * The note is injected, never followed up: a busy member reads it at its next
 * step, an idle one finds it in front of its next turn, and nobody is woken
 * just to be told about somebody else. That is the point — two members editing
 * the same file is the failure this prevents, and waking them is not required
 * to prevent it.
 *
 * @param runtime - resolved services.
 * @param store - the link table.
 * @param options - the caller's id, the note, and optional chat ids or titles.
 * @returns the ids the note reached.
 */
export async function notifyTeam(runtime, store, { parentId, note, targets }) {
	const text = typeof note === 'string' ? note.trim().slice(0, NOTIFY_MAX_CHARS) : '';
	if (text === '') throw new Error('chat_notify needs a note: say who is working and on what');
	const children = store.childrenOf(parentId);
	if (children.length === 0) {
		throw new Error('this chat has no team yet; create a chat first, then tell the team what is happening');
	}
	const wanted = Array.isArray(targets) && targets.length > 0
		? children.filter((link) => targets.some((target) => {
			const wanted = String(target).trim().toLowerCase();
			return wanted === link.id || (link.title !== undefined && link.title.toLowerCase() === wanted);
		}))
		: children;
	if (wanted.length === 0) {
		throw new Error(`no chat of this team matches ${targets.map((target) => `"${String(target)}"`).join(', ')}; call chat_list to see the chats that do`);
	}
	const summary = `Team note: ${text.replace(/\s+/g, ' ').slice(0, 120)}`;
	const notified = [];
	for (const link of wanted) {
		const agent = runtime.agents.get(link.id);
		if (agent === undefined) continue;
		try {
			agent.inject(noticeMessage(text, summary));
			notified.push(link.id);
		} catch (error) {
			runtime.logger?.warn?.(`master-chat: could not notify ${link.id}: ${String(error)}`);
		}
	}
	return { notified };
}

/**
 * Wait until a child is idle, or the deadline passes.
 *
 * @returns `{status, timedOut}` — `status` is the live status at return.
 */
export async function waitForChild(runtime, store, { sessionId, timeoutMs, signal }) {
	const limit = Math.min(Math.max(1_000, timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS), MAX_WAIT_TIMEOUT_MS);
	const agent = runtime.agents.get(sessionId);
	if (agent === undefined) return { status: 'idle', timedOut: false };
	if (agent.status !== 'running' && !(await waitUntilStarted(agent, signal))) {
		return { status: 'idle', timedOut: false };
	}
	signal?.throwIfAborted();

	let timer;
	const timeout = new Promise((resolve) => {
		timer = setTimeout(() => resolve('timeout'), limit);
	});
	const aborted = new Promise((resolve) => {
		if (signal?.aborted === true) resolve('aborted');
		else signal?.addEventListener('abort', () => resolve('aborted'), { once: true });
	});
	let outcome;
	try {
		outcome = await Promise.race([
			agent.whenIdle().then(() => 'idle', () => 'idle'),
			timeout,
			aborted
		]);
	} finally {
		clearTimeout(timer);
	}
	if (outcome === 'aborted') signal?.throwIfAborted();
	if (outcome === 'timeout') {
		return { status: runtime.agents.get(sessionId)?.status ?? 'running', timedOut: true };
	}
	store.patch(sessionId, { status: 'idle' });
	return { status: 'idle', timedOut: false };
}

/**
 * Read one child's recent messages.
 *
 * @returns `{messages, preview}`; an unreadable log is reported, not thrown.
 */
export async function readChild(runtime, store, { sessionId, limit = 6 }) {
	let events = [];
	try {
		const snapshot = await runtime.sessionQuery.readSession(sessionId);
		events = snapshot?.events ?? [];
	} catch (error) {
		runtime.logger?.warn?.(`master-chat: could not read chat "${sessionId}": ${String(error)}`);
	}
	const messages = extractMessages(events, Math.min(Math.max(1, limit), 30));
	return { messages, preview: extractPreview(events) ?? store.get(sessionId)?.preview };
}

/**
 * Cancel what a child is doing right now.
 *
 * @returns the live status afterwards.
 */
export async function stopChild(runtime, store, { sessionId }) {
	const agent = runtime.agents.get(sessionId);
	if (agent === undefined || agent.status !== 'running') {
		store.patch(sessionId, { status: 'idle' });
		return 'idle';
	}
	try {
		await runtime.sessionController.cancel({ sessionId });
	} catch (error) {
		if (!isMissingChat(error)) throw error;
	}
	store.patch(sessionId, { status: 'idle' });
	return 'idle';
}

/**
 * A stored link plus its live status and title, as the tools and the panel
 * report it.
 *
 * @param runtime - resolved services.
 * @param link - the stored record.
 * @param title - a resolved title, when the caller already has one.
 * @returns the public view.
 */
export function linkView(runtime, link, title) {
	const agent = runtime.agents.get(link.id);
	return {
		id: link.id,
		title: title ?? link.title,
		role: link.role,
		status: agent?.status === 'running' ? 'running' : 'idle',
		depth: link.depth,
		workspace: link.workspace,
		preview: link.preview,
		archived: isArchived(runtime, link.id) || undefined,
		lastError: link.lastError,
		question: pendingQuestionOf(runtime, link.id),
		askedAt: link.askedAt,
		updatedAt: link.updatedAt,
		createdAt: link.createdAt
	};
}

/**
 * Resolve the live titles of a set of chats.
 *
 * The stored title is only the one this plugin set at creation; the harness may
 * have generated a better one from the first message since. One batched read
 * answers every id.
 *
 * @returns a map of id → title, missing entries when a chat has no title yet.
 */
export async function resolveTitles(runtime, ids, signal) {
	const titles = new Map();
	if (ids.length === 0) return titles;
	if (typeof runtime.sessionQuery?.readTitleSnapshots !== 'function') return titles;
	try {
		// A title read of a chat that is busy right now can wait on its log, and
		// the panel polls this: race it instead of letting the panel hang. The
		// read itself may not be cancellable, so the deadline is a race, not an
		// abort signal.
		const results = await withDeadline(
			runtime.sessionQuery.readTitleSnapshots(ids, signal),
			TITLE_TIMEOUT_MS,
			undefined
		);
		for (const result of Array.isArray(results) ? results : []) {
			if (result?.status !== 'fulfilled') continue;
			const title = result.value?.title?.title;
			if (typeof title === 'string' && title !== '') titles.set(result.sessionId, title);
		}
	} catch (error) {
		runtime.logger?.warn?.(`master-chat: could not resolve titles: ${String(error)}`);
	}
	return titles;
}

/**
 * Settle with `promise` unless `ms` passes first.
 *
 * Used for reads the panel is allowed to go without: a title read can wait on a
 * busy chat's log, and the panel must still answer.
 */
export function withDeadline(promise, ms, fallback) {
	let timer;
	const deadline = new Promise((resolve) => {
		timer = setTimeout(() => resolve(fallback), Math.max(1, ms));
		timer.unref?.();
	});
	return Promise.race([promise, deadline]).catch((error) => {
		if (error?.name === 'AbortError') return fallback;
		throw error;
	}).finally(() => clearTimeout(timer));
}

/**
 * The chats one chat created, with live status and titles.
 *
 * @param options.includeDescendants - walk the whole subtree, not just the
 *   direct children.
 */
export async function listChildren(runtime, store, { parentId, includeDescendants = false, signal }) {
	const links = includeDescendants ? store.descendantsOf(parentId) : store.childrenOf(parentId);
	const titles = await resolveTitles(runtime, links.map((link) => link.id), signal);
	return links.map((link) => linkView(runtime, link, titles.get(link.id)));
}
