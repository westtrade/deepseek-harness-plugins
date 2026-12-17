/**
 * The WebSocket half of the browser bridge.
 *
 * A browser extension opens one socket to the harness and keeps it open; this
 * class owns that socket: it authenticates the key, adopts each connection as a
 * session, multiplexes requests over it (`{type:'request', id, method, params}`
 * out, `{type:'result', id, ok, result|error}` back), and keeps the last few
 * events the extension pushes so a later tool call can see what happened.
 *
 * Nothing here knows about browsers: it moves JSON between one harness and one
 * or more extensions, and it answers `browser_status` with facts it observed.
 */
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { WebSocketServer } from 'ws';

/** Bumped when a message shape changes; the extension reports its own. */
export const PROTOCOL_VERSION = 1;

/** Default ceiling for one request; a page operation should never hang a turn. */
export const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;

/** Hard ceiling, so a tool cannot hold a turn for an hour. */
export const MAX_REQUEST_TIMEOUT_MS = 300_000;

/** How long a socket may stay silent before it is treated as gone. */
const HEARTBEAT_MS = 25_000;

/** How long a new socket has to introduce itself. */
const HELLO_TIMEOUT_MS = 10_000;

/** Events kept per session for `browser_status`. */
const EVENTS_KEPT = 50;

/** The refusal a person sees when the key does not match. */
export const AUTH_FAILED_MESSAGE = 'browser bridge: the key does not match; copy the key from DSH → Browser bridge and paste it into the extension';

/** One JSON message, or a value that cannot be one. */
function encode(message) {
	try {
		return JSON.stringify(message);
	} catch {
		return undefined;
	}
}

/** Constant-time comparison that tolerates different lengths. */
function sameKey(a, b) {
	const left = Buffer.from(String(a ?? ''), 'utf8');
	const right = Buffer.from(String(b ?? ''), 'utf8');
	if (left.length !== right.length) {
		// Still compare something of equal length so the timing does not leak
		// the length; the result is discarded.
		timingSafeEqual(right, right);
		return false;
	}
	return timingSafeEqual(left, right);
}

