/**
 * A fake Host for the plugin's own tests.
 *
 * The plugin only ever touches injected services, so a test can drive the whole
 * host half — tools, routes, orchestration — against these small stand-ins
 * without a running harness, a model provider or a real session log.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

/** Keys a JSON Schema node may carry in this harness's supported subset. */
const SCHEMA_KEYS = new Set(['type', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const', 'description', 'title']);

/**
 * Assert one schema node is in the subset the harness accepts.
 *
 * The registry rejects an unsupported keyword at registration time, and a
 * boolean `required` is the mistake that silently breaks strict providers — so
 * the fake fails as loudly as the real one.
 */
export function assertSchema(node, at) {
	if (node === null || typeof node !== 'object') throw new Error(`${at}: schema node must be an object`);
	for (const [key, value] of Object.entries(node)) {
		if (!SCHEMA_KEYS.has(key)) throw new Error(`${at}: unsupported schema keyword "${key}"`);
		if (key === 'required' && !Array.isArray(value)) throw new Error(`${at}: "required" must be an array, got ${typeof value}`);
		if (key === 'properties') {
			for (const [name, child] of Object.entries(value)) assertSchema(child, `${at}.properties.${name}`);
		}
		if (key === 'items') assertSchema(value, `${at}.items`);
	}
	return node;
}

/** A frozen user message shaped like the harness's own. */
export function userMessage(text) {
	return { id: `m-${Math.random().toString(16).slice(2)}`, role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } };
}

/** A finished assistant turn in a fake log. */
export function assistantEvent(text, time = Date.now(), seq = 1) {
	return {
		type: 'assistant/message',
		seq,
		time,
		data: { turn: 1, step: 1, message: { id: 'a', role: 'assistant', content: [{ type: 'text', text }], source: { kind: 'model', provider: 'p', model: 'm' } }, stream: [] }
	};
}

/**
 * Build the fake host.
 *
 * @param options.root - a directory the workspace registry may hand out.
 * @returns `{ ctx, state, runtime, finish, emit, route, close }`.
 */
export async function createFakeHost(options = {}) {
	const root = options.root ?? (await mkdtemp(path.join(tmpdir(), 'master-chat-test-')));
	const state = {
		agents: new Map(),
		creates: [],
		sessions: new Map(),
		events: new Map(),
		titles: new Map(),
		slowTitles: new Set(),
		workspaces: [],
		archived: [],
		followups: [],
		steers: [],
		injected: [],
		prompts: [],
		cancels: [],
		renames: [],
		disposed: [],
		detached: [],
		mounted: [],
		presets: new Set(['default', 'standard']),
		tools: new Map(),
		routes: [],
		logs: [],
		defaultModel: options.defaultModel ?? { provider: 'test-provider', model: 'test-model' }
	};

	/** One live agent; `finish()` settles its `whenIdle()`. */
	const makeAgent = ({ sessionId, header, cwd, options }) => {
		const idleResolvers = [];
		const agent = {
			id: sessionId,
			status: 'idle',
			options,
			session: { id: sessionId, header: { id: sessionId, cwd, isSeeded: false, ...header } },
			inbox: [],
			followup(message) {
				state.followups.push({ sessionId, message });
				agent.status = 'running';
			},
			steer(message) {
				state.steers.push({ sessionId, message });
				agent.status = 'running';
			},
			inject(message) {
				state.injected.push({ sessionId, message });
			},
			send() {},
			cancel() {
				agent.status = 'idle';
			},
			whenIdle() {
				if (agent.status !== 'running') return Promise.resolve();
				return new Promise((resolve) => idleResolvers.push(resolve));
			},
			finish() {
				agent.status = 'idle';
				while (idleResolvers.length > 0) idleResolvers.shift()();
			}
		};
		state.agents.set(sessionId, agent);
		return agent;
	};

	const agents = {
		get: (id) => state.agents.get(id),
		list: () => [...state.agents.values()],
		roots: () => [...state.agents.values()],
		async create(request) {
			state.creates.push(request);
			const header = {
				id: request.sessionId,
				createdAt: Date.now(),
				cwd: request.meta?.cwd,
				parentSession: request.meta?.parentSession,
				isSeeded: request.meta?.isSeeded ?? false,
				...(request.meta?.origin === undefined ? {} : { origin: request.meta.origin }),
				...(request.meta?.delegationDepth === undefined ? {} : { delegationDepth: request.meta.delegationDepth }),
				...(request.meta?.agentPreset === undefined ? {} : { agentPreset: request.meta.agentPreset })
			};
			const agent = makeAgent({ sessionId: request.sessionId, header, cwd: request.meta?.cwd, options: request.agentOptions });
			if (typeof request.setup === 'function') await request.setup({ id: request.sessionId });
			return {
				agent,
				async dispose() {
					state.disposed.push(request.sessionId);
					state.agents.delete(request.sessionId);
				}
			};
		}
	};

	const sessionController = {
		async prompt(request) {
			state.prompts.push(request);
			const agent = state.agents.get(request.sessionId);
			if (agent === undefined) {
				if (!state.sessions.has(request.sessionId)) {
					throw Object.assign(new Error(`session "${request.sessionId}" not found`), { code: 'session/not-found' });
				}
				return { accepted: true };
			}
			const message = { id: 'p', role: 'user', content: request.content, source: { kind: 'user' } };
			if (request.mode === 'steer') agent.steer(message);
			else agent.followup(message);
			return { accepted: true };
		},
		async cancel(request) {
			state.cancels.push(request.sessionId);
			state.agents.get(request.sessionId)?.cancel();
		},
		async create(request) {
			return { sessionId: request.sessionId ?? 'session-made' };
		}
	};

	const sessionTitle = {
		rename(session, title) {
			state.renames.push({ sessionId: session.id, title });
			state.titles.set(session.id, title);
		},
		get: (session) => state.titles.get(session.id)
	};

	const sessionQuery = {
		async readSession(sessionId) {
			const header = state.agents.get(sessionId)?.session.header ?? { id: sessionId, createdAt: 0, isSeeded: false };
			return { session: header, inheritedEventCount: 0, events: state.events.get(sessionId) ?? [] };
		},
		async readTitle(sessionId) {
			const title = state.titles.get(sessionId);
			return title === undefined ? undefined : { title };
		},
		async readTitleSnapshot(sessionId) {
			// `state.slowTitles` models a chat whose log read waits on a running
			// turn: the promise never settles, cancellable or not — exactly the
			// case the panel's own deadline has to cover.
			if (state.slowTitles.has(sessionId)) {
				return new Promise(() => {});
			}
			const header = state.agents.get(sessionId)?.session.header ?? { id: sessionId, createdAt: 0, isSeeded: false };
			const title = state.titles.get(sessionId);
			return { session: header, ...(title === undefined ? {} : { title: { title } }) };
		},
		async readTitleSnapshots(ids) {
			return ids.map((sessionId) => {
				const header = state.agents.get(sessionId)?.session.header ?? { id: sessionId, createdAt: 0, isSeeded: false };
				const title = state.titles.get(sessionId);
				return { sessionId, status: 'fulfilled', value: { session: header, ...(title === undefined ? {} : { title: { title } }) } };
			});
		},
		async listSessions() {
			return [...state.sessions.values()].map((header) => ({ header, live: state.agents.has(header.id), persisted: true }));
		}
	};

	const workspaceRegistry = {
		list: () => state.workspaces,
		get: (id) => state.workspaces.find((workspace) => workspace.id === id),
		async create(dir) {
			const existing = state.workspaces.find((workspace) => workspace.path === dir);
			if (existing !== undefined) return existing;
			const workspace = {
				id: `ws-${state.workspaces.length + 1}`,
				path: dir,
				title: path.basename(dir),
				sessionIds: [],
				async attachSession(sessionId) {
					if (!workspace.sessionIds.includes(sessionId)) workspace.sessionIds.push(sessionId);
				},
				async detachSession(sessionId) {
					state.detached.push(sessionId);
					workspace.sessionIds = workspace.sessionIds.filter((id) => id !== sessionId);
				}
			};
			state.workspaces.push(workspace);
			return workspace;
		},
		get archivedSessionIds() {
			return state.archived;
		}
	};

	// The real roster resolves by id and throws for an unknown one; a fake that
	// answered every id with "default" would hide a wrong preset choice.
	const agentPresets = {
		async resolve(id) {
			const wanted = id ?? 'default';
			if (state.presets.has(wanted)) return { id: wanted };
			throw Object.assign(new Error(`agent-presets: preset "${wanted}" not found`), { code: 'agent-preset/not-found' });
		},
		async mount(_agentCtx, id) {
			state.mounted.push(id);
		}
	};

	const tools = {
		register(definition) {
			assertSchema(definition.parameters, `${definition.name}.parameters`);
			assertSchema(definition.output.schema, `${definition.name}.output.schema`);
			if (typeof definition.output.render !== 'function') throw new Error(`${definition.name}: output.render is required`);
			if (state.tools.has(definition.name)) throw new Error(`duplicate tool "${definition.name}"`);
			state.tools.set(definition.name, definition);
			return () => state.tools.delete(definition.name);
		},
		get: (name) => state.tools.get(name)
	};

	const webServer = {
		register(route) {
			state.routes.push(route);
			return () => {};
		}
	};

	const logger = {
		info: (message) => state.logs.push({ level: 'info', message }),
		warn: (message) => state.logs.push({ level: 'warn', message }),
		error: (message) => state.logs.push({ level: 'error', message })
	};

	const effects = [];
	/** The deployment's default model, as the real service reports it. */
	const agentDefaultModel = {
		currentSelection: () => state.defaultModel,
		saveSelection: (selection) => {
			state.defaultModel = selection;
		}
	};

	const ctx = {
		agents,
		agentDefaultModel,
		sessionController,
		sessionTitle,
		sessionQuery,
		workspaceRegistry,
		agentPresets,
		tools,
		webServer,
		logger,
		effect(fn, label) {
			const disposer = fn();
			effects.push({ label, disposer });
			return () => {};
		},
		inject(names, fn) {
			const scoped = { ...ctx, tools };
			void names;
			fn(scoped);
			return () => {};
		}
	};

	/** Make a live chat with the given header. */
	const makeSession = (sessionId, header = {}, agentOptions) => {
		const agent = makeAgent({ sessionId, header, cwd: header.cwd ?? root, options: agentOptions });
		state.sessions.set(sessionId, agent.session.header);
		return agent;
	};

	/** Append events to a chat's fake log. */
	const emit = (sessionId, ...events) => {
		const list = state.events.get(sessionId) ?? [];
		list.push(...events);
		state.events.set(sessionId, list);
	};

	/** Find one registered route by path. */
	const route = (routePath, kind) =>
		state.routes.find((entry) => entry.path === routePath && (kind === undefined || entry.kind === kind));

	/**
	 * Resolve a request path the way the real web server does: exact table
	 * first, then the longest matching prefix.
	 */
	const match = (pathname) => {
		const exact = state.routes.find((entry) => entry.kind === 'exact' && entry.path === pathname);
		if (exact !== undefined) return exact;
		let best;
		for (const entry of state.routes) {
			if (entry.kind !== 'prefix') continue;
			if (pathname !== entry.path && !pathname.startsWith(`${entry.path}/`)) continue;
			if (best === undefined || entry.path.length > best.path.length) best = entry;
		}
		return best;
	};

	return {
		root,
		ctx,
		state,
		makeSession,
		emit,
		route,
		match,
		finish: (sessionId) => state.agents.get(sessionId)?.finish(),
		async close() {
			for (const entry of effects) {
				try {
					if (typeof entry.disposer === 'function') entry.disposer();
				} catch {
					// A test disposer that throws must not hide the assertion.
				}
			}
			await rm(root, { recursive: true, force: true });
		}
	};
}

/** A fake request with a JSON body. */
export function makeRequest(method, url, body) {
	const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body), 'utf8')];
	return {
		method,
		url,
		async *[Symbol.asyncIterator]() {
			for (const chunk of chunks) yield chunk;
		}
	};
}

/** A fake response capturing status and payload. */
export function makeResponse() {
	const captured = { status: 0, headers: {}, body: '', payload: null };
	return {
		captured,
		writeHead(status, headers) {
			captured.status = status;
			captured.headers = headers ?? {};
		},
		end(body) {
			captured.body = body ?? '';
			try {
				captured.payload = captured.body === '' ? null : JSON.parse(captured.body);
			} catch {
				captured.payload = null;
			}
		}
	};
}
