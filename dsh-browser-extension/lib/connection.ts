/**
 * The long-lived websocket to the DSH plugin.
 *
 * The service worker owns exactly one socket. It reconnects with a backoff, and
 * because MV3 puts the worker to sleep it also keeps a 20 second alarm as a
 * safety net: if the socket died while the worker was asleep, the alarm is what
 * brings it back.
 */
import { browser } from 'wxt/browser';
import { bookmarkMethods } from './bookmarks';
import { cdpSend, devtoolsRead } from './cdp';
import { historyMethods } from './history';
import { pageMethods } from './page';
import { MethodError, PROTOCOL_VERSION } from './protocol';
import { shotMethods } from './screenshot';
import { tabMethods } from './tabs';
import { errorText } from './util';

export type ConnectionState = 'idle' | 'connecting' | 'connected' | 'error';

export interface Settings {
	/** Base websocket url, e.g. ws://127.0.0.1:3080/api/browser-bridge/socket */
	url: string;
	/** Pairing key copied from DSH → Browser bridge. */
	key: string;
	/** Reconnect automatically when the browser starts. */
	autoConnect: boolean;
}

export interface Status {
	state: ConnectionState;
	lastError?: string;
	connectedAt?: number;
	server?: string;
	attempts: number;
	settings: Settings;
}

const SETTINGS_KEY = 'dshBridgeSettings';
const ALARM = 'dsh-bridge-keepalive';
const HELLO_TIMEOUT_MS = 10_000;
const MAX_BACKOFF_MS = 15_000;

const DEFAULT_SETTINGS: Settings = { url: '', key: '', autoConnect: true };

type Handler = (params: Record<string, unknown>) => Promise<unknown> | unknown;

const methods: Record<string, Handler> = {
	...tabMethods,
	...historyMethods,
	...bookmarkMethods,
	...pageMethods,
	...shotMethods,
	'cdp.send': cdpSend,
	'devtools.read': devtoolsRead,
	'bridge.ping': () => ({ pong: Date.now(), protocol: PROTOCOL_VERSION }),
	'bridge.methods': () => ({ methods: Object.keys(methods).sort() })
};

export function methodNames(): string[] {
	return Object.keys(methods).sort();
}

class BridgeConnection {
	#socket: WebSocket | null = null;
	#settings: Settings = { ...DEFAULT_SETTINGS };
	#state: ConnectionState = 'idle';
	#lastError: string | undefined;
	#connectedAt: number | undefined;
	#server: string | undefined;
	#attempts = 0;
	#retryTimer: ReturnType<typeof setTimeout> | null = null;
	#helloSeen = false;
	#stopping = false;

	async load(): Promise<Settings> {
		const stored = await browser.storage.local.get(SETTINGS_KEY).catch(() => ({}) as Record<string, unknown>);
		const raw = (stored as Record<string, unknown>)[SETTINGS_KEY] as Partial<Settings> | undefined;
		this.#settings = { ...DEFAULT_SETTINGS, ...(raw ?? {}) };
		return this.#settings;
	}

