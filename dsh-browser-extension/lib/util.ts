/**
 * Small helpers shared by every method handler.
 *
 * Nothing here talks to a page; it is tab resolution, URL fixing and the
 * bookkeeping that keeps a handler short.
 */
import { browser } from 'wxt/browser';

import type { Browser } from 'wxt/browser';

/** Browser API shapes, named once so the handlers read cleanly. */
type Tab = Browser.tabs.Tab;
type TabChangeInfo = Browser.tabs.OnUpdatedInfo;
import { MethodError } from './protocol';

/** Resolve after `ms`. */
export function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Reject if `promise` has not settled within `ms`. */
export function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const timer = setTimeout(() => reject(new MethodError(message, 'timeout')), ms);
		promise.then(
			(value) => {
				clearTimeout(timer);
				resolve(value);
			},
			(error) => {
				clearTimeout(timer);
				reject(error);
			}
		);
	});
}

/** A positive integer, or the fallback. */
export function toInt(value: unknown, fallback: number): number {
	const number = typeof value === 'number' ? value : Number(value);
	return Number.isFinite(number) && number >= 0 ? Math.floor(number) : fallback;
}

/** Keep `value` inside `[min, max]`. */
export function clamp(value: number, min: number, max: number): number {
	return Math.min(Math.max(value, min), max);
}

/** One line of error text. */
export function errorText(error: unknown): string {
	if (error instanceof Error) return error.message;
	if (typeof error === 'string') return error;
	try {
		return JSON.stringify(error);
	} catch {
		return String(error);
	}
}

/** A required string parameter. */
export function requireString(params: Record<string, unknown>, name: string): string {
	const value = params[name];
	if (typeof value !== 'string' || value.trim() === '') {
		throw new MethodError(`${name} is required`, 'bad-params');
	}
	return value;
}

/** A required number parameter. */
export function requireNumber(params: Record<string, unknown>, name: string): number {
	const value = params[name];
	if (typeof value !== 'number' || !Number.isFinite(value)) {
		throw new MethodError(`${name} is required`, 'bad-params');
	}
	return value;
}

/** An optional string parameter. */
export function optionalString(params: Record<string, unknown>, name: string): string | undefined {
	const value = params[name];
	return typeof value === 'string' && value !== '' ? value : undefined;
}

/** Turn what a person typed into a URL the browser accepts. */
export function normalizeUrl(input: string): string {
	const text = input.trim();
	if (text === '') throw new MethodError('url is empty', 'bad-params');
	if (/^[a-z][a-z0-9+.-]*:/i.test(text)) return text;
	if (text.startsWith('//')) return `https:${text}`;
	if (/^localhost([:/]|$)/i.test(text) || /^\d+\.\d+\.\d+\.\d+([:/]|$)/.test(text)) return `http://${text}`;
	return `https://${text}`;
}

/** Pages the extension cannot script: browser UI and the web stores. */
const BLOCKED_PREFIXES = [
	'chrome://',
	'chrome-untrusted://',
	'edge://',
	'about:',
	'brave://',
	'arc://',
	'view-source:',
	'devtools://',
	'https://chrome.google.com/webstore',
	'https://chromewebstore.google.com',
	'https://addons.mozilla.org'
];

/** Whether a tab's page can be scripted at all. */
export function scriptable(tab: Tab | undefined): boolean {
	if (tab === undefined) return false;
	const url = tab.url ?? tab.pendingUrl ?? '';
	if (url === '') return false;
	const lowered = url.toLowerCase();
	if (BLOCKED_PREFIXES.some((prefix) => lowered.startsWith(prefix))) return false;
	if (lowered.startsWith('chrome-extension://')) return false;
	return true;
}

/** The tab a call talks to: the one it names, or the active one. */
export async function resolveTab(tabId: unknown): Promise<Tab> {
	if (typeof tabId === 'number' && Number.isFinite(tabId)) {
		try {
			return await browser.tabs.get(tabId);
		} catch {
			throw new MethodError(`no tab has id ${tabId}; call browser_tabs action "list" for current ids`, 'no-tab');
		}
	}
	const [active] = await browser.tabs.query({ active: true, lastFocusedWindow: true });
	if (active?.id !== undefined) return active;
	const [fallback] = await browser.tabs.query({ active: true });
	if (fallback?.id !== undefined) return fallback;
	throw new MethodError('no active tab: open a page in the browser first', 'no-tab');
}

/**
 * A tab that has just been opened reports no URL for a moment, which makes it
 * look like an empty tab. Wait for the URL to appear before judging it.
 */
export async function waitForUrl(tab: Tab, timeoutMs = 3_000): Promise<Tab> {
	const known = (candidate: Tab | undefined): boolean =>
		candidate !== undefined && (candidate.url ?? candidate.pendingUrl ?? '') !== '';
	if (tab.id === undefined || known(tab)) return tab;
	let current = tab;
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		await sleep(60);
		try {
			current = await browser.tabs.get(tab.id);
		} catch {
			// The tab went away; the caller's scriptable check reports that.
			return current;
		}
		if (known(current)) return current;
	}
	return current;
}

/** The same, but refusing pages that cannot be scripted. */
export async function resolveScriptableTab(tabId: unknown): Promise<Tab & { id: number }> {
	const tab = await waitForUrl(await resolveTab(tabId));
	if (tab.id === undefined) throw new MethodError('the tab has no id', 'no-tab');
	if (!scriptable(tab)) {
		const target = tab.url ?? tab.pendingUrl ?? '';
		const where = target === ''
			? `tab ${tab.id} has no page loaded yet, so there is nothing to script`
			: `the page "${target}" is one the browser keeps closed to extensions`;
		throw new MethodError(
			`${where}. Open a normal web page (browser_tabs {action: "open", url}) or pass the tabId of one: browsers block extensions on their own pages (chrome://, about:, devtools), on the extension stores, and on empty tabs.`,
			'not-scriptable'
		);
	}
	return tab as Tab & { id: number };
}

/** Wait until a tab reports `status: "complete"`, or the deadline passes. */
export function waitForLoad(tabId: number, timeoutMs: number): Promise<void> {
	return withTimeout(
		new Promise<void>((resolve) => {
			const listener = (changedId: number, info: TabChangeInfo) => {
				if (changedId === tabId && info.status === 'complete') {
					browser.tabs.onUpdated.removeListener(listener);
					resolve();
				}
			};
			browser.tabs.onUpdated.addListener(listener);
			// A page that finished before the listener existed never fires again.
			void browser.tabs.get(tabId).then((tab) => {
				if (tab.status === 'complete') {
					browser.tabs.onUpdated.removeListener(listener);
					resolve();
				}
			}, () => {
				browser.tabs.onUpdated.removeListener(listener);
				resolve();
			});
		}),
		timeoutMs,
		`the page did not finish loading within ${Math.round(timeoutMs / 1000)}s`
	);
}
