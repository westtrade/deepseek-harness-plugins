/**
 * The bridge between the JSON protocol and `chrome.scripting`.
 *
 * Everything that has to happen inside a page goes through `runInPage`, which
 * deals with the two things that always go wrong there: the page navigating
 * away mid-call (the injected context dies and the promise rejects) and pages
 * the browser refuses to script at all.
 */
import { browser } from 'wxt/browser';
import {
	dshActPage,
	dshElementRect,
	dshEvalPage,
	dshQueryPage,
	dshReadPage,
	dshSnapshotPage,
	dshWaitPage
} from './injected';
import { MethodError } from './protocol';
import { clamp, optionalString, resolveScriptableTab, toInt, withTimeout } from './util';

/** Page scripts run in the isolated world unless the caller asks otherwise. */
export type World = 'ISOLATED' | 'MAIN';

/** What a page call returns: the value, or a note that the page went away. */
export interface PageCallResult<T> {
	value: T;
	/** Set when the page navigated out from under us; `value` is then a stub. */
	navigated?: boolean;
	/** A human sentence explaining a degraded result. */
	note?: string;
}

/**
 * How long a page script may take before it is written off.
 *
 * `executeScript` sometimes never settles: when a click starts a navigation the
 * frame goes away and the promise can hang instead of rejecting, which would
 * otherwise sit on the caller until the whole request times out. Calls that wait
 * inside the page raise this budget to cover their own deadline.
 */
const PAGE_BUDGET_MS = 25_000;

const NAVIGATION_PATTERNS = [
	/frame was removed/i,
	/frame with id .* was removed/i,
	/message port closed/i,
	/the page has been navigated/i,
	/context invalidated/i,
	/cannot access contents of the page/i,
	/execution context was destroyed/i,
	/the frame was detached/i,
	/no tab with id/i
];

function looksLikeNavigation(error: unknown): boolean {
	const text = error instanceof Error ? error.message : String(error);
	return NAVIGATION_PATTERNS.some((pattern) => pattern.test(text));
}

/**
 * `executeScript` is typed for a fixed argument tuple; every call here passes
 * whatever the method was given, so it gets one honest shape.
 */
type ExecuteScript = (injection: {
	target: { tabId: number };
	func: (...args: unknown[]) => unknown;
	args: unknown[];
	world: World;
}) => Promise<Array<{ result?: unknown }>>;

/** Run one of the self-contained page functions and unwrap its result. */
export async function runInPage<T>(
	tabId: number,
	func: (...args: never[]) => Promise<Record<string, unknown>>,
	args: unknown[],
	world: World = 'ISOLATED',
	budgetMs: number = PAGE_BUDGET_MS,
	allowFailure = false
): Promise<PageCallResult<T>> {
	const tab = await resolveScriptableTab(tabId);
	const executeScript = browser.scripting.executeScript as unknown as ExecuteScript;
	let results: Array<{ result?: unknown }>;
	try {
		results = await withTimeout(
			executeScript({
				target: { tabId: tab.id ?? tabId },
				func: func as unknown as (...parts: unknown[]) => unknown,
				args,
				world
			}),
			budgetMs,
			`the page did not answer within ${String(budgetMs)} ms`
		);
	} catch (error) {
		const timedOut = (error as { code?: unknown } | undefined)?.code === 'timeout';
		if (timedOut || looksLikeNavigation(error)) {
			const current = await browser.tabs.get(tabId).catch(() => null);
			return {
				value: {
					ok: true,
					navigated: true,
					url: current?.url ?? '',
					title: current?.title ?? ''
				} as unknown as T,
				navigated: true,
				note: timedOut
					? `the page did not answer within ${String(budgetMs)} ms, which usually means it navigated or is stuck; the tab now shows ${current?.url ?? 'another page'} — read it again if that was expected`
					: 'the page navigated while the call was running, so the result was lost; the tab now shows the new page'
			};
		}
		throw new MethodError(
			`the browser could not run the script in this tab: ${error instanceof Error ? error.message : String(error)}`,
			'page-blocked'
		);
	}

	const first = results[0];
	if (first === undefined) {
		throw new MethodError('the browser returned no result for this tab; it may have closed', 'no-result');
	}
	const value = first.result as Record<string, unknown> | undefined;
	if (value === undefined || value === null) {
		throw new MethodError(
			'the page returned nothing: it is probably still loading, or an extension blocked the script. Try browser_wait first.',
			'empty-result'
		);
	}
	if (!allowFailure && typeof value.error === 'string' && value.error !== '') {
		throw new MethodError(value.error, 'page-error');
	}
	if (value.ok === false && !allowFailure) {
		throw new MethodError(String(value.error ?? 'the page action failed'), 'page-error');
	}
	return { value: value as unknown as T };
}