	async save(patch: Partial<Settings>): Promise<Settings> {
		this.#settings = { ...this.#settings, ...patch };
		await browser.storage.local.set({ [SETTINGS_KEY]: this.#settings });
		return this.#settings;
	}

	status(): Status {
		return {
			state: this.#state,
			...(this.#lastError === undefined ? {} : { lastError: this.#lastError }),
			...(this.#connectedAt === undefined ? {} : { connectedAt: this.#connectedAt }),
			...(this.#server === undefined ? {} : { server: this.#server }),
			attempts: this.#attempts,
			settings: { ...this.#settings, key: this.#settings.key === '' ? '' : maskKey(this.#settings.key) }
		};
	}

	/** Connect if there is something to connect to and we are not already. */
	async ensure(): Promise<void> {
		if (this.#socket !== null && (this.#socket.readyState === WebSocket.OPEN || this.#socket.readyState === WebSocket.CONNECTING)) {
			return;
		}
		await this.load();
		if (!this.#settings.autoConnect || this.#settings.url === '') {
			this.#state = 'idle';
			return;
		}
		await this.connect();
	}

	async connect(): Promise<void> {
		this.#clearRetry();
		if (this.#socket !== null) {
			this.#stopping = true;
			try {
				this.#socket.close(1000, 'reconnecting');
			} catch {
				// Already closed.
			}
			this.#socket = null;
			this.#stopping = false;
		}
		if (this.#settings.url === '') {
			this.#state = 'idle';
			this.#lastError = 'no server address yet: paste the pairing URL from DSH → Browser bridge';
			return;
		}
		const url = buildUrl(this.#settings.url, this.#settings.key);
		this.#state = 'connecting';
		this.#helloSeen = false;
		this.#lastError = undefined;

		let socket: WebSocket;
		try {
			socket = new WebSocket(url);
		} catch (error) {
			this.#fail(`the server address is not a valid websocket url: ${errorText(error)}`);
			return;
		}
		this.#socket = socket;

		const helloTimeout = setTimeout(() => {
			if (!this.#helloSeen && socket.readyState === WebSocket.OPEN) {
				this.#fail('the server accepted the socket but never said hello; check that the DSH plugin is the one on that port');
				socket.close(4000, 'hello timeout');
			}
		}, HELLO_TIMEOUT_MS);

		socket.addEventListener('open', () => {
			this.#send({
				type: 'hello',
				browser: browserInfo(),
				capabilities: methodNames(),
				extensionVersion: browser.runtime.getManifest().version
			});
		});

		socket.addEventListener('message', (event) => {
			this.#onMessage(event.data);
		});

		socket.addEventListener('close', (event) => {
			clearTimeout(helloTimeout);
			const wasConnected = this.#state === 'connected';
			this.#socket = null;
			this.#connectedAt = undefined;
			this.#server = undefined;
			if (this.#stopping) return;
			if (event.code === 4003) {
				this.#state = 'error';
				this.#lastError = 'the pairing key was rotated in DSH: copy the new key and paste it here';
				return;
			}
			if (event.code === 4001) {
				this.#state = 'error';
				this.#lastError = 'the server did not receive a hello in time; reload the extension';
				this.#scheduleRetry();
				return;
			}
			if (event.code === 4002) {
				this.#state = 'error';
				this.#lastError = 'another copy of this extension connected with the same key; this one stopped';
				return;
			}
			this.#state = wasConnected ? 'error' : this.#state;
			if (this.#lastError === undefined) {
				this.#lastError = event.reason === '' ? `the connection closed (code ${event.code})` : `the connection closed: ${event.reason}`;
			}
			this.#scheduleRetry();
		});

		socket.addEventListener('error', () => {
			// The close event that follows carries the details; this only makes the
			// failure visible while the socket is still half-open.
			if (this.#state === 'connecting') this.#lastError = `could not reach ${this.#settings.url}`;
		});
	}

	async disconnect(): Promise<void> {
		this.#clearRetry();
		this.#stopping = true;
		this.#socket?.close(1000, 'disconnected from the extension options');
		this.#socket = null;
		this.#stopping = false;
		this.#state = 'idle';
		this.#connectedAt = undefined;
		this.#server = undefined;
	}

	#clearRetry(): void {
		if (this.#retryTimer !== null) {
			clearTimeout(this.#retryTimer);
			this.#retryTimer = null;
		}
	}

	#scheduleRetry(): void {
		if (!this.#settings.autoConnect || this.#settings.url === '') return;
		this.#clearRetry();
		this.#attempts += 1;
		const delay = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** Math.min(4, this.#attempts - 1));
		this.#retryTimer = setTimeout(() => {
			void this.connect();
		}, delay);
	}

	#fail(message: string): void {
		this.#state = 'error';
		this.#lastError = message;
		this.#scheduleRetry();
	}

	#send(payload: unknown): void {
		const socket = this.#socket;
		if (socket === null || socket.readyState !== WebSocket.OPEN) return;
		try {
			socket.send(JSON.stringify(payload));
		} catch (error) {
			this.#lastError = `could not send to the server: ${errorText(error)}`;
		}
	}

	async #onMessage(raw: unknown): Promise<void> {
		let message: Record<string, unknown>;
		try {
			message = JSON.parse(String(raw)) as Record<string, unknown>;
		} catch {
			return;
		}
		const type = message.type;
		if (type === 'welcome') {
			this.#helloSeen = true;
			this.#state = 'connected';
			this.#connectedAt = Date.now();
			this.#attempts = 0;
			this.#lastError = undefined;
			this.#server = typeof message.sessionId === 'string' ? message.sessionId : undefined;
			void this.#announce();
			return;
		}
		if (type === 'request') {
			const id = message.id;
			const method = message.method;
			if (typeof id !== 'string' || typeof method !== 'string') return;
			const params = (message.params ?? {}) as Record<string, unknown>;
			const handler = methods[method];
			if (handler === undefined) {
				this.#send({ type: 'result', id, ok: false, error: { message: `the extension does not know the method "${method}"`, code: 'unknown-method' } });
				return;
			}
			try {
				const result = await handler(params);
				this.#send({ type: 'result', id, ok: true, result: result ?? {} });
			} catch (error) {
				const code = error instanceof MethodError ? error.code : 'failed';
				this.#send({ type: 'result', id, ok: false, error: { message: errorText(error), code } });
			}
			return;
		}
	}

	/** Tell the server which tabs are open, so it can show them in the panel. */
	async #announce(): Promise<void> {
		try {
			const tabs = await browser.tabs.query({});
			this.#send({
				type: 'event',
				event: 'tabs.changed',
				data: { count: tabs.length, active: tabs.filter((tab) => tab.active === true).length }
			});
		} catch {
			// Announcements are cosmetic.
		}
	}

