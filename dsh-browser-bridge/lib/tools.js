/**
 * The tools a chat gets for the connected browser.
 *
 * The surface is deliberately small and verb-shaped rather than one tool per
 * browser API: every tool here costs schema tokens in every request, so a
 * dozen tools with an `action` field beat forty tools with one argument each.
 *
 * Conventions shared by all of them:
 * - `tabId` is optional; without it the browser's active tab is used.
 * - `sessionId` is optional; without it the most recently used browser is used.
 * - Every tool returns `{ summary }`, already formatted for reading. A model
 *   should never need to parse JSON that the tool could have printed.
 */
import { attachScreenshot, imageEnvelope, imageRef, shotName, shotsDirectory, writeScreenshot } from './screenshots.js';

/** Every tool answers with one formatted block of text. */
const TEXT_OUTPUT = {
	schema: {
		type: 'object',
		additionalProperties: false,
		required: ['summary'],
		properties: {
			summary: { type: 'string', description: 'What the tool found or did, formatted for reading.' }
		}
	},
	render(_args, value) {
		return [{ type: 'text', text: value.summary }];
	}
};

/** The `tabId` argument, repeated by the page-level tools. */
const TAB_ID = {
	type: 'number',
	description: 'Tab id from browser_tabs (action "list"). Omit to use the active tab of the focused window.'
};

/** The `sessionId` argument, repeated by every tool. */
const SESSION_ID = {
	type: 'string',
	description: 'Which connected browser, from browser_status. Omit when only one browser is connected.'
};

/** Two-digit zero padding. */
function pad(value) {
	return String(value).padStart(2, '0');
}

