/**
 * Tabs and windows: list, inspect, open, close, move, group, and the recently
 * closed list.
 *
 * Every handler returns plain JSON the host formats into text; ids stay the
 * browser's own ids so a model can reuse what it saw.
 */
import { browser } from 'wxt/browser';
import type { Browser } from 'wxt/browser';

type Tab = Browser.tabs.Tab;
type BrowserWindow = Browser.windows.Window;
import { MethodError } from './protocol';
import { clamp, normalizeUrl, requireNumber, requireString, resolveTab, sleep, toInt, waitForLoad, waitForUrl } from './util';

/** The fields of a tab worth sending. */
export function tabToJson(tab: Tab): Record<string, unknown> {
	return {
		id: tab.id,
		windowId: tab.windowId,
		index: tab.index,
		active: tab.active === true,
		pinned: tab.pinned === true,
		audible: tab.audible === true,
		muted: tab.mutedInfo?.muted === true,
		discarded: tab.discarded === true,
		status: tab.status,
		title: tab.title ?? '',
		url: tab.url ?? '',
		pendingUrl: tab.pendingUrl,
		openerTabId: tab.openerTabId,
		groupId: (tab as { groupId?: number }).groupId
	};
}

/** The fields of a window worth sending. */
function windowToJson(window: BrowserWindow, tabs: Tab[]): Record<string, unknown> {
	const own = tabs.filter((tab) => tab.windowId === window.id);
	const active = own.find((tab) => tab.active === true);
	return {
		id: window.id,
		type: window.type ?? 'normal',
		focused: window.focused === true,
		incognito: window.incognito === true,
		tabs: own.length,
		title: active?.title ?? ''
	};
}

/** Every window, with its tab count. */
async function allWindows(tabs: Tab[]): Promise<Record<string, unknown>[]> {
	const windows = await browser.windows.getAll();
	return windows.map((window) => windowToJson(window, tabs));
}

/** `tabs.list`. */
async function list(params: Record<string, unknown>): Promise<unknown> {
	const windowId = typeof params.windowId === 'number' ? params.windowId : undefined;
	const all = params.allWindows !== false;
	const limit = clamp(toInt(params.limit, 200), 1, 1000);
	const query = typeof params.query === 'string' ? params.query.toLowerCase() : '';

	let tabs: Tab[];
	if (windowId !== undefined) tabs = await browser.tabs.query({ windowId });
	else if (all) tabs = await browser.tabs.query({});
	else tabs = await browser.tabs.query({ currentWindow: true });

	if (params.activeOnly === true) tabs = tabs.filter((tab) => tab.active === true);
	if (query !== '') {
		tabs = tabs.filter((tab) => `${tab.title ?? ''} ${tab.url ?? ''}`.toLowerCase().includes(query));
	}
	tabs.sort((a, b) => (a.windowId - b.windowId) || (a.index - b.index));
	const shown = tabs.slice(0, limit);
	return {
		tabs: shown.map(tabToJson),
		windows: await allWindows(await browser.tabs.query({})),
		total: tabs.length,
		truncated: tabs.length > shown.length
	};
}

/** `tabs.get`. */
async function get(params: Record<string, unknown>): Promise<unknown> {
	const ids: number[] = [];
	if (Array.isArray(params.tabIds)) {
		for (const id of params.tabIds) if (typeof id === 'number') ids.push(id);
	} else if (typeof params.tabId === 'number') {
		ids.push(params.tabId);
	} else {
		ids.push((await resolveTab(undefined)).id ?? -1);
	}
	const tabs: Record<string, unknown>[] = [];
	for (const id of ids) {
		try {
			tabs.push(tabToJson(await browser.tabs.get(id)));
		} catch {
			// A missing id is reported by the caller as "no such tab".
		}
	}
	return { tabs };
}

/** `tabs.open`. */
async function open(params: Record<string, unknown>): Promise<unknown> {
	const raw: string[] = [];
	if (Array.isArray(params.urls)) {
		for (const url of params.urls) if (typeof url === 'string' && url.trim() !== '') raw.push(url);
	}
	if (typeof params.url === 'string' && params.url.trim() !== '') raw.push(params.url);
	if (raw.length === 0) raw.push('about:newtab');

	const active = params.active !== false;
	const pinned = params.pinned === true;
	const wait = params.wait === true;
	const windowId = typeof params.windowId === 'number' ? params.windowId : undefined;
	const index = typeof params.index === 'number' ? params.index : undefined;
	const created: Tab[] = [];

	if (params.newWindow === true) {
		const createdWindow = await browser.windows.create({ url: raw, focused: active });
		for (const tab of createdWindow?.tabs ?? []) created.push(await waitForUrl(tab));
	} else {
		for (const url of raw) {
			const tab = await browser.tabs.create({
				url: normalizeUrl(url),
				active,
				pinned,
				...(windowId === undefined ? {} : { windowId }),
				...(index === undefined ? {} : { index })
			});
			// A fresh tab has no URL for a moment; reporting one keeps the answer
			// useful and lets the caller read or script it right away.
			created.push(await waitForUrl(tab));
		}
	}
	if (wait) {
		for (const tab of created) {
			if (tab.id !== undefined) {
				await waitForLoad(tab.id, 60_000).catch(() => undefined);
			}
		}
	}
	const fresh: Tab[] = [];
	for (const tab of created) {
		if (tab.id === undefined) {
			fresh.push(tab);
			continue;
		}
		fresh.push(await browser.tabs.get(tab.id).catch(() => tab));
	}
	return { tabs: fresh.map(tabToJson) };
}

