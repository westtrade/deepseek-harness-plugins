/**
 * Master chat: one chat creates and runs other chats.
 *
 * A chat that has these tools can spawn a real child chat — a normal
 * conversation in the sidebar with its own context, its own folder and its own
 * transcript — hand it one task, and then wait for it, read it, steer it or stop
 * it. The link table is what makes that survivable across reloads: the parent
 * keeps working with a stored id, and the panel shows the whole tree.
 *
 * The host half owns three things: the tools the model calls, the small HTTP
 * API the panel talks to, and the reconciliation that forgets chats which no
 * longer exist after a restart.
 */
import { randomUUID } from 'node:crypto';
import path from 'node:path';

const REV = new URL(import.meta.url).search;

// Submodules are loaded through the plugin's own revision query so bumping
// `?rev=` in the profile reloads the whole graph, not just this file.
const { openChatStore } = await import('./store.js' + REV);
const chat = await import('./chat.js' + REV);
const { toParameterSchema } = await import('./tool-schema.js' + REV);

/** Plugin id, also the client bundle id. */
export const name = 'master-chat';

/** Services this plugin cannot work without. */
export const inject = ['webServer', 'agents', 'agentPresets', 'agentDefaultModel', 'sessionController', 'sessionTitle', 'sessionQuery', 'workspaceRegistry'];

/** Panel API: list and create. */
export const TEAM_PATH = '/api/master-chat/team';

/** Panel API: act on one chat. */
export const TEAM_ACTION_PREFIX = '/api/master-chat/team';

/** Where the link table lives when the caller does not say. */
function defaultStorePath() {
	const home = process.env.DSH_HOME ?? (process.env.HOME === undefined ? '' : path.join(process.env.HOME, '.dsh'));
	return path.join(home, 'master-chat.json');
}

/** A positive integer from config, or the fallback. */
function positive(value, fallback) {
	return Number.isInteger(value) && value > 0 ? value : fallback;
}

/** Write one JSON response. */
function sendJson(res, status, payload) {
	const body = JSON.stringify(payload);
	res.writeHead(status, {
		'content-type': 'application/json; charset=utf-8',
		'content-length': Buffer.byteLength(body),
		'cache-control': 'no-store'
	});
	res.end(body);
}

/** Read a JSON request body. */
async function readJson(req) {
	const chunks = [];
	let size = 0;
	for await (const chunk of req) {
		size += chunk.length;
		if (size > 256 * 1024) throw Object.assign(new Error('request body is too large'), { status: 413 });
		chunks.push(chunk);
	}
	const raw = Buffer.concat(chunks).toString('utf8').trim();
	if (raw === '') return {};
	try {
		const parsed = JSON.parse(raw);
		return parsed !== null && typeof parsed === 'object' ? parsed : {};
	} catch {
		throw Object.assign(new Error('request body is not JSON'), { status: 400 });
	}
}

/** Drop keys whose value is undefined so strict output schemas accept them. */
function compact(value) {
	if (Array.isArray(value)) return value.map(compact);
	if (value !== null && typeof value === 'object') {
		const out = {};
		for (const [key, entry] of Object.entries(value)) {
			if (entry === undefined) continue;
			out[key] = compact(entry);
		}
		return out;
	}
	return value;
}

/** The one-chat shape every tool returns. */
const CHAT_SCHEMA = {
	type: 'object',
	additionalProperties: false,
	required: ['id', 'status', 'depth'],
	properties: {
		id: { type: 'string', description: 'Chat id; pass it to the other chat tools.' },
		title: { type: 'string', description: 'Title shown in the chat list.' },
		role: { type: 'string', description: 'The role this chat was given, in its own words.' },
		status: { type: 'string', enum: ['idle', 'running'], description: 'Whether the chat is working right now.' },
		depth: { type: 'number', description: 'How far below the top-level chat this one sits.' },
		workspace: { type: 'string', description: 'Folder the chat works in.' },
		preview: { type: 'string', description: 'The last thing this chat said.' },
		question: { type: 'string', description: 'The question this chat is waiting for you to answer.' },
		askedAt: { type: 'number', description: 'When that question was asked.' },
		archived: { type: 'boolean', description: 'Set when the person archived the chat.' },
		lastError: { type: 'string', description: 'Why the last delivery failed, when it did.' },
		updatedAt: { type: 'number' },
		createdAt: { type: 'number' }
	}
};