/** A local timestamp a person can read, e.g. `2026-11-26 14:05`. */
function formatWhen(value) {
	const at = typeof value === 'number' ? value : Number(value);
	if (!Number.isFinite(at) || at <= 0) return '';
	const date = new Date(at);
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Collapse whitespace and cap a string for one line of a listing. */
function oneLine(value, max = 110) {
	const text = String(value ?? '').replace(/\s+/gu, ' ').trim();
	return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** `key=value` pairs, skipping empty values, for compact attribute listings. */
function pairs(record) {
	if (record === undefined || record === null || typeof record !== 'object') return '';
	const parts = [];
	for (const [key, value] of Object.entries(record)) {
		if (value === undefined || value === null || value === '') continue;
		parts.push(`${key}=${typeof value === 'string' ? JSON.stringify(oneLine(value, 60)) : String(value)}`);
	}
	return parts.join(' ');
}

/** Pretty JSON that never throws and never prints `[object Object]`. */
function show(value) {
	if (value === undefined) return 'undefined';
	try {
		const text = JSON.stringify(value, null, 2);
		return text === undefined ? String(value) : text;
	} catch {
		return String(value);
	}
}

/** One tab as a line. */
function tabLine(tab) {
	const flags = [
		tab.active === true ? 'active' : '',
		tab.pinned === true ? 'pinned' : '',
		tab.audible === true ? 'sound' : '',
		tab.discarded === true ? 'discarded' : '',
		tab.status === 'loading' ? 'loading' : '',
		tab.muted === true ? 'muted' : ''
	].filter((entry) => entry !== '').join(' ');
	const head = `#${tab.id}${flags === '' ? '' : ` [${flags}]`}`;
	const title = oneLine(tab.title ?? '', 80);
	return `${head} ${title === '' ? '(no title)' : title} — ${tab.url ?? tab.pendingUrl ?? ''}`;
}

/** A list of tabs, grouped by window when more than one is open. */
function formatTabs(result) {
	const tabs = Array.isArray(result?.tabs) ? result.tabs : [];
	if (tabs.length === 0) return 'No tabs matched.';
	const windows = Array.isArray(result?.windows) ? result.windows : [];
	if (windows.length <= 1) {
		return [`${tabs.length} tab${tabs.length === 1 ? '' : 's'}:`, ...tabs.map(tabLine)].join('\n');
	}
	const lines = [`${windows.length} windows, ${tabs.length} tabs:`];
	for (const window of windows) {
		const own = tabs.filter((tab) => tab.windowId === window.id);
		const focused = window.focused === true ? ', focused' : '';
		lines.push('', `window ${window.id} (${window.type ?? 'normal'}${focused}, ${own.length} tabs)`);
		for (const tab of own) lines.push(`  ${tabLine(tab)}`);
	}
	return lines.join('\n');
}

/** One history entry as a line. */
function historyLine(entry) {
	const when = formatWhen(entry.lastVisitTime);
	const visits = Number.isInteger(entry.visitCount) && entry.visitCount > 0 ? ` (${entry.visitCount} visits)` : '';
	return `${when === '' ? 'unknown time' : when} — ${oneLine(entry.title ?? '', 80) || '(no title)'} — ${entry.url}${visits}`;
}

/** A bookmark tree as indented lines. */
function formatBookmarkTree(nodes, depth = 0) {
	const lines = [];
	const indent = '  '.repeat(depth);
	for (const node of Array.isArray(nodes) ? nodes : []) {
		if (node.url === undefined) {
			lines.push(`${indent}${node.title || '(untitled folder)'} [folder ${node.id}]`);
			lines.push(...formatBookmarkTree(node.children ?? [], depth + 1));
		} else {
			lines.push(`${indent}${node.title || '(untitled)'} — ${node.url} [${node.id}]`);
		}
	}
	return lines;
}

/** One interactive element as a line for the snapshot listing. */
function elementLine(element) {
	const ref = `[${element.ref}]`;
	const role = element.role ?? element.tag ?? 'element';
	const name = element.name === undefined || element.name === '' ? '' : ` ${JSON.stringify(oneLine(element.name, 70))}`;
	const type = element.type === undefined || element.type === '' ? '' : ` type=${element.type}`;
	const details = [];
	if (element.value !== undefined && element.value !== '') details.push(`value=${JSON.stringify(oneLine(element.value, 60))}`);
	if (element.checked !== undefined) details.push(element.checked ? 'checked' : 'unchecked');
	if (element.disabled === true) details.push('disabled');
	if (element.required === true) details.push('required');
	if (element.href !== undefined) details.push(`href=${element.href}`);
	if (element.placeholder !== undefined && element.placeholder !== '') details.push(`placeholder=${JSON.stringify(oneLine(element.placeholder, 40))}`);
	if (element.options !== undefined) details.push(`options=${JSON.stringify(element.options.map((option) => option.label).slice(0, 8))}`);
	const text = element.text === undefined || element.text === '' ? '' : ` "${oneLine(element.text, 60)}"`;
	return `${ref} ${role}${name}${type}${details.length === 0 ? '' : ` ${details.join(' ')}`}${text}`;
}

/** One console line. */
function consoleLine(entry) {
	const level = String(entry.level ?? 'log').toUpperCase();
	const when = formatWhen(entry.at);
	const where = entry.url === undefined ? '' : ` (${oneLine(entry.url, 60)})`;
	return `${when === '' ? '' : `[${when}] `}${level} ${oneLine(entry.text ?? '', 400)}${where}`;
}

/** One network line. */
function networkLine(entry) {
	const when = formatWhen(entry.at);
	const status = entry.status === undefined ? '' : ` ${entry.status}`;
	const duration = Number.isFinite(entry.durationMs) ? ` ${Math.round(entry.durationMs)}ms` : '';
	const type = entry.type === undefined ? '' : ` ${entry.type}`;
	return `${when === '' ? '' : `[${when}] `}${entry.method ?? 'GET'}${type}${status}${duration} ${oneLine(entry.url ?? '', 160)}`;
}

/**
 * Build the browser tools.
 *
 * @param options.bridge - the live bridge that owns the sockets.
 * @param options.config - the plugin config.
 * @param options.ctx - the plugin context, used for optional services.
 * @param options.services - injected `{ llm, attachments }`, when available.
 * @param options.logger - the plugin logger.
 * @returns tool definitions ready for `ctx.tools.register`.
 */
export function createTools(options) {
	const { bridge, config, ctx, services, logger } = options;

	/**
	 * Send one request to the chosen browser.
	 *
	 * @param exec - the tool execution context.
	 * @param method - the extension method.
	 * @param params - its arguments; `sessionId` is consumed here, never sent.
	 * @param options.timeoutMs - deadline for the whole request.
	 * @returns the extension's result.
	 */
	async function call(exec, method, params, options = {}) {
		const { sessionId, ...rest } = params ?? {};
		const session = bridge.pick(sessionId);
		try {
			return await bridge.request(session, method, rest, { timeoutMs: options.timeoutMs, signal: exec?.signal });
		} catch (error) {
			// The bridge's messages are already written for a model; anything else
			// gets the method name so a person can see which call broke.
			if (error?.name === 'BridgeError') throw error;
			throw new Error(`${method} failed: ${String(error?.message ?? error)}`);
		}
	}

	return [
		{
			name: 'browser_status',
			description: 'Check the browser bridge: which browsers are connected, their version, and the tab each one is showing. Call this first when another browser tool says nothing is connected, and after the person says they installed or reconnected the extension. It also reports the last few browser events (tab opened, page loaded, navigation).',
			parameters: {
				sessionId: SESSION_ID,
				probe: {
					type: 'boolean',
					description: 'Ask the browser for its current tabs to prove the connection works end to end. Default true.'
				}
			},
			timeoutMs: 30_000,
			output: TEXT_OUTPUT,
			async execute(args, exec) {
				const status = bridge.status();
				if (status.sessions.length === 0) {
					return {
						summary: [
							'No browser is connected.',
							'',
							'To connect one:',
							'1. Install the DSH Browser Bridge extension (Chrome, Edge, Brave, Arc, or any Chromium browser).',
							'2. Open the extension options and paste the pairing link from DSH → Browser bridge (it carries both the address and the key).',
							'3. Leave the extension enabled; it reconnects by itself.',
							'',
							`WebSocket endpoint: ${config.endpoint || '/api/browser-bridge/socket'} on the DSH web server.`
						].join('\n')
					};
				}
				const lines = [`${status.sessions.length} browser${status.sessions.length === 1 ? '' : 's'} connected:`];
				for (const session of status.sessions) {
					const ready = session.ready ? '' : ' (not ready yet)';
					lines.push(`- ${session.browser} ${session.version}${ready} — session ${session.id.slice(0, 8)}, extension ${session.extensionVersion || 'unknown'}, connected ${formatWhen(session.connectedAt)}`);
					if (session.events.length > 0) {
						for (const event of session.events.slice(-4)) {
							lines.push(`    ${formatWhen(event.at)} ${event.name}${event.data === undefined ? '' : ` ${oneLine(JSON.stringify(event.data), 120)}`}`);
						}
					}
				}
				if (args?.probe !== false) {
					try {
						const session = bridge.pick(args?.sessionId);
						const probe = await bridge.request(session, 'tabs.list', { activeOnly: true }, { timeoutMs: 8000, signal: exec?.signal });
						const active = Array.isArray(probe?.tabs) ? probe.tabs[0] : undefined;
						const windowCount = Array.isArray(probe?.windows) ? probe.windows.length : 0;
						lines.push('', active === undefined
							? 'The browser answered, but reports no tabs.'
							: `Working: ${windowCount} window${windowCount === 1 ? '' : 's'}, active tab ${tabLine(active)}`);
					} catch (error) {
						lines.push('', `The connection exists but the browser did not answer: ${String(error?.message ?? error)}`);
					}
				}
				return { summary: lines.join('\n') };
			}
		},

		{
			name: 'browser_tabs',
			description: 'Work with browser tabs and windows: list them, inspect one, open new ones (one URL or many), close, activate, reload, navigate, go back or forward, duplicate, move, group, and list or restore recently closed tabs. Tab ids come from action "list" and stay valid until the tab closes.',
			parameters: {
				action: {
					type: 'string',
					required: true,
					enum: ['list', 'get', 'open', 'close', 'activate', 'reload', 'navigate', 'back', 'forward', 'duplicate', 'update', 'move', 'closed', 'reopen', 'windows', 'group'],
					description: 'list | get | open | close | activate | reload | navigate | back | forward | duplicate | update | move | closed | reopen | windows | group'
				},
				tabId: TAB_ID,
				tabIds: { type: 'array', items: { type: 'number' }, description: 'Several tabs at once, for close, group or move.' },
				url: { type: 'string', description: 'For open or navigate. A bare host is accepted; it becomes https://.' },
				urls: { type: 'array', items: { type: 'string' }, description: 'For open: several URLs, one new tab each.' },
				active: { type: 'boolean', description: 'For open or activate: focus the tab. For open, default true.' },
				pinned: { type: 'boolean', description: 'For open or update: pin the tab.' },
				muted: { type: 'boolean', description: 'For update: mute or unmute the tab.' },
				newWindow: { type: 'boolean', description: 'For open: put the new tab in its own window.' },
				windowId: { type: 'number', description: 'For list, open or move: which window.' },
				index: { type: 'number', description: 'For open or move: position among the tabs.' },
				allWindows: { type: 'boolean', description: 'For list: include tabs of every window. Default true.' },
				query: { type: 'string', description: 'For list: only tabs whose title or URL contains this text.' },
				limit: { type: 'number', description: 'For list or closed: at most this many results.' },
				wait: { type: 'boolean', description: 'For open or navigate: wait until the page finishes loading before answering. Default false.' },
				bypassCache: { type: 'boolean', description: 'For reload: skip the HTTP cache.' },
				groupId: { type: 'number', description: 'For group: add to an existing group id.' },
				title: { type: 'string', description: 'For group: the group name.' },
				color: { type: 'string', description: 'For group: grey, blue, red, yellow, green, pink, purple, cyan, orange.' },
				closedId: { type: 'string', description: 'For reopen: the id from action "closed".' },
				sessionId: SESSION_ID
			},
			timeoutMs: 90_000,
			output: TEXT_OUTPUT,
			async execute(args, exec) {
				const action = String(args?.action ?? '');
				const common = { sessionId: args?.sessionId };
				switch (action) {
					case 'list': {
						const result = await call(exec, 'tabs.list', {
							...common,
							windowId: args?.windowId,
							allWindows: args?.allWindows !== false,
							query: args?.query,
							limit: args?.limit
						});
						return { summary: formatTabs(result) };
					}
					case 'get': {
						const result = await call(exec, 'tabs.get', { ...common, tabId: args?.tabId, tabIds: args?.tabIds });
						const tabs = Array.isArray(result?.tabs) ? result.tabs : [];
						if (tabs.length === 0) return { summary: 'No such tab; call browser_tabs action "list" for current ids.' };
						const lines = [];
						for (const tab of tabs) {
							lines.push(tabLine(tab));
							const extra = [];
							if (tab.windowId !== undefined) extra.push(`window ${tab.windowId}`);
							if (tab.index !== undefined) extra.push(`index ${tab.index}`);
							if (tab.status !== undefined) extra.push(tab.status);
							if (tab.openerTabId !== undefined) extra.push(`opened by #${tab.openerTabId}`);
							if (tab.groupId !== undefined && tab.groupId >= 0) extra.push(`group ${tab.groupId}`);
							if (extra.length > 0) lines.push(`  ${extra.join(', ')}`);
						}
						return { summary: lines.join('\n') };
					}
					case 'open': {
						const result = await call(exec, 'tabs.open', {
							...common,
							url: args?.url,
							urls: args?.urls,
							active: args?.active,
							pinned: args?.pinned,
							newWindow: args?.newWindow,
							windowId: args?.windowId,
							index: args?.index,
							wait: args?.wait === true
						}, { timeoutMs: args?.wait === true ? 80_000 : 30_000 });
						const tabs = Array.isArray(result?.tabs) ? result.tabs : [];
						return { summary: ['Opened:', ...tabs.map(tabLine)].join('\n') };
					}
					case 'close': {
						const result = await call(exec, 'tabs.close', { ...common, tabId: args?.tabId, tabIds: args?.tabIds });
						const closed = Array.isArray(result?.closed) ? result.closed : [];
						if (closed.length === 0) return { summary: 'No tab was closed; check the ids with browser_tabs action "list".' };
						return { summary: `Closed ${closed.length} tab${closed.length === 1 ? '' : 's'}: ${closed.map((tab) => `#${tab.id} ${oneLine(tab.title ?? tab.url ?? '', 60)}`).join('; ')}` };
					}
					case 'activate': {
						const result = await call(exec, 'tabs.activate', { ...common, tabId: args?.tabId, windowId: args?.windowId });
						const tab = result?.tab;
						return { summary: tab === undefined ? 'The tab was activated.' : `Now showing ${tabLine(tab)}` };
					}
					case 'reload': {
						const result = await call(exec, 'tabs.reload', { ...common, tabId: args?.tabId, bypassCache: args?.bypassCache === true }, { timeoutMs: 60_000 });
						const tab = result?.tab;
						return { summary: tab === undefined ? 'Reloaded.' : `Reloading ${tabLine(tab)}` };
					}
					case 'navigate': {
						if (typeof args?.url !== 'string' || args.url.trim() === '') throw new Error('navigate needs a url');
						const result = await call(exec, 'tabs.navigate', { ...common, tabId: args?.tabId, url: args.url, wait: args?.wait === true }, { timeoutMs: args?.wait === true ? 80_000 : 30_000 });
						const tab = result?.tab;
						return { summary: tab === undefined ? `Navigating to ${args.url}` : `Navigating: ${tabLine(tab)}` };
					}
					case 'back':
					case 'forward': {
						const result = await call(exec, `tabs.${action}`, { ...common, tabId: args?.tabId }, { timeoutMs: 60_000 });
						const tab = result?.tab;
						return { summary: tab === undefined ? `Went ${action}.` : `Now at ${tabLine(tab)}` };
					}
					case 'duplicate': {
						const result = await call(exec, 'tabs.duplicate', { ...common, tabId: args?.tabId });
						const tab = result?.tab;
						return { summary: tab === undefined ? 'Duplicated.' : `Duplicated as ${tabLine(tab)}` };
					}
					case 'update': {
						const result = await call(exec, 'tabs.update', {
							...common,
							tabId: args?.tabId,
							url: args?.url,
							active: args?.active,
							pinned: args?.pinned,
							muted: args?.muted
						});
						const tab = result?.tab;
						return { summary: tab === undefined ? 'Updated.' : `Updated ${tabLine(tab)}` };
					}
					case 'move': {
						const result = await call(exec, 'tabs.move', { ...common, tabId: args?.tabId, tabIds: args?.tabIds, index: args?.index, windowId: args?.windowId });
						const tabs = Array.isArray(result?.tabs) ? result.tabs : [];
						return { summary: ['Moved:', ...tabs.map(tabLine)].join('\n') };
					}
					case 'closed': {
						const result = await call(exec, 'tabs.closed', { ...common, limit: args?.limit });
						const items = Array.isArray(result?.items) ? result.items : [];
						if (items.length === 0) return { summary: 'Nothing was closed recently.' };
						const lines = [`${items.length} recently closed:`];
						for (const item of items) {
							const what = item.kind === 'window' ? 'window' : 'tab';
							lines.push(`- ${formatWhen(item.when)} ${what} "${oneLine(item.title ?? '', 70)}" ${item.url ?? ''} — closedId ${item.closedId}`);
						}
						lines.push('', 'Restore one with browser_tabs action "reopen" and that closedId.');
						return { summary: lines.join('\n') };
					}
					case 'reopen': {
						if (typeof args?.closedId !== 'string' || args.closedId === '') throw new Error('reopen needs the closedId from action "closed"');
						const result = await call(exec, 'tabs.reopen', { ...common, closedId: args.closedId });
						const tab = result?.tab;
						return { summary: tab === undefined ? 'Restored.' : `Restored ${tabLine(tab)}` };
					}
					case 'windows': {
						const result = await call(exec, 'windows.list', common);
						const windows = Array.isArray(result?.windows) ? result.windows : [];
						const lines = [`${windows.length} window${windows.length === 1 ? '' : 's'}:`];
						for (const window of windows) {
							const flags = [window.focused === true ? 'focused' : '', window.incognito === true ? 'incognito' : ''].filter((entry) => entry !== '').join(' ');
							lines.push(`- window ${window.id} (${window.type ?? 'normal'}${flags === '' ? '' : `, ${flags}`}) ${window.tabs ?? 0} tabs${window.title === undefined ? '' : ` — ${oneLine(window.title, 60)}`}`);
						}
						return { summary: lines.join('\n') };
					}
					case 'group': {
						const result = await call(exec, 'tabs.group', { ...common, tabId: args?.tabId, tabIds: args?.tabIds, groupId: args?.groupId, title: args?.title, color: args?.color });
						const group = result?.group;
						return { summary: group === undefined ? 'Grouped.' : `Group ${group.id}${group.title === undefined ? '' : ` "${group.title}"`} now holds ${group.tabs ?? 'the'} tabs.` };
					}
					default:
						throw new Error(`unknown browser_tabs action "${action}"`);
				}
			}
		},

		{
			name: 'browser_history',
			description: 'Search or read the browser history. action "search" matches text in titles and URLs between optional timestamps, "recent" returns the newest visits, "visits" lists every visit of one URL. Timestamps are milliseconds since the epoch.',
			parameters: {
				action: { type: 'string', required: true, enum: ['search', 'recent', 'visits'], description: 'search | recent | visits' },
				text: { type: 'string', description: 'For search: text that must appear in the title or URL.' },
				url: { type: 'string', description: 'For visits: the exact URL, or a prefix to match.' },
				startTime: { type: 'number', description: 'For search: earliest visit, epoch milliseconds.' },
				endTime: { type: 'number', description: 'For search: latest visit, epoch milliseconds.' },
				limit: { type: 'number', description: 'At most this many results. Default 50, maximum 500.' },
				sessionId: SESSION_ID
			},
			timeoutMs: 45_000,
			output: TEXT_OUTPUT,
			async execute(args, exec) {
				const action = String(args?.action ?? 'search');
				const common = { sessionId: args?.sessionId, limit: args?.limit };
				if (action === 'recent') {
					const result = await call(exec, 'history.recent', common);
					const items = Array.isArray(result?.items) ? result.items : [];
					if (items.length === 0) return { summary: 'The history is empty.' };
					return { summary: [`${items.length} recent history entries:`, ...items.map(historyLine)].join('\n') };
				}
				if (action === 'visits') {
					if (typeof args?.url !== 'string' || args.url === '') throw new Error('visits needs a url');
					const result = await call(exec, 'history.visits', { ...common, url: args.url });
					const items = Array.isArray(result?.items) ? result.items : [];
					if (items.length === 0) return { summary: `No visits recorded for ${args.url}.` };
					return { summary: [`${items.length} visits of ${args.url}:`, ...items.map(historyLine)].join('\n') };
				}
				if (action !== 'search') throw new Error(`unknown browser_history action "${action}"`);
				const result = await call(exec, 'history.search', {
					...common,
					text: args?.text,
					startTime: args?.startTime,
					endTime: args?.endTime
				});
				const items = Array.isArray(result?.items) ? result.items : [];
				if (items.length === 0) return { summary: 'No history entry matched.' };
				return { summary: [`${items.length} history entries:`, ...items.map(historyLine)].join('\n') };
			}
		},

		{
			name: 'browser_bookmarks',
			description: 'Read and change bookmarks. action "tree" prints the whole tree, "search" finds bookmarks by title or URL, "folders" lists folders only, "create" adds a bookmark, "update" renames or re-points one, "remove" deletes one. Ids are the browser\'s bookmark ids.',
			parameters: {
				action: { type: 'string', required: true, enum: ['tree', 'search', 'folders', 'create', 'update', 'remove'], description: 'tree | search | folders | create | update | remove' },
				id: { type: 'string', description: 'For update or remove: the bookmark or folder id.' },
				parentId: { type: 'string', description: 'For create: the folder id to add into. Default the "other bookmarks" folder.' },
				title: { type: 'string', description: 'For create or update: the bookmark title.' },
				url: { type: 'string', description: 'For create or update: the bookmark URL.' },
				query: { type: 'string', description: 'For search: text that must appear in the title or URL.' },
				limit: { type: 'number', description: 'For search or folders: at most this many results.' },
				recursive: { type: 'boolean', description: 'For remove of a folder: delete its contents too. Default true.' },
				sessionId: SESSION_ID
			},
			timeoutMs: 45_000,
			output: TEXT_OUTPUT,
			async execute(args, exec) {
				const action = String(args?.action ?? 'tree');
				const common = { sessionId: args?.sessionId };
				if (action === 'tree') {
					const result = await call(exec, 'bookmarks.tree', { ...common, id: args?.id });
					const nodes = Array.isArray(result?.tree) ? result.tree : [];
					const lines = formatBookmarkTree(nodes);
					if (lines.length === 0) return { summary: 'No bookmarks.' };
					return { summary: [`Bookmarks (${lines.length} entries):`, ...lines].join('\n') };
				}
				if (action === 'search') {
					const result = await call(exec, 'bookmarks.search', { ...common, query: args?.query, limit: args?.limit });
					const items = Array.isArray(result?.items) ? result.items : [];
					if (items.length === 0) return { summary: 'No bookmark matched.' };
					return { summary: [`${items.length} bookmarks:`, ...items.map((node) => `${node.title || '(untitled)'} — ${node.url} [${node.id}]`)].join('\n') };
				}
				if (action === 'folders') {
					const result = await call(exec, 'bookmarks.folders', { ...common, limit: args?.limit });
					const items = Array.isArray(result?.items) ? result.items : [];
					if (items.length === 0) return { summary: 'No bookmark folders.' };
					return { summary: [`${items.length} folders:`, ...items.map((node) => `${node.path === undefined ? node.title : node.path} [${node.id}]`)].join('\n') };
				}
				if (action === 'create') {
					if (typeof args?.title !== 'string' && typeof args?.url !== 'string') throw new Error('create needs at least a title or a url');
					const result = await call(exec, 'bookmarks.create', { ...common, parentId: args?.parentId, title: args?.title, url: args?.url });
					const node = result?.node;
					return { summary: node === undefined ? 'Created.' : `Created "${node.title ?? args?.title ?? ''}" — ${node.url ?? ''} [${node.id}]` };
				}
				if (action === 'update') {
					if (typeof args?.id !== 'string' || args.id === '') throw new Error('update needs the bookmark id');
					const result = await call(exec, 'bookmarks.update', { ...common, id: args.id, title: args?.title, url: args?.url });
					const node = result?.node;
					return { summary: node === undefined ? 'Updated.' : `Updated "${node.title ?? ''}" — ${node.url ?? ''}` };
				}
				if (action === 'remove') {
					if (typeof args?.id !== 'string' || args.id === '') throw new Error('remove needs the bookmark id');
					await call(exec, 'bookmarks.remove', { ...common, id: args.id, recursive: args?.recursive !== false });
					return { summary: `Removed bookmark ${args.id}.` };
				}
				throw new Error(`unknown browser_bookmarks action "${action}"`);
			}
		},

		{
			name: 'browser_read',
			description: 'Read what a tab shows as text, markdown or HTML. Markdown keeps headings, lists, links and table rows and is the best default for understanding a page; "text" is the plain visible text; "html" is the raw markup, which is large and only worth asking for when the structure matters. The result is capped by maxChars and says when it was cut.',
			parameters: {
				tabId: TAB_ID,
				format: { type: 'string', enum: ['markdown', 'text', 'html'], description: 'markdown (default), text, or html.' },
				selector: { type: 'string', description: 'Read only inside this CSS selector, e.g. "main" or "#content".' },
				maxChars: { type: 'number', description: 'Cut the result at this many characters. Default 20000, maximum 200000.' },
				includeLinks: { type: 'boolean', description: 'Also list the links found, as text — href. Default false.' },
				sessionId: SESSION_ID
			},
			timeoutMs: 60_000,
			output: TEXT_OUTPUT,
			async execute(args, exec) {
				const result = await call(exec, 'page.read', {
					sessionId: args?.sessionId,
					tabId: args?.tabId,
					format: args?.format ?? 'markdown',
					selector: args?.selector,
					maxChars: args?.maxChars,
					includeLinks: args?.includeLinks === true
				});
				const head = [`${result?.title || '(no title)'} — ${result?.url ?? ''}`];
				const body = String(result?.text ?? '');
				const lines = [...head, ''];
				lines.push(body === '' ? '(the page has no readable content)' : body);
				if (result?.truncated === true) {
					lines.push('', `[truncated at ${result.chars ?? body.length} characters; narrow it with selector or raise maxChars]`);
				}
				if (Array.isArray(result?.links) && result.links.length > 0) {
					lines.push('', `Links (${result.links.length}):`);
					for (const link of result.links.slice(0, 200)) lines.push(`- ${oneLine(link.text ?? '', 80) || '(no text)'} — ${link.href}`);
				}
				return { summary: lines.join('\n') };
			}
		},

		{
			name: 'browser_snapshot',
			description: 'List the interactive elements of a tab — buttons, links, inputs, selects, checkboxes, textareas, contenteditable areas — each with a short ref like e12 that browser_act accepts. Refs stay valid until the page navigates or you take another snapshot. Use this instead of guessing CSS selectors when you need to click or fill something.',
			parameters: {
				tabId: TAB_ID,
				maxElements: { type: 'number', description: 'At most this many elements. Default 120, maximum 400.' },
				filter: { type: 'string', description: 'Only elements whose role, name, text or tag contains this text (case-insensitive).' },
				includeText: { type: 'boolean', description: 'Include the element\'s visible text. Default true.' },
				sessionId: SESSION_ID
			},
			timeoutMs: 60_000,
			output: TEXT_OUTPUT,
			async execute(args, exec) {
				const result = await call(exec, 'page.snapshot', {
					sessionId: args?.sessionId,
					tabId: args?.tabId,
					maxElements: args?.maxElements,
					filter: args?.filter,
					includeText: args?.includeText !== false
				});
				const elements = Array.isArray(result?.elements) ? result.elements : [];
				const scroll = result?.scroll;
				const head = [
					`${result?.title || '(no title)'} — ${result?.url ?? ''}`,
					scroll === undefined ? '' : `scroll ${Math.round(scroll.y ?? 0)} of ${Math.round(scroll.height ?? 0)} px, viewport ${Math.round(scroll.viewport ?? 0)} px`
				].filter((entry) => entry !== '').join('\n');
				if (elements.length === 0) {
					return { summary: `${head}\n\nNo interactive elements${args?.filter === undefined ? '' : ` matched "${args.filter}"`}. The page may still be loading, or its controls may live in an iframe.` };
				}
				const lines = [head, '', `${elements.length} interactive element${elements.length === 1 ? '' : 's'}:`, ...elements.map(elementLine)];
				if (result?.truncated === true) lines.push('', '[more elements exist; raise maxElements or narrow with filter]');
				if (Array.isArray(result?.forms) && result.forms.length > 0) {
					lines.push('', `Forms (${result.forms.length}):`);
					for (const form of result.forms) {
						lines.push(`- form${form.ref === undefined ? '' : ` [${form.ref}]`}${form.name === undefined ? '' : ` name=${form.name}`}${form.action === undefined ? '' : ` action=${form.action}`}${form.method === undefined ? '' : ` method=${form.method}`} — ${form.fields ?? 0} fields`);
					}
				}
				return { summary: lines.join('\n') };
			}
		},

		{
			name: 'browser_query',
			description: 'Extract structured data from a tab with a CSS selector: text, attributes, links and bounding boxes of every match. Use it for reading lists, tables and product cards precisely; use browser_read for prose and browser_snapshot for controls.',
			parameters: {
				selector: { type: 'string', required: true, description: 'CSS selector, e.g. "table tr" or "article h2 a".' },
				tabId: TAB_ID,
				all: { type: 'boolean', description: 'Every match (default) or only the first.' },
				limit: { type: 'number', description: 'At most this many matches. Default 50, maximum 500.' },
				attrs: { type: 'array', items: { type: 'string' }, description: 'Attribute names to return, e.g. ["href", "src", "data-id"].' },
				text: { type: 'boolean', description: 'Return each match\'s text. Default true.' },
				html: { type: 'boolean', description: 'Return each match\'s outer HTML. Default false; use sparingly.' },
				sessionId: SESSION_ID
			},
			timeoutMs: 60_000,
			output: TEXT_OUTPUT,
			async execute(args, exec) {
				if (typeof args?.selector !== 'string' || args.selector.trim() === '') throw new Error('browser_query needs a selector');
				const result = await call(exec, 'page.query', {
					sessionId: args?.sessionId,
					tabId: args?.tabId,
					selector: args.selector,
					all: args?.all !== false,
					limit: args?.limit,
					attrs: args?.attrs,
					text: args?.text !== false,
					html: args?.html === true
				});
				const items = Array.isArray(result?.items) ? result.items : [];
				if (items.length === 0) return { summary: `No element matched ${args.selector} in ${result?.url ?? 'the tab'}.` };
				const lines = [`${items.length}${result?.truncated === true ? '+' : ''} match${items.length === 1 ? '' : 'es'} for ${args.selector} in ${result?.title || result?.url || 'the tab'}:`];
				items.forEach((item, index) => {
					const bits = [`${index + 1}. <${item.tag ?? 'node'}>`];
					if (item.text !== undefined && item.text !== '') bits.push(`text=${JSON.stringify(oneLine(item.text, 200))}`);
					const attrs = pairs(item.attrs);
					if (attrs !== '') bits.push(attrs);
					if (item.href !== undefined) bits.push(`href=${item.href}`);
					if (item.rect !== undefined) bits.push(`at ${Math.round(item.rect.x)},${Math.round(item.rect.y)} ${Math.round(item.rect.width)}x${Math.round(item.rect.height)}`);
					lines.push(bits.join(' '));
					if (item.html !== undefined) lines.push(`   ${oneLine(item.html, 400)}`);
				});
				if (result?.truncated === true) lines.push('', `[more matches exist; raise limit above ${args?.limit ?? 50} or narrow the selector]`);
				return { summary: lines.join('\n') };
			}
		},

		{
			name: 'browser_act',
			description: 'Click, type, fill and submit inside a tab. Address the element by `ref` from browser_snapshot, by `selector`, or by `text` (visible label). Actions: click, dblclick, rightclick, hover, focus, blur, fill (set a value in one step), type (set a value key by key, for inputs that react to typing), clear, press (send a key such as Enter), select (choose an option), check, uncheck, submit (submit the enclosing form), scroll (bring it into view), fillForm (fill many fields of one form at once from a name→value map), submitForm. The result says whether the URL or title changed, so you can tell whether the action navigated.',
			parameters: {
				action: {
					type: 'string',
					required: true,
					enum: ['click', 'dblclick', 'rightclick', 'hover', 'focus', 'blur', 'fill', 'type', 'clear', 'press', 'select', 'check', 'uncheck', 'submit', 'scroll', 'fillForm', 'submitForm'],
					description: 'click | dblclick | rightclick | hover | focus | blur | fill | type | clear | press | select | check | uncheck | submit | scroll | fillForm | submitForm'
				},
				ref: { type: 'string', description: 'Element ref from browser_snapshot, e.g. "e12".' },
				selector: { type: 'string', description: 'CSS selector for the element, when no ref is at hand.' },
				text: { type: 'string', description: 'Find the element by its visible text or accessible name instead.' },
				value: { type: 'string', description: 'For fill, type or select: the value (or the visible option label for select).' },
				key: { type: 'string', description: 'For press: the key name, e.g. Enter, Tab, Escape, ArrowDown, or a single character.' },
				fields: {
					type: 'object',
					description: 'For fillForm: a map of field name, id, placeholder or label → value. Use null to clear a field.'
				},
				form: { type: 'string', description: 'For fillForm or submitForm: a CSS selector or ref of the form. Defaults to the nearest form of the addressed element, or the only form on the page.' },
				submit: { type: 'boolean', description: 'For fillForm: submit the form after filling it. Default false.' },
				waitMs: { type: 'number', description: 'How long to wait after the action before answering. Default 350 ms.' },
				waitFor: { type: 'string', description: 'After the action, wait until this CSS selector exists (up to 10 s).' },
				tabId: TAB_ID,
				sessionId: SESSION_ID
			},
			timeoutMs: 90_000,
			output: TEXT_OUTPUT,
			async execute(args, exec) {
				const action = String(args?.action ?? '');
				const needsTarget = !['fillForm', 'submitForm'].includes(action);
				if (needsTarget && args?.ref === undefined && args?.selector === undefined && args?.text === undefined) {
					throw new Error(`${action} needs a target: ref from browser_snapshot, a selector, or text`);
				}
				const result = await call(exec, 'page.act', {
					sessionId: args?.sessionId,
					tabId: args?.tabId,
					action,
					ref: args?.ref,
					selector: args?.selector,
					text: args?.text,
					value: args?.value,
					key: args?.key,
					fields: args?.fields,
					form: args?.form,
					submit: args?.submit === true,
					waitMs: args?.waitMs,
					waitFor: args?.waitFor
				}, { timeoutMs: 60_000 });
				const lines = [];
				const what = result?.target === undefined
					? action
					: `${action} on ${result.target.role ?? result.target.tag ?? 'element'}${result.target.name === undefined ? '' : ` ${JSON.stringify(oneLine(result.target.name, 60))}`}`;
				lines.push(result?.ok === false ? `Failed: ${what}` : `Done: ${what}`);
				if (result?.value !== undefined) lines.push(`Value now: ${JSON.stringify(oneLine(result.value, 120))}`);
				if (result?.filled !== undefined) lines.push(`Filled ${result.filled} field${result.filled === 1 ? '' : 's'}${result.missing === undefined ? '' : `; not found: ${result.missing.join(', ')}`}`);
				if (result?.submitted === true) lines.push('The form was submitted.');
				if (result?.navigated === true) lines.push(`The page navigated to ${result.url ?? ''}`);
				else if (result?.changed === true) lines.push(`The page changed; still at ${result.url ?? ''} "${result.title ?? ''}"`);
				else if (result?.url !== undefined) lines.push(`Still at ${result.url} "${result.title ?? ''}"`);
				if (result?.waited !== undefined) lines.push(`Wait for ${result.waited} ${result.waitedFound === true ? 'succeeded' : 'timed out'}.`);
				if (Array.isArray(result?.errors) && result.errors.length > 0) lines.push(`Page errors during the action: ${result.errors.map((entry) => oneLine(entry, 120)).join('; ')}`);
				return { summary: lines.join('\n') };
			}
		},

		{
			name: 'browser_wait',
			description: 'Wait inside a tab until a selector appears, some text appears, the URL matches, or (with gone) an element disappears. Use it after an action that loads content asynchronously instead of guessing with sleep.',
			parameters: {
				tabId: TAB_ID,
				selector: { type: 'string', description: 'Wait for this CSS selector.' },
				text: { type: 'string', description: 'Wait for this text to appear in the page.' },
				urlContains: { type: 'string', description: 'Wait for the URL to contain this text.' },
				gone: { type: 'boolean', description: 'Wait for the selector or text to disappear instead.' },
				timeoutMs: { type: 'number', description: 'Give up after this long. Default 10000, maximum 60000.' },
				sessionId: SESSION_ID
			},
			timeoutMs: 75_000,
			output: TEXT_OUTPUT,
			async execute(args, exec) {
				if (args?.selector === undefined && args?.text === undefined && args?.urlContains === undefined) {
					throw new Error('browser_wait needs a selector, text or urlContains');
				}
				const timeoutMs = Math.min(Math.max(Number(args?.timeoutMs) || 10_000, 1000), 60_000);
				const result = await call(exec, 'page.wait', {
					sessionId: args?.sessionId,
					tabId: args?.tabId,
					selector: args?.selector,
					text: args?.text,
					urlContains: args?.urlContains,
					gone: args?.gone === true,
					timeoutMs
				}, { timeoutMs: timeoutMs + 15_000 });
				const head = result?.ok === true ? 'Condition met' : 'Condition not met before the deadline';
				const lines = [`${head} after ${Math.round(result?.elapsedMs ?? 0)} ms.`];
				if (result?.url !== undefined) lines.push(`Now at ${result.url} "${result.title ?? ''}"`);
				return { summary: lines.join('\n') };
			}
		},

		{
			name: 'browser_eval',
			description: 'Run JavaScript in a tab and get its value back. `code` may be an expression (`document.title`) or a function body with `return`; the value is returned as JSON, so return something serializable. This runs with the page\'s own privileges — prefer browser_read, browser_query and browser_act for anything they can do, and never build code out of strings you have not read yourself.',
			parameters: {
				code: { type: 'string', required: true, description: 'JavaScript expression, or a function body that returns a value. Async is allowed.' },
				tabId: TAB_ID,
				world: { type: 'string', enum: ['main', 'isolated'], description: 'main (default) runs in the page\'s own JavaScript context; isolated runs in the extension\'s, where the page\'s globals are not visible.' },
				awaitPromise: { type: 'boolean', description: 'Wait for a returned promise. Default true.' },
				timeoutMs: { type: 'number', description: 'Give up after this long. Default 15000, maximum 60000.' },
				sessionId: SESSION_ID
			},
			timeoutMs: 75_000,
			output: TEXT_OUTPUT,
			async execute(args, exec) {
				if (typeof args?.code !== 'string' || args.code.trim() === '') throw new Error('browser_eval needs code');
				const timeoutMs = Math.min(Math.max(Number(args?.timeoutMs) || 15_000, 1000), 60_000);
				const result = await call(exec, 'eval.run', {
					sessionId: args?.sessionId,
					tabId: args?.tabId,
					code: args.code,
					world: args?.world ?? 'main',
					awaitPromise: args?.awaitPromise !== false,
					timeoutMs
				}, { timeoutMs: timeoutMs + 15_000 });
				const lines = [`${result?.title || '(no title)'} — ${result?.url ?? ''}`, ''];
				if (result?.ok === false) {
					lines.push(`Threw ${result.errorName ?? 'Error'}: ${oneLine(result.error ?? '', 800)}`);
				} else {
					lines.push(result?.value === undefined && result?.type === 'undefined'
						? 'The code returned undefined.'
						: `Result (${result?.type ?? typeof result?.value}):\n${oneLine(show(result?.value), 8000)}`);
				}
				if (Array.isArray(result?.logs) && result.logs.length > 0) {
					lines.push('', 'Console output during the run:');
					for (const entry of result.logs.slice(0, 50)) lines.push(`  ${entry}`);
				}
				return { summary: lines.join('\n') };
			}
		},

		{
			name: 'browser_cdp',
			description: 'Send a Chrome DevTools Protocol command to a tab: DOM, Runtime, Network, Performance, Page, Emulation and the rest. Attaching the debugger shows a banner in the browser and conflicts with an open DevTools window on that tab, so prefer the higher-level tools and use this for what they cannot do (throttling, coverage, heap snapshots, PDF, request interception). The browser may reject commands that need an attached debugger or a permission.',
			parameters: {
				method: { type: 'string', required: true, description: 'CDP method, e.g. "Runtime.evaluate", "Page.captureScreenshot", "Network.enable", "Performance.getMetrics".' },
				params: { type: 'object', description: 'The command\'s parameters, as the CDP reference defines them.' },
				tabId: TAB_ID,
				keep: { type: 'boolean', description: 'Keep the debugger attached for later calls instead of detaching after 20 idle seconds.' },
				sessionId: SESSION_ID
			},
			timeoutMs: 60_000,
			output: TEXT_OUTPUT,
			async execute(args, exec) {
				if (typeof args?.method !== 'string' || args.method === '') throw new Error('browser_cdp needs a method');
				const result = await call(exec, 'cdp.send', {
					sessionId: args?.sessionId,
					tabId: args?.tabId,
					method: args.method,
					params: args?.params,
					keep: args?.keep === true
				}, { timeoutMs: 45_000 });
				const payload = show(result?.result);
				const lines = [`${args.method} on tab ${result?.tabId ?? '(active)'} returned:`, oneLine(payload, 20_000)];
				if (result?.attached === true) lines.push('', 'The debugger is attached to this tab.');
				return { summary: lines.join('\n') };
			}
		},

		{
			name: 'browser_console',
			description: 'Read what a tab logged and fetched: console messages (including errors and unhandled rejections) and network requests with status and duration. The extension records them from the moment it loaded the tab, so this shows the recent past without needing DevTools open. Use clear to reset the buffers before an action you want to watch.',
			parameters: {
				tabId: TAB_ID,
				kind: { type: 'string', enum: ['console', 'network', 'both'], description: 'console, network or both (default).' },
				limit: { type: 'number', description: 'At most this many entries of each kind. Default 50, maximum 500.' },
				clear: { type: 'boolean', description: 'Empty the buffers after reading them.' },
				sessionId: SESSION_ID
			},
			timeoutMs: 45_000,
			output: TEXT_OUTPUT,
			async execute(args, exec) {
				const result = await call(exec, 'devtools.read', {
					sessionId: args?.sessionId,
					tabId: args?.tabId,
					kind: args?.kind ?? 'both',
					limit: args?.limit,
					clear: args?.clear === true
				});
				const kind = args?.kind ?? 'both';
				const console = Array.isArray(result?.console) ? result.console : [];
				const network = Array.isArray(result?.network) ? result.network : [];
				const lines = [`${result?.title || '(no title)'} — ${result?.url ?? ''}`];
				if (kind !== 'network') {
					lines.push('', `Console (${console.length}):`);
					if (console.length === 0) lines.push('  (nothing logged)');
					for (const entry of console) lines.push(`  ${consoleLine(entry)}`);
				}
				if (kind !== 'console') {
					lines.push('', `Network (${network.length}):`);
					if (network.length === 0) lines.push('  (no requests recorded)');
					for (const entry of network) lines.push(`  ${networkLine(entry)}`);
				}
				if (args?.clear === true) lines.push('', 'The buffers were cleared.');
				return { summary: lines.join('\n') };
			}
		},

		{
			name: 'browser_screenshot',
			description: 'Capture what a tab looks like and see it yourself. Defaults to the visible viewport; fullPage captures the whole scrollable page by stitching segments (capped, and it says when it was cut); ref or selector crops to one element. The image is saved under the DSH home and attached to the conversation when the current model accepts images, so you can look at the result on your next step.',
			parameters: {
				tabId: TAB_ID,
				fullPage: { type: 'boolean', description: 'Capture the entire scrollable page, not just the viewport. Default false.' },
				ref: { type: 'string', description: 'Crop to the element with this ref from browser_snapshot.' },
				selector: { type: 'string', description: 'Crop to the first element matching this CSS selector.' },
				format: { type: 'string', enum: ['png', 'jpeg'], description: 'png (default, lossless) or jpeg (smaller).' },
				quality: { type: 'number', description: 'For jpeg: 1-100. Default 80.' },
				maxWidth: { type: 'number', description: 'Downscale so the width is at most this many pixels. Default 0 (keep the original size).' },
				sessionId: SESSION_ID
			},
			timeoutMs: 180_000,
			output: {
				schema: {
					type: 'object',
					additionalProperties: false,
					required: ['summary'],
					properties: {
						summary: { type: 'string' },
						path: { type: 'string', description: 'Where the screenshot was written.' },
						image: {
							type: 'object',
							properties: {
								attachmentId: { type: 'string' },
								mediaType: { type: 'string' },
								bytes: { type: 'number' },
								width: { type: 'number' },
								height: { type: 'number' },
								name: { type: 'string' }
							}
						}
					}
				},
				render(_args, value) {
					if (value.image === undefined) return [{ type: 'text', text: value.summary }];
					return [
						{ type: 'text', text: imageEnvelope(value.path, value.image, undefined) },
						{ type: 'image', attachment: imageRef(value.image) }
					];
				}
			},
			async execute(args, exec) {
				const result = await call(exec, 'shot.capture', {
					sessionId: args?.sessionId,
					tabId: args?.tabId,
					fullPage: args?.fullPage === true,
					ref: args?.ref,
					selector: args?.selector,
					format: args?.format ?? 'png',
					quality: args?.quality,
					maxWidth: args?.maxWidth
				}, { timeoutMs: 150_000 });
				const dir = shotsDirectory(config);
				const shot = await writeScreenshot({
					dir,
					dataUrl: result?.dataUrl,
					name: shotName(result?.tabId ?? args?.tabId)
				});
				const attached = await attachScreenshot({
					ctx,
					services,
					exec,
					shot: { ...shot, width: Number(result?.width) || undefined, height: Number(result?.height) || undefined },
					name: shot.path
				});
				const lines = [
					`Screenshot of ${result?.title || '(no title)'} — ${result?.url ?? ''}`,
					`${result?.width ?? '?'}x${result?.height ?? '?'} px, ${shot.bytes} bytes, saved to ${shot.path}`
				];
				if (result?.fullPage === true) {
					lines.push(result?.truncated === true
						? `Full page in ${result.segments ?? '?'} segments, cut short at the capture limit — the bottom of the page is missing.`
						: `Full page in ${result.segments ?? 1} segment${result.segments === 1 ? '' : 's'}.`);
				}
				if (result?.cropped === true) lines.push(`Cropped to ${result.cropped}.`);
				if (attached.image === undefined) {
					lines.push('', `The image is not attached to this conversation: ${attached.reason}.`);
				}
				return {
					summary: lines.join('\n'),
					path: shot.path,
					...(attached.image === undefined ? {} : { image: attached.image })
				};
			}
		}
	];
}