	emit(event: string, data: unknown): void {
		this.#send({ type: 'event', event, data });
	}
}

export function maskKey(key: string): string {
	if (key.length <= 8) return key === '' ? '' : '••••';
	return `${key.slice(0, 4)}…${key.slice(-4)}`;
}

/** Accept a full pairing URL, a bare url, or a url with a key already in it. */
export function buildUrl(url: string, key: string): string {
	let parsed: URL;
	try {
		parsed = new URL(url.includes('://') ? url : `ws://${url}`);
	} catch {
		return url;
	}
	if (parsed.protocol === 'http:') parsed.protocol = 'ws:';
	if (parsed.protocol === 'https:') parsed.protocol = 'wss:';
	if (key !== '') parsed.searchParams.set('key', key);
	return parsed.toString();
}

/** Split a pasted pairing URL into the parts the settings keep separately. */
export function parsePairing(input: string): { url: string; key: string } | undefined {
	const trimmed = input.trim();
	if (trimmed === '') return undefined;
	let parsed: URL;
	try {
		parsed = new URL(trimmed.includes('://') ? trimmed : `ws://${trimmed}`);
	} catch {
		return undefined;
	}
	const key = parsed.searchParams.get('key') ?? '';
	parsed.searchParams.delete('key');
	return { url: parsed.toString().replace(/\?$/u, ''), key };
}

function browserInfo(): { name: string; version: string; userAgent: string; platform: string } {
	const manifest = browser.runtime.getManifest();
	return {
		name: manifest.name ?? 'browser',
		version: manifest.version ?? '0',
		userAgent: navigator.userAgent,
		platform: navigator.platform ?? 'unknown'
	};
}

export const bridge = new BridgeConnection();

/** Wire the socket up: startup, install, alarm and tab events. */
export function startBridge(): void {
	void browser.alarms.create(ALARM, { periodInMinutes: 0.33 });
	browser.alarms.onAlarm.addListener((alarm) => {
		if (alarm.name === ALARM) void bridge.ensure();
	});
	browser.runtime.onStartup.addListener(() => {
		void bridge.ensure();
	});
	browser.runtime.onInstalled.addListener(() => {
		void bridge.ensure();
	});
	browser.tabs.onCreated.addListener((tab) => {
		bridge.emit('tab.created', { id: tab.id, url: tab.url, title: tab.title });
	});
	browser.tabs.onRemoved.addListener((tabId, info) => {
		bridge.emit('tab.removed', { id: tabId, windowId: info.windowId, isWindowClosing: info.isWindowClosing === true });
	});
	browser.tabs.onUpdated.addListener((tabId, change, tab) => {
		if (change.status === 'complete' || change.url !== undefined) {
			bridge.emit('tab.updated', { id: tabId, url: tab.url, title: tab.title, status: tab.status });
		}
	});
	browser.tabs.onActivated.addListener((info) => {
		bridge.emit('tab.activated', { id: info.tabId, windowId: info.windowId });
	});
	void bridge.ensure();
}