/** Describe one chat in one line of tool text. */
function describeChat(value) {
	const title = value.title === undefined ? value.id : `"${value.title}"`;
	const parts = [`${title} (${value.id}) — ${value.status}`];
	if (value.role !== undefined) parts.push(`role: ${value.role}`);
	if (value.workspace !== undefined) parts.push(`in ${value.workspace}`);
	if (value.archived === true) parts.push('archived');
	if (value.question !== undefined) parts.push('waiting for your answer');
	if (value.lastError !== undefined) parts.push(`last error: ${value.lastError}`);
	return parts.join(', ');
}

/**
 * Resolve a chat the caller names by id or by title.
 *
 * Models mix up ids, and the title is what a person sees, so both are accepted.
 * Only chats below the caller count: a tool must never let one chat reach into
 * an unrelated conversation.
 */
async function resolveChild(runtime, store, callerId, wanted) {
	const text = String(wanted ?? '').trim();
	if (text === '') throw new Error('pass the chat id from chat_list');
	const owned = store.descendantsOf(callerId);
	const byId = owned.find((link) => link.id === text);
	if (byId !== undefined) return byId;
	const titles = await chat.resolveTitles(runtime, owned.map((link) => link.id));
	const needle = text.toLowerCase();
	const matches = owned.filter((link) => (titles.get(link.id) ?? link.title ?? '').toLowerCase() === needle);
	if (matches.length === 1) return matches[0];
	if (matches.length > 1) {
		throw new Error(`several chats are titled "${text}": use the id (${matches.map((link) => link.id).join(', ')})`);
	}
	throw new Error(`no chat "${text}" below this one; call chat_list to see the chats this chat created`);
}

/**
 * Install the plugin.
 *
 * @param ctx - the plugin context.
 * @param config - `{ storePath?, maxDepth?, maxChildren?, waitTimeoutMs?, questionTimeoutMs?, forwardQuestions?, maxQuestions?, childPreset? }`.
 */