/** `tabs.close`. */
async function close(params: Record<string, unknown>): Promise<unknown> {
	const ids: number[] = [];
	if (Array.isArray(params.tabIds)) {
		for (const id of params.tabIds) if (typeof id === 'number') ids.push(id);
	} else if (typeof params.tabId === 'number') {
		ids.push(params.tabId);
	} else {
		ids.push((await resolveTab(undefined)).id ?? -1);
	}
	const closed: Record<string, unknown>[] = [];
	for (const id of ids) {
		if (id < 0) continue;
		let tab: Tab | undefined;
		try {
			tab = await browser.tabs.get(id);
		} catch {
			continue;
		}
		try {
			await browser.tabs.remove(id);
			closed.push({ id, title: tab.title ?? '', url: tab.url ?? '' });
		} catch {
			// Pinned or protected tabs refuse removal; the caller sees a shorter list.
		}
	}
	return { closed };
}

/** `tabs.activate`. */
async function activate(params: Record<string, unknown>): Promise<unknown> {
	if (typeof params.tabId === 'number') {
		const updated = await browser.tabs.update(params.tabId, { active: true });
		if (updated?.windowId !== undefined) await browser.windows.update(updated.windowId, { focused: true }).catch(() => undefined);
		return updated === undefined ? {} : { tab: tabToJson(updated) };
	}
	if (typeof params.windowId === 'number') {
		const focused = await browser.windows.update(params.windowId, { focused: true });
		const [active] = (focused?.tabs ?? []).filter((tab) => tab.active === true);
		return active === undefined ? {} : { tab: tabToJson(active) };
	}
	const tab = await resolveTab(undefined);
	if (tab.id !== undefined) await browser.tabs.update(tab.id, { active: true });
	return { tab: tabToJson(tab) };
}

/** `tabs.reload`. */
async function reload(params: Record<string, unknown>): Promise<unknown> {
	const tab = await resolveTab(params.tabId);
	if (tab.id === undefined) throw new MethodError('the tab has no id', 'no-tab');
	await browser.tabs.reload(tab.id, { bypassCache: params.bypassCache === true });
	await sleep(120);
	const after = await browser.tabs.get(tab.id).catch(() => tab);
	return { tab: tabToJson(after) };
}

/** `tabs.navigate`. */
async function navigate(params: Record<string, unknown>): Promise<unknown> {
	const url = normalizeUrl(requireString(params, 'url'));
	const tab = await resolveTab(params.tabId);
	if (tab.id === undefined) throw new MethodError('the tab has no id', 'no-tab');
	const updated = await browser.tabs.update(tab.id, { url });
	if (params.wait === true) await waitForLoad(tab.id, 60_000).catch(() => undefined);
	return { tab: tabToJson(updated ?? tab) };
}

/** `tabs.back` and `tabs.forward`. */
async function historyStep(params: Record<string, unknown>, direction: 'back' | 'forward'): Promise<unknown> {
	const tab = await resolveTab(params.tabId);
	if (tab.id === undefined) throw new MethodError('the tab has no id', 'no-tab');
	if (direction === 'back') await browser.tabs.goBack(tab.id);
	else await browser.tabs.goForward(tab.id);
	await sleep(250);
	return { tab: tabToJson(await browser.tabs.get(tab.id).catch(() => tab)) };
}

/** `tabs.duplicate`. */
async function duplicate(params: Record<string, unknown>): Promise<unknown> {
	const tab = await resolveTab(params.tabId);
	if (tab.id === undefined) throw new MethodError('the tab has no id', 'no-tab');
	const copy = await browser.tabs.duplicate(tab.id);
	return copy === undefined ? {} : { tab: tabToJson(copy) };
}

/** `tabs.update`. */
async function update(params: Record<string, unknown>): Promise<unknown> {
	const tab = await resolveTab(params.tabId);
	if (tab.id === undefined) throw new MethodError('the tab has no id', 'no-tab');
	const patch: Browser.tabs.UpdateProperties = {};
	if (typeof params.url === 'string' && params.url !== '') patch.url = normalizeUrl(params.url);
	if (typeof params.active === 'boolean') patch.active = params.active;
	if (typeof params.pinned === 'boolean') patch.pinned = params.pinned;
	if (typeof params.muted === 'boolean') patch.muted = params.muted;
	const updated = await browser.tabs.update(tab.id, patch);
	return { tab: tabToJson(updated ?? tab) };
}

