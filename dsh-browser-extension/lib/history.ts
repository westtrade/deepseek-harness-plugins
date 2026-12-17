/**
 * History: search, the newest visits, and every visit of one URL.
 */
import { browser } from 'wxt/browser';
import type { Browser } from 'wxt/browser';
import { clamp, toInt } from './util';

/** The fields of one history entry worth sending. */
function entryToJson(entry: Browser.history.HistoryItem): Record<string, unknown> {
	return {
		url: entry.url ?? '',
		title: entry.title ?? '',
		lastVisitTime: entry.lastVisitTime,
		visitCount: entry.visitCount,
		typedCount: entry.typedCount
	};
}

/** `history.search`. */
async function search(params: Record<string, unknown>): Promise<unknown> {
	const limit = clamp(toInt(params.limit, 50), 1, 500);
	const query: Browser.history.HistoryQuery = { text: typeof params.text === 'string' ? params.text : '', maxResults: limit };
	if (typeof params.startTime === 'number') query.startTime = params.startTime;
	if (typeof params.endTime === 'number') query.endTime = params.endTime;
	const items = await browser.history.search(query);
	return { items: items.map(entryToJson) };
}

/** `history.recent`. */
async function recent(params: Record<string, unknown>): Promise<unknown> {
	const limit = clamp(toInt(params.limit, 50), 1, 500);
	const items = await browser.history.search({ text: '', startTime: 0, maxResults: limit });
	const sorted = [...items].sort((a, b) => (b.lastVisitTime ?? 0) - (a.lastVisitTime ?? 0));
	return { items: sorted.map(entryToJson) };
}

/** `history.visits`. */
async function visits(params: Record<string, unknown>): Promise<unknown> {
	const url = typeof params.url === 'string' ? params.url : '';
	if (url === '') return { items: [] };
	const limit = clamp(toInt(params.limit, 50), 1, 500);
	// A bare URL prefix is a common ask, so try the exact URL first and then the
	// matching history entries.
	let urls = [url];
	try {
		await browser.history.getVisits({ url });
	} catch {
		const matches = await browser.history.search({ text: url, startTime: 0, maxResults: 25 });
		urls = matches.map((entry) => entry.url ?? '').filter((candidate) => candidate !== '');
	}
	const items: Record<string, unknown>[] = [];
	for (const candidate of urls.slice(0, 10)) {
		let found: Browser.history.VisitItem[] = [];
		try {
			found = await browser.history.getVisits({ url: candidate });
		} catch {
			continue;
		}
		const [entry] = await browser.history.search({ text: candidate, startTime: 0, maxResults: 5 });
		for (const visit of found) {
			items.push({
				url: candidate,
				title: entry?.url === candidate ? entry.title ?? '' : '',
				lastVisitTime: visit.visitTime,
				visitCount: found.length,
				transition: visit.transition
			});
		}
		if (items.length >= limit) break;
	}
	items.sort((a, b) => Number(b.lastVisitTime ?? 0) - Number(a.lastVisitTime ?? 0));
	return { items: items.slice(0, limit) };
}

/** Every history method, by wire name. */
export const historyMethods = {
	'history.search': search,
	'history.recent': recent,
	'history.visits': visits
};