export async function apply(ctx, config = {}) {
	const maxDepth = positive(config.maxDepth, 3);
	const maxChildren = positive(config.maxChildren, 24);
	const waitTimeoutMs = Math.min(positive(config.waitTimeoutMs, chat.DEFAULT_WAIT_TIMEOUT_MS), chat.MAX_WAIT_TIMEOUT_MS);
	const questionTimeoutMs = Math.min(positive(config.questionTimeoutMs, chat.DEFAULT_QUESTION_TIMEOUT_MS), chat.MAX_QUESTION_TIMEOUT_MS);
	// A chat that ends its turn on a question is forwarded to its creator. Off by
	// configuration, `chat_ask` still works: only the automatic forwarding stops.
	const forwardQuestions = config.forwardQuestions !== false;
	const maxQuestions = positive(config.maxQuestions, 12);
	/**
	 * The preset every team member is created on.
	 *
	 * A master usually runs the management preset, which has no delegation
	 * tools; a member must not inherit that, because the team is where the
	 * subagents live. `standard` is the shipped preset that has them; an
	 * unavailable one falls back to the parent's preset.
	 */
	const childPreset = typeof config.childPreset === 'string' && config.childPreset.trim() !== ''
		? config.childPreset.trim()
		: 'standard';
	const store = await openChatStore({ file: config.storePath ?? defaultStorePath() });
	if (store.loadError !== undefined) ctx.logger?.warn?.(`master-chat: link table could not be read: ${String(store.loadError)}`);

	// The services are captured once: timers, watchers and HTTP handlers run
	// outside this plugin's context and could not resolve them later.
	const runtime = {
		agents: ctx.agents,
		agentPresets: ctx.agentPresets,
		agentDefaultModel: ctx.agentDefaultModel,
		sessionController: ctx.sessionController,
		sessionTitle: ctx.sessionTitle,
		sessionQuery: ctx.sessionQuery,
		workspaceRegistry: ctx.workspaceRegistry,
		logger: ctx.logger,
		watchers: new Map(),
		// Chats blocked in `chat_ask`, keyed by chat id. In memory on purpose: a
		// question dies with the turn that asked it.
		questions: new Map(),
		forwardQuestions,
		maxQuestions,
		childPreset
	};

	// A chat that was running when the process stopped is not running now.
	let reconciled = false;
	for (const link of store.list()) {
		if (link.status === 'running' && runtime.agents.get(link.id) === undefined) {
			store.patch(link.id, { status: 'idle' });
			reconciled = true;
		}
	}
	if (reconciled) {
		try {
			// Land the correction before anything can read the file again.
			await store.flush();
		} catch (error) {
			ctx.logger?.warn?.(`master-chat: could not save the reconciled link table: ${String(error)}`);
		}
	}

	const viewOf = async (id) => {
		const link = store.get(id);
		if (link === undefined) throw new Error(`chat "${id}" is not in this chat's team`);
		const titles = await chat.resolveTitles(runtime, [id]);
		return chat.linkView(runtime, link, titles.get(id));
	};

	/** The folder a new chat gets: the caller's, or one the caller named. */
	const folderFor = (parentId, workspace) => {
		if (typeof workspace !== 'string' || workspace.trim() === '') return undefined;
		const dir = workspace.trim();
		if (path.isAbsolute(dir)) return dir;
		const base = runtime.agents.get(parentId)?.session?.header?.cwd ?? process.cwd();
		return path.resolve(base, dir);
	};

	/** Run a create request and answer with the new chat. */
	const spawn = async (parentId, request, signal, origin) => {
		const task = typeof request.task === 'string' && request.task.trim() !== '' ? request.task.trim() : undefined;
		const link = await chat.createChild(runtime, store, {
			parentId,
			task,
			title: typeof request.title === 'string' ? request.title : undefined,
			role: typeof request.role === 'string' ? request.role : undefined,
			workspace: folderFor(parentId, request.workspace),
			provider: typeof request.provider === 'string' ? request.provider : undefined,
			model: typeof request.model === 'string' ? request.model : undefined,
			preset: childPreset,
			origin,
			signal,
			maxDepth,
			maxChildren
		});
		let reply;
		let timedOut;
		if (request.wait === true && task !== undefined) {
			const outcome = await chat.waitForChild(runtime, store, {
				sessionId: link.id,
				timeoutMs: Number.isInteger(request.timeoutMs) ? request.timeoutMs : waitTimeoutMs,
				signal
			});
			timedOut = outcome.timedOut === true ? true : undefined;
			reply = (await chat.readChild(runtime, store, { sessionId: link.id, limit: 1 })).preview;
		}
		return compact({ chat: await viewOf(link.id), reply, timedOut });
	};

	// ---- tools -------------------------------------------------------------

	const tools = [
		{
			name: 'chat_create',
			description:
				'Create a separate chat and start it on a task. The new chat is an ordinary conversation: it appears in the person\'s chat list and in this chat\'s Team panel, it has its own context window, its own transcript and its own folder, and the person can open it and type into it. Use it to split independent work, to run a long job while this chat keeps talking, or to keep one job\'s context out of this conversation. The chat receives the task as its first message. Without `wait` the call returns at once and you check on it later with chat_wait or chat_read; with `wait: true` the call returns its first answer.',
			parameters: {
				task: {
					type: 'string',
					description: 'The task the new chat starts on, written as a complete instruction — it does not see this conversation. Omit to create the chat without starting it.'
				},
				title: {
					type: 'string',
					description: 'Short title for the chat, shown in the chat list and the Team panel. Use it to make the chat recognisable later.'
				},
				role: {
					type: 'string',
					description: 'Who the chat is, in one or two sentences — "reviewer who only reads diffs and never edits", "the one who writes the migration". The role travels in front of the chat\'s first message, so the chat knows it from the start; it is kept in the Team panel and in chat_list.'
				},
				workspace: {
					type: 'string',
					description: 'Folder the chat works in. An absolute path, or a path relative to this chat\'s folder. Defaults to this chat\'s folder.'
				},
				provider: { type: 'string', description: 'Model provider for the new chat; defaults to this chat\'s model.' },
				model: { type: 'string', description: 'Model id for the new chat; pass together with provider.' },
				wait: { type: 'boolean', description: 'Wait for the chat\'s first answer before returning. Defaults to false.' },
				timeoutMs: { type: 'number', description: `How long to wait, in milliseconds, when wait is set. Defaults to ${waitTimeoutMs}.` }
			},
			timeoutMs: chat.MAX_WAIT_TIMEOUT_MS + 30_000,
			output: {
				schema: {
					type: 'object',
					additionalProperties: false,
					required: ['chat'],
					properties: {
						chat: CHAT_SCHEMA,
						reply: { type: 'string', description: 'The chat\'s answer, when wait was set.' },
						timedOut: { type: 'boolean', description: 'Set when the wait deadline passed first.' }
					}
				},
				render(_args, value) {
					const tail = value.reply !== undefined
						? `\n\nIt answered:\n${value.reply}`
						: value.timedOut === true
							? '\n\nIt is still working; call chat_wait or chat_read to follow it.'
							: '\n\nIt is working; call chat_wait or chat_read to follow it.';
					return [{ type: 'text', text: `Started a chat: ${describeChat(value.chat)}.${tail}` }];
				}
			},
			async execute(args, exec) {
				const parentId = exec?.agent?.id;
				if (typeof parentId !== 'string') throw new Error('chat_create needs to run inside a chat');
				return await spawn(parentId, args ?? {}, exec?.signal, 'tool');
			}
		},
		{
			name: 'chat_send',
			description:
				'Send another message to a chat you created. Use it to give a follow-up instruction, answer a question the chat asked, or hand it more work — it keeps its whole transcript. When that chat is blocked waiting for your answer, the message becomes the answer and the chat continues at once instead of starting a new turn. `mode: "queue"` (the default) holds the message for the chat\'s next turn; `mode: "steer"` puts it into the turn the chat is running now at its next step, so a working chat sees it right away. With `wait: true` the call returns that chat\'s answer; without it the call returns at once.',
			parameters: {
				chat: { type: 'string', required: true, description: 'Chat id (or exact title) from chat_list.' },
				message: { type: 'string', required: true, description: 'The message to deliver, written as a complete instruction.' },
				mode: {
					type: 'string',
					enum: ['queue', 'steer'],
					description: 'How the message reaches the chat. "queue" (default) waits for the chat\'s next turn — use it for the next task. "steer" injects it into the turn the chat is running now at its next step — use it to correct or redirect a working chat without waiting for its turn to end.'
				},
				wait: { type: 'boolean', description: 'Wait for the chat to answer this message. Defaults to false.' },
				timeoutMs: { type: 'number', description: `How long to wait, in milliseconds, when wait is set. Defaults to ${waitTimeoutMs}.` }
			},
			timeoutMs: chat.MAX_WAIT_TIMEOUT_MS + 30_000,
			output: {
				schema: {
					type: 'object',
					additionalProperties: false,
					required: ['chat'],
					properties: {
						chat: CHAT_SCHEMA,
						reply: { type: 'string', description: 'The chat\'s answer, when wait was set.' },
						timedOut: { type: 'boolean', description: 'Set when the wait deadline passed first.' }
					}
				},
				render(args, value) {
					const tail = value.reply !== undefined
						? `\n\nIt answered:\n${value.reply}`
						: value.timedOut === true
							? '\n\nIt is still working; call chat_wait or chat_read to follow it.'
							: args?.mode === 'steer'
								? '\n\nThe message was steered into its current turn.'
								: '\n\nThe message is queued.';
					return [{ type: 'text', text: `Message delivered to ${describeChat(value.chat)}.${tail}` }];
				}
			},
			async execute(args, exec) {
				const parentId = exec?.agent?.id;
				if (typeof parentId !== 'string') throw new Error('chat_send needs to run inside a chat');
				const text = typeof args?.message === 'string' ? args.message.trim() : '';
				if (text === '') throw new Error('pass the message to deliver');
				const mode = args?.mode === undefined ? 'queue' : args.mode;
				if (mode !== 'queue' && mode !== 'steer') {
					throw new Error('mode must be "queue" or "steer"');
				}
				const link = await resolveChild(runtime, store, parentId, args?.chat);
				await chat.sendToChild(runtime, store, { sessionId: link.id, text, mode, signal: exec?.signal });
				let reply;
				let timedOut;
				if (args?.wait === true) {
					const outcome = await chat.waitForChild(runtime, store, {
						sessionId: link.id,
						timeoutMs: Number.isInteger(args?.timeoutMs) ? args.timeoutMs : waitTimeoutMs,
						signal: exec?.signal
					});
					timedOut = outcome.timedOut === true ? true : undefined;
					reply = (await chat.readChild(runtime, store, { sessionId: link.id, limit: 1 })).preview;
				}
				return compact({ chat: await viewOf(link.id), reply, timedOut });
			}
		},
		{
			name: 'chat_ask',
			description:
				'Ask the chat that created you a question and wait for its answer. Use it when you are missing a decision, a detail or a permission you cannot supply yourself — do not guess, and do not stop and ask the person directly: that chat decides, and when only the person can settle it, that chat asks them and relays their answer. Do not use it to report results; your final answer already reaches that chat.',
			parameters: {
				question: {
					type: 'string',
					required: true,
					description: 'The question, with the context needed to answer it without reading this chat.'
				},
				timeoutMs: {
					type: 'number',
					description: `How long to wait for the answer, in milliseconds. Defaults to ${questionTimeoutMs}; the maximum is ${chat.MAX_QUESTION_TIMEOUT_MS}.`
				}
			},
			timeoutMs: chat.MAX_QUESTION_TIMEOUT_MS + 30_000,
			output: {
				schema: {
					type: 'object',
					additionalProperties: false,
					required: ['answer'],
					properties: {
						answer: { type: 'string', description: 'What the chat that created this one answered.' },
						timedOut: { type: 'boolean', description: 'Set when nobody answered before the deadline.' }
					}
				},
				render(_args, value) {
					if (value.timedOut === true) {
						return [{ type: 'text', text: 'Nobody answered in time. Continue with what you have, or finish and say what you still need.' }];
					}
					return [{ type: 'text', text: `Answer:\n${value.answer}` }];
				}
			},
			async execute(args, exec) {
				const sessionId = exec?.agent?.id;
				if (typeof sessionId !== 'string') throw new Error('chat_ask needs to run inside a chat');
				const outcome = await chat.askParent(runtime, store, {
					sessionId,
					question: args?.question,
					timeoutMs: Number.isInteger(args?.timeoutMs) ? args.timeoutMs : questionTimeoutMs,
					signal: exec?.signal
				});
				return compact({ answer: outcome.answer ?? '', timedOut: outcome.timedOut === true ? true : undefined });
			}
		},
		{
			name: 'chat_notify',
			description:
				'Tell the chats of your team what is going on — who is working, on what, and what they must not touch — so two of them do not edit the same files or fight over the same build. The note is delivered as context and does NOT start a turn: a busy chat reads it at its next step, an idle one finds it in front of its next turn. Use it before you hand out parallel work.',
			parameters: {
				note: {
					type: 'string',
					required: true,
					description: 'What the team must know, in one or two sentences. Name the chats and the files or areas each one owns.'
				},
				chats: {
					type: 'array',
					description: 'Chat ids or exact titles to tell. Omit to tell the whole team.',
					items: { type: 'string' }
				}
			},
			output: {
				schema: {
					type: 'object',
					additionalProperties: false,
					required: ['notified'],
					properties: {
						notified: {
							type: 'array',
							description: 'The chats that received the note.',
							items: { type: 'string' }
						}
					}
				},
				render(_args, value) {
					return [{ type: 'text', text: `Told ${value.notified.length} chat(s): ${value.notified.join(', ')}. They see it at their next step; none of them was woken for it.` }];
				}
			},
			async execute(args, exec) {
				const parentId = exec?.agent?.id;
				if (typeof parentId !== 'string') throw new Error('chat_notify needs to run inside a chat');
				const outcome = await chat.notifyTeam(runtime, store, {
					parentId,
					note: args?.note,
					targets: Array.isArray(args?.chats) ? args.chats : undefined
				});
				return { notified: outcome.notified };
			}
		},
		{
			name: 'chat_wait',
			description:
				'Wait for a chat you created to finish its current work, then return what it said. Returns `timedOut: true` when the deadline passes while it is still working — call it again to keep waiting. Waiting holds this turn, so prefer a short timeout and do other work in between.',
			parameters: {
				chat: { type: 'string', required: true, description: 'Chat id (or exact title) from chat_list.' },
				timeoutMs: { type: 'number', description: `Longest wait in milliseconds. Defaults to ${waitTimeoutMs}; the maximum is ${chat.MAX_WAIT_TIMEOUT_MS}.` }
			},
			timeoutMs: chat.MAX_WAIT_TIMEOUT_MS + 30_000,
			output: {
				schema: {
					type: 'object',
					additionalProperties: false,
					required: ['chat', 'status'],
					properties: {
						chat: CHAT_SCHEMA,
						status: { type: 'string', enum: ['idle', 'running'] },
						timedOut: { type: 'boolean', description: 'Set when the deadline passed while the chat was still working.' },
						reply: { type: 'string', description: 'The last thing the chat said.' }
					}
				},
				render(_args, value) {
					const head = `${describeChat(value.chat)}.`;
					if (value.timedOut === true) return [{ type: 'text', text: `${head}\n\nStill working when the wait expired.` }];
					return [{ type: 'text', text: value.reply === undefined ? `${head}\n\nIt has said nothing yet.` : `${head}\n\nIt said:\n${value.reply}` }];
				}
			},
			async execute(args, exec) {
				const parentId = exec?.agent?.id;
				if (typeof parentId !== 'string') throw new Error('chat_wait needs to run inside a chat');
				const link = await resolveChild(runtime, store, parentId, args?.chat);
				const outcome = await chat.waitForChild(runtime, store, {
					sessionId: link.id,
					timeoutMs: Number.isInteger(args?.timeoutMs) ? args.timeoutMs : waitTimeoutMs,
					signal: exec?.signal
				});
				const read = await chat.readChild(runtime, store, { sessionId: link.id, limit: 1 });
				return compact({
					chat: await viewOf(link.id),
					status: outcome.status,
					timedOut: outcome.timedOut === true ? true : undefined,
					reply: read.preview
				});
			}
		},
		{
			name: 'chat_read',
			description:
				'Read the recent messages of a chat you created without blocking: its last answers plus the instruction it is working from. Use it to check progress, or to see what a chat said before you decide what to send it next.',
			parameters: {
				chat: { type: 'string', required: true, description: 'Chat id (or exact title) from chat_list.' },
				limit: { type: 'number', description: 'How many of the chat\'s answers to return, newest last. Defaults to 6.' }
			},
			output: {
				schema: {
					type: 'object',
					additionalProperties: false,
					required: ['chat', 'messages'],
					properties: {
						chat: CHAT_SCHEMA,
						messages: {
							type: 'array',
							items: {
								type: 'object',
								additionalProperties: false,
								required: ['role', 'text'],
								properties: {
									role: { type: 'string', enum: ['user', 'assistant'] },
									text: { type: 'string' }
								}
							}
						}
					}
				},
				render(_args, value) {
					const body = value.messages.length === 0
						? 'It has said nothing yet.'
						: value.messages.map((message) => `${message.role === 'user' ? 'Instruction' : 'Answer'}:\n${message.text}`).join('\n\n');
					return [{ type: 'text', text: `${describeChat(value.chat)}.\n\n${body}` }];
				}
			},
			async execute(args, exec) {
				const parentId = exec?.agent?.id;
				if (typeof parentId !== 'string') throw new Error('chat_read needs to run inside a chat');
				const link = await resolveChild(runtime, store, parentId, args?.chat);
				const read = await chat.readChild(runtime, store, {
					sessionId: link.id,
					limit: Number.isInteger(args?.limit) ? args.limit : 6
				});
				return compact({
					chat: await viewOf(link.id),
					messages: read.messages.map((message) => ({ role: message.role, text: message.text }))
				});
			}
		},
		{
			name: 'chat_list',
			description:
				'List the chats this chat created: id, title, whether each one is working, its folder and the last thing it said. Call it before chat_send or chat_wait when you are not sure of an id.',
			parameters: {
				includeDescendants: { type: 'boolean', description: 'Include chats created by your chats, not just your direct children. Defaults to false.' }
			},
			output: {
				schema: {
					type: 'object',
					additionalProperties: false,
					required: ['chats'],
					properties: {
						chats: { type: 'array', items: CHAT_SCHEMA }
					}
				},
				render(_args, value) {
					if (value.chats.length === 0) return [{ type: 'text', text: 'This chat has not created any chats yet.' }];
					const lines = value.chats.map((entry) => {
						const preview = entry.preview === undefined ? '' : ` — ${entry.preview.slice(0, 160)}`;
						const waiting = entry.question === undefined ? '' : `\n  waiting for your answer: ${entry.question.slice(0, 300)}`;
						return `- ${describeChat(entry)}${preview}${waiting}`;
					});
					return [{ type: 'text', text: lines.join('\n') }];
				}
			},
			async execute(args, exec) {
				const parentId = exec?.agent?.id;
				if (typeof parentId !== 'string') throw new Error('chat_list needs to run inside a chat');
				const chats = await chat.listChildren(runtime, store, {
					parentId,
					includeDescendants: args?.includeDescendants === true,
					signal: exec?.signal
				});
				return compact({ chats });
			}
		},
		{
			name: 'chat_stop',
			description:
				'Cancel what a chat you created is doing right now. The chat keeps its transcript and can be sent more work afterwards. Use it when a chat is stuck, going the wrong way, or no longer needed.',
			parameters: {
				chat: { type: 'string', required: true, description: 'Chat id (or exact title) from chat_list.' }
			},
			output: {
				schema: {
					type: 'object',
					additionalProperties: false,
					required: ['chat'],
					properties: { chat: CHAT_SCHEMA }
				},
				render(_args, value) {
					return [{ type: 'text', text: `Stopped ${describeChat(value.chat)}.` }];
				}
			},
			async execute(args, exec) {
				const parentId = exec?.agent?.id;
				if (typeof parentId !== 'string') throw new Error('chat_stop needs to run inside a chat');
				const link = await resolveChild(runtime, store, parentId, args?.chat);
				await chat.stopChild(runtime, store, { sessionId: link.id });
				return compact({ chat: await viewOf(link.id) });
			}
		}
	];

	ctx.inject(['tools'], (toolCtx) => {
		for (const definition of tools) {
			try {
				toolCtx.tools.register({ ...definition, parameters: toParameterSchema(definition.parameters) });
			} catch (error) {
				toolCtx.logger?.warn?.(`master-chat: tool "${definition.name}" was not registered: ${String(error)}`);
			}
		}
	});

	// ---- panel API ---------------------------------------------------------

	/** Everything the panel shows for one chat. */
	const teamPayload = async (sessionId) => {
		const children = await chat.listChildren(runtime, store, { parentId: sessionId });
		// The folder is already known from the live chat, so a slow title read
		// never costs the panel its header; the title itself is capped because
		// reading the log of a busy chat can wait until it yields.
		let parent = {};
		try {
			parent.cwd = runtime.agents.get(sessionId)?.session?.header?.cwd;
		} catch {
			// A chat the registry cannot describe simply has no folder shown.
		}
		try {
			const snapshot = await chat.withDeadline(
				runtime.sessionQuery.readTitleSnapshot(sessionId),
				chat.TITLE_TIMEOUT_MS,
				undefined
			);
			parent = { cwd: snapshot?.session?.cwd ?? parent.cwd, title: snapshot?.title?.title };
		} catch (error) {
			ctx.logger?.warn?.(`master-chat: could not read chat "${sessionId}": ${String(error)}`);
		}
		return compact({ sessionId, parent, children, limits: { maxDepth, maxChildren } });
	};

	/** One chat the panel acts on, checked against the master it claims. */
	const ownedChild = (sessionId, id) => {
		const link = store.get(id);
		if (link === undefined || link.parentId !== sessionId) {
			throw Object.assign(new Error('that chat is not part of this chat\'s team'), { status: 404 });
		}
		return link;
	};

	ctx.effect(() => ctx.webServer.register({
		auth: 'anonymous',
		kind: 'exact',
		path: TEAM_PATH,
		handler: async (req, res) => {
			try {
				if (req.method === 'GET' || req.method === 'HEAD') {
					const url = new URL(req.url ?? TEAM_PATH, 'http://localhost');
					const sessionId = url.searchParams.get('sessionId') ?? '';
					if (sessionId === '') return sendJson(res, 400, { error: 'sessionId is required', field: 'sessionId' });
					return sendJson(res, 200, await teamPayload(sessionId));
				}
				if (req.method === 'POST') {
					const body = await readJson(req);
					const sessionId = typeof body.sessionId === 'string' ? body.sessionId : '';
					if (sessionId === '') return sendJson(res, 400, { error: 'sessionId is required', field: 'sessionId' });
					const created = await spawn(sessionId, { ...body, wait: false }, undefined, 'ui');
					return sendJson(res, 200, created);
				}
				return sendJson(res, 405, { error: 'method not allowed', allow: 'GET, HEAD, POST' });
			} catch (error) {
				return sendJson(res, typeof error?.status === 'number' ? error.status : 500, { error: String(error?.message ?? error) });
			}
		}
	}), 'master-chat: team route');

	ctx.effect(() => ctx.webServer.register({
		auth: 'anonymous',
		kind: 'prefix',
		path: TEAM_ACTION_PREFIX,
		handler: async (req, res) => {
			try {
				if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed', allow: 'POST' });
				const url = new URL(req.url ?? '/', 'http://localhost');
				const rest = url.pathname.slice(TEAM_ACTION_PREFIX.length + 1).split('/').filter((part) => part !== '');
				const id = decodeURIComponent(rest[0] ?? '');
				const action = rest[1] ?? '';
				if (id === '' || (action !== 'message' && action !== 'stop')) {
					return sendJson(res, 404, { error: 'unknown action' });
				}
				const body = await readJson(req);
				const sessionId = typeof body.sessionId === 'string' ? body.sessionId : '';
				if (sessionId === '') return sendJson(res, 400, { error: 'sessionId is required', field: 'sessionId' });
				ownedChild(sessionId, id);
				if (action === 'stop') {
					await chat.stopChild(runtime, store, { sessionId: id });
					return sendJson(res, 200, { chat: await viewOf(id) });
				}
				const text = typeof body.message === 'string' ? body.message.trim() : '';
				if (text === '') return sendJson(res, 400, { error: 'message is required', field: 'message' });
				await chat.sendToChild(runtime, store, { sessionId: id, text });
				return sendJson(res, 200, { chat: await viewOf(id) });
			} catch (error) {
				return sendJson(res, typeof error?.status === 'number' ? error.status : 500, { error: String(error?.message ?? error) });
			}
		}
	}), 'master-chat: chat action route');
}
