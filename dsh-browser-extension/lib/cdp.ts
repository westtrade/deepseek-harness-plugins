/**
 * Chrome DevTools Protocol access.
 *
 * `chrome.debugger` is what makes the "dev tools" half of the bridge possible:
 * arbitrary CDP commands, the page's console, its network traffic and
 * full-page screenshots. Firefox has no such API, so every entry point here
 * degrades with a sentence the agent can act on instead of an exception dump.
 */
import { browser } from 'wxt/browser';
import { MethodError } from './protocol';
import { clamp, optionalString, resolveTab, toInt } from './util';

/** One recorded console line or network exchange. */
export interface DevtoolsEntry {
	at: number;
	kind: string;
	text: string;
	level?: string;
	url?: string;
	method?: string;
	status?: number;
	type?: string;
	durationMs?: number;
}

/** A request that has been seen but whose response has not arrived yet. */
interface PendingRequest {
	at: number;
	method: string;
	url: string;
	type?: string;
}

interface DebuggerApi {
	attach(target: { tabId: number }, version: string): Promise<void>;
	detach(target: { tabId: number }): Promise<void>;
	sendCommand(target: { tabId: number }, method: string, params?: Record<string, unknown>): Promise<unknown>;
	onEvent: {
		addListener(listener: (source: { tabId?: number }, method: string, params?: Record<string, unknown>) => void): void;
		removeListener(listener: (source: { tabId?: number }, method: string, params?: Record<string, unknown>) => void): void;
	};
	onDetach: {
		addListener(listener: (source: { tabId?: number }, reason?: string) => void): void;
	};
}

const BUFFER_LIMIT = 400;

const attached = new Set<number>();
const domains = new Map<number, Set<string>>();
const buffers = new Map<number, DevtoolsEntry[]>();
const pending = new Map<string, PendingRequest>();

function debuggerApi(): DebuggerApi {
	const api = (browser as unknown as { debugger?: DebuggerApi }).debugger;
	if (api === undefined) {
		throw new MethodError(
			'devtools are a Chromium feature: this browser has no debugger API, so browser_cdp, browser_console and full-page screenshots are unavailable. Use browser_eval for running code.',
			'unsupported'
		);
	}
	return api;
}

function bufferFor(tabId: number): DevtoolsEntry[] {
	let buffer = buffers.get(tabId);
	if (buffer === undefined) {
		buffer = [];
		buffers.set(tabId, buffer);
	}
	return buffer;
}

function record(tabId: number, entry: DevtoolsEntry): void {
	const buffer = bufferFor(tabId);
	buffer.push(entry);
	if (buffer.length > BUFFER_LIMIT) buffer.splice(0, buffer.length - BUFFER_LIMIT);
}

function describeValue(value: unknown): string {
	if (value === null || value === undefined) return String(value);
	if (typeof value === 'string') return value;
	const remote = value as { value?: unknown; description?: string; unserializableValue?: string; type?: string };
	if (remote.value !== undefined) return typeof remote.value === 'string' ? remote.value : JSON.stringify(remote.value);
	if (remote.unserializableValue !== undefined) return remote.unserializableValue;
	if (remote.description !== undefined) return remote.description;
	return JSON.stringify(value).slice(0, 400);
}

let listening = false;