/** Cap a string for a status line. */
function clip(value, max) {
	const text = typeof value === 'string' ? value : '';
	return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** The error a failed request rejects with, carrying the extension's own words. */
export class BridgeError extends Error {
	/**
	 * @param message - what went wrong, written for the model.
	 * @param code - the extension's error code, when it sent one.
	 */
	constructor(message, code) {
		super(message);
		this.name = 'BridgeError';
		if (code !== undefined) this.code = code;
	}
}

export class Bridge {
	/**
	 * @param options.key - the pairing key every socket must present.
	 * @param options.logger - the plugin logger.
	 * @param options.requestTimeoutMs - default request deadline.
	 * @param options.maxSessions - how many browsers may stay connected.
	 */
	constructor(options) {
		this.key = options.key;
		this.logger = options.logger;
		this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
		this.maxSessions = options.maxSessions ?? 4;
		/** @type {Map<string, object>} live sessions by id. */
		this.sessions = new Map();
		/** Insertion order, for "most recently used" selection. */
		this.sequence = 0;
		/** Monotonic request ids. */
		this.counter = 0;
		this.wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024, clientTracking: true });
		this.heartbeat = setInterval(() => this.#sweep(), HEARTBEAT_MS);
		// A timer must never keep the harness process alive on its own.
		this.heartbeat.unref?.();
	}

	/**
	 * Answer one HTTP upgrade. The web server hands over the raw socket, so the
	 * key is checked before the protocol handshake: a bad key gets a plain 401
	 * and no WebSocket at all.
	 *
	 * @param req - the node request.
	 * @param socket - the raw socket.
	 * @param head - bytes already read past the headers.
	 */
	handleUpgrade(req, socket, head) {
		let url;
		try {
			url = new URL(req.url ?? '/', 'http://localhost');
		} catch {
			socket.destroy();
			return;
		}
		const presented = url.searchParams.get('key') ?? '';
		if (!sameKey(presented, this.key)) {
			this.logger?.warn?.('browser-bridge: refused a connection with a wrong key');
			socket.write('HTTP/1.1 401 Unauthorized\r\nconnection: close\r\ncontent-type: text/plain; charset=utf-8\r\n\r\n' + AUTH_FAILED_MESSAGE + '\n');
			socket.destroy();
			return;
		}
		try {
			this.wss.handleUpgrade(req, socket, head, (ws) => this.#adopt(ws, req));
		} catch (error) {
			this.logger?.warn?.(`browser-bridge: upgrade failed: ${String(error?.message ?? error)}`);
			socket.destroy();
		}
	}

	/** Adopt one upgraded socket as a session. */
	#adopt(ws, req) {
		const session = {
			id: randomUUID(),
			socket: ws,
			connectedAt: Date.now(),
			lastSeenAt: Date.now(),
			lastRequestAt: 0,
			order: ++this.sequence,
			browser: {},
			capabilities: {},
			extensionVersion: undefined,
			hello: false,
			alive: true,
			pending: new Map(),
			events: [],
			remoteAddress: req?.socket?.remoteAddress
		};
		session.helloTimer = setTimeout(() => {
			if (!session.hello) {
				this.logger?.warn?.('browser-bridge: a socket connected but never introduced itself');
				ws.close(4001, 'hello timeout');
			}
		}, HELLO_TIMEOUT_MS);
		session.helloTimer.unref?.();

		ws.on('pong', () => {
			session.alive = true;
			session.lastSeenAt = Date.now();
		});
		ws.on('message', (data) => this.#receive(session, data));
		ws.on('close', () => this.#drop(session, 'the browser closed the connection'));
		ws.on('error', (error) => {
			this.logger?.warn?.(`browser-bridge: socket error: ${String(error?.message ?? error)}`);
			this.#drop(session, 'the connection failed');
		});

		// The newest browser wins when the oldest one is over the limit: a stale
		// session from a closed window must not lock the person out.
		if (this.sessions.size >= this.maxSessions) {
			const oldest = [...this.sessions.values()].sort((a, b) => a.order - b.order)[0];
			if (oldest !== undefined) {
				this.logger?.warn?.('browser-bridge: too many browsers connected; closing the oldest session');
				this.#drop(oldest, 'the harness closed this session to make room for a newer browser');
				oldest.socket.close(4002, 'replaced');
			}
		}
		this.sessions.set(session.id, session);
		this.logger?.info?.(`browser-bridge: a browser connected (${session.id.slice(0, 8)})`);
	}

	/** Handle one message from an extension. */
	#receive(session, data) {
		session.lastSeenAt = Date.now();
		let message;
		try {
			message = JSON.parse(typeof data === 'string' ? data : data.toString('utf8'));
		} catch {
			return;
		}
		if (message === null || typeof message !== 'object') return;
		if (message.type === 'hello') {
			session.hello = true;
			clearTimeout(session.helloTimer);
			session.browser = {
				name: clip(message.browser?.name ?? 'browser', 60),
				version: clip(message.browser?.version ?? '', 60),
				userAgent: clip(message.browser?.userAgent ?? '', 400),
				platform: clip(message.browser?.platform ?? '', 60)
			};
			session.capabilities = message.capabilities !== null && typeof message.capabilities === 'object' ? message.capabilities : {};
			session.extensionVersion = clip(message.extensionVersion ?? message.version ?? '', 40);
			const welcome = encode({
				type: 'welcome',
				protocol: PROTOCOL_VERSION,
				sessionId: session.id,
				serverTime: Date.now()
			});
			if (welcome !== undefined) session.socket.send(welcome);
			this.logger?.info?.(`browser-bridge: ${session.browser.name} ${session.browser.version} is ready (extension ${session.extensionVersion || 'unknown'})`);
			return;
		}
		if (message.type === 'result') {
			const id = String(message.id ?? '');
			const waiter = session.pending.get(id);
			if (waiter === undefined) return;
			session.pending.delete(id);
			clearTimeout(waiter.timer);
			if (message.ok === true) {
				waiter.resolve(message.result);
			} else {
				const text = typeof message.error?.message === 'string' && message.error.message !== ''
					? message.error.message
					: 'the browser reported a failure without a message';
				waiter.reject(new BridgeError(text, typeof message.error?.code === 'string' ? message.error.code : undefined));
			}
			return;
		}
		if (message.type === 'event') {
			const event = {
				at: Date.now(),
				name: clip(message.event ?? message.name ?? 'event', 60),
				data: message.data !== null && typeof message.data === 'object' ? message.data : undefined
			};
			session.events.push(event);
			if (session.events.length > EVENTS_KEPT) session.events.splice(0, session.events.length - EVENTS_KEPT);
			return;
		}
		// `ping` is answered by the WebSocket layer itself in the extension, so a
		// stray application-level ping is simply ignored.
	}

	/** Forget a session and fail everything waiting on it. */
	#drop(session, reason) {
		if (!this.sessions.has(session.id)) return;
		this.sessions.delete(session.id);
		clearTimeout(session.helloTimer);
		const error = new BridgeError(`the browser is not connected any more: ${reason}`);
		for (const waiter of session.pending.values()) {
			clearTimeout(waiter.timer);
			waiter.reject(error);
		}
		session.pending.clear();
		this.logger?.info?.(`browser-bridge: a browser disconnected (${session.id.slice(0, 8)})`);
	}

	/** Close sockets that stopped answering. */
	#sweep() {
		for (const session of this.sessions.values()) {
			if (!session.alive) {
				this.#drop(session, 'the browser stopped answering keepalives');
				try {
					session.socket.terminate();
				} catch {
					// Already gone.
				}
				continue;
			}
			session.alive = false;
			try {
				session.socket.ping();
			} catch {
				this.#drop(session, 'the connection could not be pinged');
			}
		}
	}

	/**
	 * Pick the session a call talks to.
	 *
	 * A call that names no session uses the most recently active one: with one
	 * browser connected that is the obvious choice, and with several it is the
	 * one the person just used.
	 *
	 * @param sessionId - an explicit session id, or undefined.
	 * @returns the session.
	 */
	pick(sessionId) {
		if (this.sessions.size === 0) {
			throw new BridgeError('no browser is connected: install the DSH Browser Bridge extension, open its options and paste the key from DSH → Browser bridge (or run `dsh-browser-bridge` pairing)');
		}
		if (typeof sessionId === 'string' && sessionId !== '') {
			const exact = this.sessions.get(sessionId);
			if (exact !== undefined) return exact;
			const byPrefix = [...this.sessions.values()].find((entry) => entry.id.startsWith(sessionId));
			if (byPrefix !== undefined) return byPrefix;
			throw new BridgeError(`no connected browser has session "${sessionId}"; call browser_status to list them`);
		}
		return [...this.sessions.values()].sort((a, b) => b.lastSeenAt - a.lastSeenAt)[0];
	}

	/**
	 * Send one request and wait for its result.
	 *
	 * @param session - the session to ask.
	 * @param method - the extension method, e.g. `tabs.list`.
	 * @param params - its arguments.
	 * @param options.timeoutMs - deadline, capped by {@link MAX_REQUEST_TIMEOUT_MS}.
	 * @param options.signal - the tool call's cancellation.
	 * @returns the extension's result value.
	 */
	request(session, method, params, options = {}) {
		if (session.socket.readyState !== session.socket.OPEN) {
			throw new BridgeError('the browser connection is closing; reconnect the extension and retry');
		}
		const timeoutMs = Math.min(
			Number.isInteger(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : this.requestTimeoutMs,
			MAX_REQUEST_TIMEOUT_MS
		);
		const id = `r${++this.counter}`;
		const body = encode({ type: 'request', id, method, params: params ?? {}, timeoutMs });
		if (body === undefined) throw new BridgeError('the request could not be serialized');
		session.lastRequestAt = Date.now();
		session.lastSeenAt = Date.now();
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				session.pending.delete(id);
				reject(new BridgeError(
					`the browser did not answer "${method}" within ${Math.round(timeoutMs / 1000)}s; the page may be loading, showing a dialog, or the extension may be busy — retry, or raise timeoutMs`
				));
			}, timeoutMs);
			timer.unref?.();
			const onAbort = () => {
				session.pending.delete(id);
				clearTimeout(timer);
				reject(new BridgeError('the call was cancelled'));
			};
			if (options.signal !== undefined) {
				if (options.signal.aborted) {
					onAbort();
					return;
				}
				options.signal.addEventListener('abort', onAbort, { once: true });
			}
			session.pending.set(id, {
				resolve: (value) => {
					options.signal?.removeEventListener?.('abort', onAbort);
					resolve(value);
				},
				reject: (error) => {
					options.signal?.removeEventListener?.('abort', onAbort);
					reject(error);
				},
				timer
			});
			try {
				session.socket.send(body);
			} catch (error) {
				session.pending.delete(id);
				clearTimeout(timer);
				reject(new BridgeError(`the request could not be sent: ${String(error?.message ?? error)}`));
			}
		});
	}

	/** The payload `browser_status` and the panel both show. */
	status() {
		const sessions = [...this.sessions.values()]
			.sort((a, b) => b.lastSeenAt - a.lastSeenAt)
			.map((session) => ({
				id: session.id,
				browser: session.browser.name,
				version: session.browser.version,
				platform: session.browser.platform,
				extensionVersion: session.extensionVersion,
				connectedAt: session.connectedAt,
				lastSeenAt: session.lastSeenAt,
				ready: session.hello,
				pending: session.pending.size,
				events: session.events.slice(-10)
			}));
		return { sessions, protocol: PROTOCOL_VERSION };
	}

	/** Close every socket and stop the heartbeat. */
	close() {
		clearInterval(this.heartbeat);
		for (const session of [...this.sessions.values()]) {
			this.#drop(session, 'the harness is shutting down');
			try {
				session.socket.close(1001, 'harness shutting down');
			} catch {
				// Already gone.
			}
		}
		try {
			this.wss.close();
		} catch {
			// Nothing to close.
		}
	}
}