/* ------------------------------------------------------------------ read */

export async function pageRead(params: Record<string, unknown>): Promise<unknown> {
	const tab = await resolveScriptableTab(toInt(params.tabId, Number.NaN));
	const format = optionalString(params, 'format') ?? 'markdown';
	if (format !== 'markdown' && format !== 'text' && format !== 'html') {
		throw new MethodError(`format must be markdown, text or html, not "${format}"`, 'bad-param');
	}
	const selector = optionalString(params, 'selector');
	const maxChars = clamp(toInt(params.maxChars, 20_000), 1000, 200_000);
	const includeLinks = params.includeLinks !== false;

	const call = await runInPage<Record<string, unknown>>(tab.id ?? 0, dshReadPage as never, [{
		format,
		...(selector === undefined ? {} : { selector }),
		maxChars,
		includeLinks
	}]);
	const value = call.value;
	return {
		tabId: tab.id,
		format,
		title: value.title,
		url: value.url,
		chars: value.chars,
		truncated: value.truncated,
		text: value.text,
		...(Array.isArray(value.links) ? { links: value.links } : {}),
		...(call.note === undefined ? {} : { note: call.note })
	};
}

/* -------------------------------------------------------------- snapshot */

export async function pageSnapshot(params: Record<string, unknown>): Promise<unknown> {
	const tab = await resolveScriptableTab(toInt(params.tabId, Number.NaN));
	const call = await runInPage<Record<string, unknown>>(tab.id ?? 0, dshSnapshotPage as never, [{
		maxElements: clamp(toInt(params.maxElements, 120), 1, 400),
		...(optionalString(params, 'filter') === undefined ? {} : { filter: optionalString(params, 'filter') }),
		includeText: params.includeText !== false
	}]);
	return { tabId: tab.id, ...call.value, ...(call.note === undefined ? {} : { note: call.note }) };
}

/* ----------------------------------------------------------------- query */

export async function pageQuery(params: Record<string, unknown>): Promise<unknown> {
	const tab = await resolveScriptableTab(toInt(params.tabId, Number.NaN));
	const selector = optionalString(params, 'selector');
	if (selector === undefined) throw new MethodError('selector is required', 'bad-param');
	const attrs = Array.isArray(params.attrs) ? (params.attrs as unknown[]).map(String) : undefined;
	const call = await runInPage<Record<string, unknown>>(tab.id ?? 0, dshQueryPage as never, [{
		selector,
		all: params.all !== false,
		limit: clamp(toInt(params.limit, 50), 1, 500),
		...(attrs === undefined ? {} : { attrs }),
		text: params.text !== false,
		html: params.html === true
	}]);
	return { tabId: tab.id, ...call.value, ...(call.note === undefined ? {} : { note: call.note }) };
}

/* ------------------------------------------------------------------- act */