function listen(): void {
	if (listening) return;
	const api = (browser as unknown as { debugger?: DebuggerApi }).debugger;
	if (api === undefined) return;
	listening = true;
	api.onEvent.addListener((source, method, params) => {
		const tabId = source.tabId;
		if (tabId === undefined || params === undefined) return;
		if (method === 'Runtime.consoleAPICalled') {
			const args = Array.isArray(params.args) ? (params.args as unknown[]) : [];
			record(tabId, {
				at: Date.now(),
				kind: 'console',
				level: String(params.type ?? 'log'),
				text: args.map(describeValue).join(' ').slice(0, 4000)
			});
			return;
		}
		if (method === 'Runtime.exceptionThrown') {
			const details = params.exceptionDetails as { text?: string; exception?: { description?: string } } | undefined;
			record(tabId, {
				at: Date.now(),
				kind: 'exception',
				level: 'error',
				text: `${details?.text ?? 'exception'} ${details?.exception?.description ?? ''}`.trim().slice(0, 4000)
			});
			return;
		}
		if (method === 'Log.entryAdded') {
			const entry = params.entry as { level?: string; text?: string; url?: string } | undefined;
			record(tabId, {
				at: Date.now(),
				kind: 'log',
				level: entry?.level ?? 'info',
				text: String(entry?.text ?? '').slice(0, 4000),
				...(entry?.url === undefined ? {} : { url: entry.url })
			});
			return;
		}
		if (method === 'Network.requestWillBeSent') {
			const request = params.request as { url?: string; method?: string } | undefined;
			const requestId = String(params.requestId ?? '');
			if (requestId !== '') {
				pending.set(`${String(tabId)}:${requestId}`, {
					at: Date.now(),
					method: request?.method ?? 'GET',
					url: request?.url ?? '',
					...(typeof params.type === 'string' ? { type: params.type } : {})
				});
			}
			return;
		}
		if (method === 'Network.responseReceived') {
			const response = params.response as { url?: string; status?: number } | undefined;
			const key = `${String(tabId)}:${String(params.requestId ?? '')}`;
			const started = pending.get(key);
			pending.delete(key);
			const at = started?.at ?? Date.now();
			const url = response?.url ?? started?.url ?? '';
			record(tabId, {
				at,
				kind: 'response',
				text: `${String(response?.status ?? 0)} ${url}`.slice(0, 2000),
				method: started?.method ?? 'GET',
				status: response?.status ?? 0,
				...(typeof params.type === 'string' ? { type: params.type } : started?.type === undefined ? {} : { type: started.type }),
				durationMs: Math.max(0, Date.now() - at),
				...(url === '' ? {} : { url })
			});
			return;
		}
		if (method === 'Network.loadingFailed') {
			const key = `${String(tabId)}:${String(params.requestId ?? '')}`;
			const started = pending.get(key);
			pending.delete(key);
			const at = started?.at ?? Date.now();
			record(tabId, {
				at,
				kind: 'failed',
				level: 'error',
				text: String(params.errorText ?? 'request failed').slice(0, 2000),
				method: started?.method ?? 'GET',
				...(started?.url === undefined ? {} : { url: started.url }),
				...(started?.type === undefined ? {} : { type: started.type }),
				durationMs: Math.max(0, Date.now() - at)
			});
		}
	});
	api.onDetach.addListener((source) => {
		const tabId = source.tabId;
		if (tabId === undefined) return;
		attached.delete(tabId);
		domains.delete(tabId);
	});
}

/** Attach to a tab and switch on the domains the caller needs. */
export async function ensureAttached(tabId: number, wanted: string[] = []): Promise<void> {
	const api = debuggerApi();
	listen();
	if (!attached.has(tabId)) {
		try {
			await api.attach({ tabId }, '1.3');
			attached.add(tabId);
			domains.set(tabId, new Set());
		} catch (error) {
			const text = error instanceof Error ? error.message : String(error);
			if (!/already attached/i.test(text)) {
				throw new MethodError(
					`the browser would not open devtools on this tab: ${text}. This usually means the tab is a browser-internal page, or another debugger is attached.`,
					'attach-failed'
				);
			}
			attached.add(tabId);
			if (!domains.has(tabId)) domains.set(tabId, new Set());
		}
	}
	const enabled = domains.get(tabId) ?? new Set<string>();
	for (const domain of wanted) {
		if (enabled.has(domain)) continue;
		try {
			await api.sendCommand({ tabId }, `${domain}.enable`, domain === 'Page' ? { enableFileChooserOpenedEvent: true } : {});
			enabled.add(domain);
		} catch (error) {
			throw new MethodError(
				`could not enable ${domain}: ${error instanceof Error ? error.message : String(error)}`,
				'cdp-failed'
			);
		}
	}
	domains.set(tabId, enabled);
}

/** Detach from every tab we are attached to. */
export async function detachAll(): Promise<void> {
	const api = (browser as unknown as { debugger?: DebuggerApi }).debugger;
	if (api === undefined) return;
	for (const tabId of Array.from(attached)) {
		await api.detach({ tabId }).catch(() => undefined);
	}
	attached.clear();
	domains.clear();
}

/** Which tabs currently have devtools attached. */
export function attachedTabs(): number[] {
	return Array.from(attached);
}

/* --------------------------------------------------------------- cdp.send */

/**
 * The tab a CDP call applies to: the named one, or the tab the person is looking
 * at, which is what an agent that just opened a page expects.
 */
async function debugTarget(params: Record<string, unknown>): Promise<number> {
	const requested = toInt(params.tabId, Number.NaN);
	if (!Number.isNaN(requested)) return requested;
	const tab = await resolveTab(undefined);
	if (tab.id === undefined) throw new MethodError('the active tab has no id', 'no-tab');
	return tab.id;
}

