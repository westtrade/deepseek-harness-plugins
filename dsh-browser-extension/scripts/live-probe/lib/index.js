/**
 * Test-only DSH plugin for `scripts/live-test.mjs`.
 *
 * It runs INSIDE a real `dsh` process, which is the whole point: it looks the
 * `browser_*` tools up in the real tool registry, executes them with the real
 * bridge and the real web server, and writes down the text the agent would have
 * seen. Nothing here is shipped — the package lives under `scripts/` and is
 * mounted only into the throwaway profile the live test creates.
 *
 * Environment:
 *   DSH_BRIDGE_PROBE_OUT  file to write the results to (required)
 *   DSH_BRIDGE_PROBE_GO   file whose appearance starts the run; the test writes
 *                         it once the real extension has paired, so the probe
 *                         never races ahead and asks a half-ready bridge
 *   DSH_BRIDGE_PROBE_URL  fixture page URL; its tab is activated before the run
 */

import { access, writeFile } from 'node:fs/promises';

export const name = 'bridge-live-probe';
export const inject = ['tools'];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function apply(ctx, config = {}) {
	const outFile = config.outFile ?? process.env.DSH_BRIDGE_PROBE_OUT;
	if (outFile === undefined || outFile === '') return;
	const budget = Number(config.timeoutMs ?? process.env.DSH_BRIDGE_PROBE_TIMEOUT ?? 180_000);
	void run(ctx, outFile, Date.now() + budget).catch(async (error) => {
		await writeFile(outFile, JSON.stringify({ at: Date.now(), done: true, fatal: String(error?.stack ?? error), results: [] }, null, 2));
	});
}

async function run(ctx, outFile, deadline) {
	const results = [];
	const exec = { signal: new AbortController().signal };
	const goFile = process.env.DSH_BRIDGE_PROBE_GO ?? '';

	const flush = (extra = {}) => writeFile(outFile, JSON.stringify({ at: Date.now(), results, ...extra }, null, 2));

	/** Wait for the test's go-file, or for the deadline, whichever comes first. */
	const waitForGo = async () => {
		if (goFile === '') return true;
		for (;;) {
			try {
				await access(goFile);
				return true;
			} catch {
				// not yet
			}
			if (Date.now() > deadline) return false;
			await sleep(200);
		}
	};

	/**
	 * Execute one tool exactly as the runtime would, then render it exactly as
	 * the runtime would: the recorded text is what the model receives.
	 */
	const call = async (label, tool, args = {}) => {
		const definition = ctx.tools.get(tool);
		if (definition === undefined) throw new Error(`tool ${tool} is not registered`);
		const value = await definition.execute(args, exec);
		const blocks = definition.output.render(args, value);
		results.push({
			label,
			tool,
			args,
			ok: true,
			image: blocks.some((block) => block.type === 'image'),
			text: blocks.filter((block) => block.type === 'text').map((block) => block.text).join('\n'),
			...(typeof value?.path === 'string' ? { path: value.path } : {})
		});
		await flush();
		return value;
	};

	const attempt = async (label, tool, args = {}) => {
		try {
			return await call(label, tool, args);
		} catch (error) {
			results.push({ label, tool, args, ok: false, error: String(error?.message ?? error) });
			await flush();
			return undefined;
		}
	};

	/* Wait for the extension: the tools exist from boot, but the browser dials in later. */
	if (!await waitForGo()) {
		await flush({ done: true, timedOut: true, reason: 'the go-file never appeared' });
		return;
	}
	for (;;) {
		if (Date.now() > deadline) {
			await flush({ done: true, timedOut: true });
			return;
		}
		if (ctx.tools.get('browser_status') === undefined) {
			await sleep(300);
			continue;
		}
		try {
			await call('warmup', 'browser_status');
			break;
		} catch {
			await sleep(500);
		}
	}

	/* The test paired the extension through its options page, so the active tab
	 * is an extension page — which cannot be scripted. Put it on the fixture,
	 * the way an agent would after finding the wrong page in front of it. */
	const target = process.env.DSH_BRIDGE_PROBE_URL ?? '';
	if (target !== '') await attempt('navigate', 'browser_tabs', { action: 'navigate', url: target, wait: true });

	await attempt('tabs', 'browser_tabs', { action: 'list' });
	await attempt('status', 'browser_status');

	await attempt('read', 'browser_read', { format: 'markdown' });
	await attempt('snapshot', 'browser_snapshot', {});
	await attempt('fill', 'browser_act', { action: 'fill', selector: '#q', value: 'live probe' });
	await attempt('submit', 'browser_act', { action: 'click', selector: 'button[type=submit]', waitFor: '#echo' });
	await attempt('wait', 'browser_wait', { text: 'Done', timeoutMs: 10_000 });
	await attempt('eval', 'browser_eval', { code: 'document.title' });
	await attempt('shot', 'browser_screenshot', {});
	await attempt('history', 'browser_history', { action: 'recent', limit: 5 });
	/* A visit can reach the history database a moment after the load; one retry
	 * keeps a slow write from looking like a broken tool. */
	if (!(results.at(-1)?.text ?? '').includes('127.0.0.1')) {
		await sleep(800);
		await attempt('history-retry', 'browser_history', { action: 'recent', limit: 5 });
	}
	await attempt('bookmarks', 'browser_bookmarks', { action: 'tree' });
	await attempt('cdp', 'browser_cdp', { method: 'Runtime.evaluate', params: { expression: '6 * 7', returnByValue: true } });
	await attempt('console', 'browser_console', {});
	await attempt('closed', 'browser_tabs', { action: 'closed' });

	await flush({ done: true });
}