/** `tabs.move`. */
async function move(params: Record<string, unknown>): Promise<unknown> {
	const ids: number[] = [];
	if (Array.isArray(params.tabIds)) {
		for (const id of params.tabIds) if (typeof id === 'number') ids.push(id);
	} else if (typeof params.tabId === 'number') {
		ids.push(params.tabId);
	} else {
		ids.push(requireNumber({ tabId: (await resolveTab(undefined)).id }, 'tabId'));
	}
	const index = toInt(params.index, 0);
	const options: Browser.tabs.MoveProperties = { index };
	if (typeof params.windowId === 'number') options.windowId = params.windowId;
	const moved = await browser.tabs.move(ids, options);
	return { tabs: (Array.isArray(moved) ? moved : [moved]).map(tabToJson) };
}

/** Chrome does not type the session timestamp, but it is always there. */
function sessionWhen(entry: { lastModified?: number }): number | undefined {
	return entry.lastModified;
}

/** `tabs.closed`. */
async function closed(params: Record<string, unknown>): Promise<unknown> {
	const limit = clamp(toInt(params.limit, 25), 1, 25);
	const sessions = await browser.sessions.getRecentlyClosed({ maxResults: limit });
	const items: Record<string, unknown>[] = [];
	for (const entry of sessions) {
		if (entry.tab !== undefined) {
			items.push({
				kind: 'tab',
				closedId: entry.tab.sessionId,
				title: entry.tab.title ?? '',
				url: entry.tab.url ?? '',
				when: sessionWhen(entry)
			});
		} else if (entry.window !== undefined) {
			const first = (entry.window.tabs ?? [])[0];
			items.push({
				kind: 'window',
				closedId: entry.window.sessionId,
				title: `${entry.window.tabs?.length ?? 0} tabs — ${first?.title ?? first?.url ?? 'window'}`,
				url: first?.url ?? '',
				when: sessionWhen(entry)
			});
		}
	}
	return { items };
}

/** `tabs.reopen`. */
async function reopen(params: Record<string, unknown>): Promise<unknown> {
	const closedId = requireString(params, 'closedId');
	const restored = await browser.sessions.restore(closedId);
	const tab = restored?.tab ?? (restored?.window?.tabs ?? [])[0];
	return tab === undefined ? {} : { tab: tabToJson(tab) };
}

/** `windows.list`. */
async function windowsList(): Promise<unknown> {
	const tabs = await browser.tabs.query({});
	return { windows: await allWindows(tabs) };
}

/** `tabs.group`. */
async function group(params: Record<string, unknown>): Promise<unknown> {
	const tabsApi = browser.tabs as unknown as {
		group?: (options: { tabIds: number[]; groupId?: number }) => Promise<number>;
	};
	if (typeof tabsApi.group !== 'function') {
		throw new MethodError('tab groups are a Chromium feature; this browser does not have them', 'unsupported');
	}
	const ids: number[] = [];
	if (Array.isArray(params.tabIds)) {
		for (const id of params.tabIds) if (typeof id === 'number') ids.push(id);
	} else if (typeof params.tabId === 'number') {
		ids.push(params.tabId);
	} else {
		ids.push((await resolveTab(undefined)).id ?? -1);
	}
	const options: { tabIds: number[]; groupId?: number } = { tabIds: ids.filter((id) => id >= 0) };
	if (typeof params.groupId === 'number') options.groupId = params.groupId;
	const groupId = await tabsApi.group(options);
	const groups = (browser as unknown as {
		tabGroups?: {
			update: (id: number, props: { title?: string; color?: string }) => Promise<{ id: number; title?: string }>;
		};
	}).tabGroups;
	if (groups !== undefined && (typeof params.title === 'string' || typeof params.color === 'string')) {
		await groups.update(groupId, {
			...(typeof params.title === 'string' ? { title: params.title } : {}),
			...(typeof params.color === 'string' ? { color: params.color } : {})
		}).catch(() => undefined);
	}
	const grouped = await browser.tabs.query({});
	return {
		group: {
			id: groupId,
			title: typeof params.title === 'string' ? params.title : undefined,
			tabs: grouped.filter((tab) => (tab as { groupId?: number }).groupId === groupId).length
		}
	};
}

/** Every tab and window method, by wire name. */
export const tabMethods = {
	'tabs.list': list,
	'tabs.get': get,
	'tabs.open': open,
	'tabs.close': close,
	'tabs.activate': activate,
	'tabs.reload': reload,
	'tabs.navigate': navigate,
	'tabs.back': (params: Record<string, unknown>) => historyStep(params, 'back'),
	'tabs.forward': (params: Record<string, unknown>) => historyStep(params, 'forward'),
	'tabs.duplicate': duplicate,
	'tabs.update': update,
	'tabs.move': move,
	'tabs.closed': closed,
	'tabs.reopen': reopen,
	'tabs.group': group,
	'windows.list': windowsList
};