export async function cdpSend(params: Record<string, unknown>): Promise<unknown> {
	const tabId = await debugTarget(params);
	const method = optionalString(params, 'method');
	if (method === undefined) throw new MethodError('method is required, for example "Runtime.evaluate"', 'bad-param');
	const commandParams = params.params !== undefined && params.params !== null && typeof params.params === 'object'
		? (params.params as Record<string, unknown>)
		: {};
	const domain = method.includes('.') ? method.slice(0, method.indexOf('.')) : 'Runtime';
	const autoEnable = params.autoEnable !== false && ['Runtime', 'Page', 'Network', 'Log', 'DOM'].includes(domain);
	await ensureAttached(tabId, autoEnable ? [domain] : []);
	const api = debuggerApi();
	try {
		const result = await api.sendCommand({ tabId }, method, commandParams);
		return { tabId, method, result, attached: true };
	} catch (error) {
		throw new MethodError(
			`${method} failed: ${error instanceof Error ? error.message : String(error)}`,
			'cdp-failed'
		);
	}
}

/* ---------------------------------------------------------- devtools.read */

export async function devtoolsRead(params: Record<string, unknown>): Promise<unknown> {
	const tabId = await debugTarget(params);
	const kind = optionalString(params, 'kind') ?? optionalString(params, 'what') ?? 'both';
	if (kind !== 'console' && kind !== 'network' && kind !== 'both' && kind !== 'all') {
		throw new MethodError(`kind must be console, network or both, not "${kind}"`, 'bad-param');
	}
	const limit = clamp(toInt(params.limit, 100), 1, 400);
	await ensureAttached(tabId, ['Runtime', 'Log', 'Network']);
	const buffer = bufferFor(tabId);
	const consoleKinds = new Set(['console', 'exception', 'log']);
	const networkKinds = new Set(['response', 'failed']);
	const consoleEntries = buffer
		.filter((entry) => consoleKinds.has(entry.kind))
		.slice(-limit)
		.map((entry) => ({
			at: entry.at,
			level: entry.level ?? 'log',
			text: entry.text,
			...(entry.url === undefined ? {} : { url: entry.url })
		}));
	const networkEntries = buffer
		.filter((entry) => networkKinds.has(entry.kind))
		.slice(-limit)
		.map((entry) => ({
			at: entry.at,
			method: entry.method ?? 'GET',
			url: entry.url ?? '',
			...(entry.type === undefined ? {} : { type: entry.type }),
			...(entry.status === undefined ? {} : { status: entry.status }),
			...(entry.durationMs === undefined ? {} : { durationMs: entry.durationMs }),
			...(entry.kind === 'failed' ? { failed: true } : {})
		}));
	if (params.clear === true) buffer.length = 0;
	const tab = await browser.tabs.get(tabId).catch(() => null);
	return {
		tabId,
		kind: kind === 'all' ? 'both' : kind,
		title: tab?.title ?? '',
		url: tab?.url ?? '',
		console: kind === 'network' ? [] : consoleEntries,
		network: kind === 'console' ? [] : networkEntries
	};
}

/* ------------------------------------------------------- full page layout */

export interface PageMetrics {
	width: number;
	height: number;
	viewportWidth: number;
	viewportHeight: number;
	scrollX: number;
	scrollY: number;
}

export async function pageMetrics(tabId: number): Promise<PageMetrics> {
	await ensureAttached(tabId, ['Page']);
	const api = debuggerApi();
	const raw = await api.sendCommand({ tabId }, 'Page.getLayoutMetrics', {}) as {
		cssContentSize?: { width: number; height: number };
		contentSize?: { width: number; height: number };
		cssLayoutViewport?: { clientWidth: number; clientHeight: number; pageX: number; pageY: number };
		layoutViewport?: { clientWidth: number; clientHeight: number; pageX: number; pageY: number };
	};
	const content = raw.cssContentSize ?? raw.contentSize ?? { width: 0, height: 0 };
	const viewport = raw.cssLayoutViewport ?? raw.layoutViewport ?? { clientWidth: 0, clientHeight: 0, pageX: 0, pageY: 0 };
	return {
		width: Math.max(1, Math.round(content.width)),
		height: Math.max(1, Math.round(content.height)),
		viewportWidth: Math.round(viewport.clientWidth),
		viewportHeight: Math.round(viewport.clientHeight),
		scrollX: Math.round(viewport.pageX),
		scrollY: Math.round(viewport.pageY)
	};
}

/** Ask the browser for a PNG of a clip rectangle, in CSS pixels. */
export async function captureScreenshot(
	tabId: number,
	clip: { x: number; y: number; width: number; height: number; scale: number }
): Promise<string> {
	await ensureAttached(tabId, ['Page']);
	const api = debuggerApi();
	const raw = await api.sendCommand({ tabId }, 'Page.captureScreenshot', {
		format: 'png',
		captureBeyondViewport: true,
		fromSurface: true,
		clip: { x: clip.x, y: clip.y, width: clip.width, height: clip.height, scale: clip.scale }
	}) as { data?: string };
	if (typeof raw.data !== 'string' || raw.data === '') {
		throw new MethodError('the browser returned an empty screenshot', 'shot-failed');
	}
	return `data:image/png;base64,${raw.data}`;
}