export async function pageAct(params: Record<string, unknown>): Promise<unknown> {
	const tab = await resolveScriptableTab(toInt(params.tabId, Number.NaN));
	const action = optionalString(params, 'action');
	if (action === undefined) throw new MethodError('action is required', 'bad-param');
	const fields = params.fields !== undefined && params.fields !== null && typeof params.fields === 'object'
		? (params.fields as Record<string, string | null>)
		: undefined;

	const waitMs = clamp(toInt(params.waitMs, 350), 0, 30_000);
	const call = await runInPage<Record<string, unknown>>(tab.id ?? 0, dshActPage as never, [{
		action,
		...(optionalString(params, 'ref') === undefined ? {} : { ref: optionalString(params, 'ref') }),
		...(optionalString(params, 'selector') === undefined ? {} : { selector: optionalString(params, 'selector') }),
		...(optionalString(params, 'text') === undefined ? {} : { text: optionalString(params, 'text') }),
		...(optionalString(params, 'value') === undefined ? {} : { value: optionalString(params, 'value') }),
		...(optionalString(params, 'key') === undefined ? {} : { key: optionalString(params, 'key') }),
		...(fields === undefined ? {} : { fields }),
		...(optionalString(params, 'form') === undefined ? {} : { form: optionalString(params, 'form') }),
		submit: params.submit === true,
		waitMs,
		...(optionalString(params, 'waitFor') === undefined ? {} : { waitFor: optionalString(params, 'waitFor') })
	}], 'ISOLATED', waitMs + 20_000, true);
	return { tabId: tab.id, ...call.value, ...(call.note === undefined ? {} : { note: call.note }) };
}

/* ------------------------------------------------------------------ wait */

export async function pageWait(params: Record<string, unknown>): Promise<unknown> {
	const tab = await resolveScriptableTab(toInt(params.tabId, Number.NaN));
	const selector = optionalString(params, 'selector');
	const text = optionalString(params, 'text');
	const urlContains = optionalString(params, 'urlContains');
	if (selector === undefined && text === undefined && urlContains === undefined) {
		throw new MethodError('give at least one of selector, text or urlContains', 'bad-param');
	}
	const timeoutMs = clamp(toInt(params.timeoutMs, 10_000), 500, 60_000);
	const call = await runInPage<Record<string, unknown>>(tab.id ?? 0, dshWaitPage as never, [{
		...(selector === undefined ? {} : { selector }),
		...(text === undefined ? {} : { text }),
		...(urlContains === undefined ? {} : { urlContains }),
		gone: params.gone === true,
		timeoutMs
	}], 'ISOLATED', timeoutMs + 8_000, true);
	return { tabId: tab.id, ...call.value };
}

/* ------------------------------------------------------------------ eval */

export async function pageEval(params: Record<string, unknown>): Promise<unknown> {
	const tab = await resolveScriptableTab(toInt(params.tabId, Number.NaN));
	const code = optionalString(params, 'code');
	if (code === undefined) throw new MethodError('code is required', 'bad-param');
	const world: World = params.world === 'isolated' ? 'ISOLATED' : 'MAIN';
	const timeoutMs = clamp(toInt(params.timeoutMs, 15_000), 500, 120_000);
	const call = await runInPage<Record<string, unknown>>(tab.id ?? 0, dshEvalPage as never, [{
		code,
		awaitPromise: params.awaitPromise !== false,
		timeoutMs
	}], world, timeoutMs + 8_000, true);
	return { tabId: tab.id, world: world === 'MAIN' ? 'main' : 'isolated', ...call.value, ...(call.note === undefined ? {} : { note: call.note }) };
}

/* ------------------------------------------------------------------ rect */

export async function pageRect(params: Record<string, unknown>): Promise<unknown> {
	const tab = await resolveScriptableTab(toInt(params.tabId, Number.NaN));
	const call = await runInPage<Record<string, unknown>>(tab.id ?? 0, dshElementRect as never, [{
		...(optionalString(params, 'ref') === undefined ? {} : { ref: optionalString(params, 'ref') }),
		...(optionalString(params, 'selector') === undefined ? {} : { selector: optionalString(params, 'selector') })
	}]);
	return { tabId: tab.id, ...call.value };
}

/** Wire methods for everything that runs inside a page. */
export const pageMethods = {
	'page.read': pageRead,
	'page.snapshot': pageSnapshot,
	'page.query': pageQuery,
	'page.act': pageAct,
	'page.wait': pageWait,
	'eval.run': pageEval,
	'page.rect': pageRect
};
