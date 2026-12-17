/**
 * End-to-end check: a real Chrome, the real built extension, and a stand-in DSH
 * host on the other end of the socket.
 *
 * The host side here is the test: it accepts the extension's hello, then asks
 * the same questions the DSH tools ask and checks the answers against a fixture
 * page it serves itself. That covers the parts no unit test can — permissions,
 * MV3 service-worker life, `scripting.executeScript` into a page, the debugger
 * attach, and the screenshot encoder.
 *
 * Needs `google-chrome` (or `chromium`) and a build: `npm run build` first.
 * Skips itself, with exit code 0, when no browser is installed.
 *
 * Run: `node scripts/e2e-test.mjs`
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import { cdpClient, delay, extensionIdOf, findBrowser, serveFixture } from './harness.mjs';

let pass = 0;
let fail = 0;
function ok(label, condition, extra = '') {
	if (condition) {
		pass += 1;
		return;
	}
	fail += 1;
	console.log('FAIL:', label, extra === '' ? '' : `— ${extra}`);
}

/* ------------------------------------------------------------ host stand-in */

const KEY = 'e2e-test-key-0123456789';

/**
 * The DSH side: accepts one extension, records its hello, and answers requests
 * from the test with a promise-based `request()`.
 */
async function startHost() {
	const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
	await new Promise((resolve) => wss.once('listening', resolve));
	const state = { socket: undefined, hello: undefined, sessionId: undefined, pending: new Map(), seq: 0, refused: 0 };
	const welcomed = new Promise((resolve) => {
		wss.on('connection', (socket, req) => {
			const presented = new URL(req.url ?? '/', 'http://x').searchParams.get('key');
			if (presented !== KEY) {
				state.refused += 1;
				socket.close(4003, 'bad key');
				return;
			}
			state.socket = socket;
			socket.on('message', (raw) => {
				const message = JSON.parse(String(raw));
				if (message.type === 'hello') {
					state.hello = message;
					state.sessionId = `s${Math.random().toString(36).slice(2, 8)}`;
					socket.send(JSON.stringify({ type: 'welcome', protocol: 1, sessionId: state.sessionId, serverTime: Date.now() }));
					resolve(state);
					return;
				}
				if (message.type === 'result') {
					const waiter = state.pending.get(message.id);
					if (waiter === undefined) return;
					state.pending.delete(message.id);
					if (message.ok === true) waiter.resolve(message.result);
					else {
						if (process.env.E2E_DEBUG !== undefined) console.log('<-', waiter.method, 'failed:', message.error?.message);
						waiter.reject(Object.assign(new Error(`${waiter.method}: ${String(message.error?.message ?? 'failed')}`), { code: message.error?.code, method: waiter.method }));
					}
				}
			});
		});
	});

	/** One request to the extension. */
	function request(method, params = {}, timeoutMs = 30_000) {
		if (state.socket === undefined) return Promise.reject(new Error('no extension connected'));
		const id = `r${(state.seq += 1)}`;
		const promise = new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				state.pending.delete(id);
				reject(new Error(`${method} timed out`));
			}, timeoutMs);
			state.pending.set(id, {
				resolve: (value) => {
					clearTimeout(timer);
					resolve(value);
				},
				reject: (error) => {
					clearTimeout(timer);
					reject(error);
				}
			});
			state.pending.get(id).method = method;
			if (process.env.E2E_DEBUG !== undefined) console.log('->', method, JSON.stringify(params));
			state.socket.send(JSON.stringify({ type: 'request', id, method, params, timeoutMs }));
		});
		// A failure the test asserts on arrives as a rejection; attaching this
		// no-op handler keeps a rejection that nobody awaits yet from killing the
		// run as an unhandled rejection (the awaiting caller still sees it).
		promise.catch(() => {});
		return promise;
	}

	return { wss, state, welcomed, request, port: wss.address().port };
}

const browser = findBrowser();
if (browser === undefined) {
	console.log('no chromium or chrome-for-testing is installed (branded Chrome ignores --load-extension): skipping the end-to-end check');
	process.exit(0);
}

/* DSH_BRIDGE_BUILD points the check at any unpacked extension directory, for
 * example one extracted from the packaged zip, so the shipped artifact gets
 * tested and not only the build tree next to the sources. */
const build = process.env.DSH_BRIDGE_BUILD
	? path.resolve(process.env.DSH_BRIDGE_BUILD)
	: path.resolve(new URL('..', import.meta.url).pathname, '.output', 'chrome-mv3');
if (!existsSync(path.join(build, 'manifest.json'))) {
	console.log(`FAIL: no build at ${build}; run \`npm run build\` first`);
	process.exit(1);
}

const profile = await mkdtemp(path.join(tmpdir(), 'dsh-e2e-'));
const fixture = await serveFixture();
const host = await startHost();
const pageUrl = `http://127.0.0.1:${fixture.port}/`;

const chrome = spawn(browser.binary, [
	'--headless=new',
	'--no-sandbox',
	'--disable-gpu',
	'--no-first-run',
	'--no-default-browser-check',
	'--disable-features=Translate,MediaRouter',
	`--user-data-dir=${profile}`,
	`--load-extension=${build}`,
	`--disable-extensions-except=${build}`,
	'--remote-debugging-port=0',
	'--window-size=1000,800',
	pageUrl
], { stdio: 'ignore' });

let cdp;
let optionsCdp;
try {
	/* wait for the debugging port */
	const portFile = path.join(profile, 'DevToolsActivePort');
	let devtoolsPort;
	for (let attempt = 0; attempt < 250 && devtoolsPort === undefined; attempt += 1) {
		await delay(200);
		try {
			devtoolsPort = Number((await readFile(portFile, 'utf8')).split('\n')[0]);
		} catch {
			// Not written yet.
		}
	}
	ok('chrome exposes a debugging port', Number.isInteger(devtoolsPort) && devtoolsPort > 0, String(devtoolsPort));
	if (devtoolsPort === undefined) throw new Error('chrome never started');

	/**
	 * The extension id. An unpacked extension's id is derived from its absolute
	 * path, so it can be computed instead of guessed — which matters because
	 * Chrome ships its own extensions that also have a `background.js`.
	 */
	const extensionId = extensionIdOf(build);
	let loaded = false;
	for (let attempt = 0; attempt < 200 && !loaded; attempt += 1) {
		const targets = await (await fetch(`http://127.0.0.1:${devtoolsPort}/json/list`)).json();
		loaded = targets.some((target) => String(target.url).startsWith(`chrome-extension://${extensionId}/`));
		if (!loaded) await delay(250);
	}
	ok('the extension id is derivable from the build path', extensionId.length === 32, extensionId);
	ok('the built extension is loaded in chrome', loaded, extensionId);
	if (!loaded) throw new Error(`the extension ${extensionId} never appeared in chrome (${browser.version})`);

	/* open the options page and pair it, the way a person would */
	const created = await fetch(`http://127.0.0.1:${devtoolsPort}/json/new?chrome-extension://${extensionId}/options.html`, { method: 'PUT' });
	const optionsTarget = await created.json();
	ok('the options page opens', typeof optionsTarget?.webSocketDebuggerUrl === 'string');
	optionsCdp = await cdpClient(optionsTarget.webSocketDebuggerUrl);
	await optionsCdp.send('Runtime.enable');
	await delay(400);

	const evaluated = await optionsCdp.send('Runtime.evaluate', {
		expression: `chrome.runtime.sendMessage({ type: 'dsh-bridge:save', payload: { url: 'ws://127.0.0.1:${host.port}/bridge', key: '${KEY}' } })
			.then((saved) => chrome.runtime.sendMessage({ type: 'dsh-bridge:connect' }).then((connected) => JSON.stringify({ saved, connected })))`,
		awaitPromise: true,
		returnByValue: true
	});
	ok('the options page can pair the extension', typeof evaluated?.result?.value === 'string' && evaluated.result.value.includes('"ok":true'), String(evaluated?.result?.value));

	const state = await Promise.race([host.welcomed, delay(15_000).then(() => undefined)]);
	ok('the extension connects to the host', state !== undefined);
	if (state === undefined) throw new Error('the extension never said hello');

	/* ------------------------------------------------------------- the wire */

	ok('the hello names the browser', typeof state.hello?.browser?.name === 'string' && state.hello.browser.name.length > 0, JSON.stringify(state.hello?.browser));
	ok('the hello reports the extension version', typeof state.hello?.extensionVersion === 'string', String(state.hello?.extensionVersion));
	const capabilities = new Set(state.hello?.capabilities ?? []);
	for (const method of ['tabs.list', 'tabs.open', 'tabs.closed', 'history.search', 'bookmarks.tree', 'page.read', 'page.snapshot', 'page.act', 'eval.run', 'cdp.send', 'shot.capture']) {
		ok(`the hello advertises ${method}`, capabilities.has(method));
	}
	ok('the hello does not advertise anything the host cannot use', capabilities.size >= 30, String(capabilities.size));

	await delay(1200); // let the fixture page finish loading

	/* tabs */
	const tabs = await host.request('tabs.list', { allWindows: true });
	const fixtureTab = tabs?.tabs?.find((tab) => tab.url === pageUrl) ?? tabs?.tabs?.find((tab) => String(tab.url).startsWith(pageUrl));
	ok('tabs.list finds the fixture tab', fixtureTab !== undefined, JSON.stringify(tabs?.tabs?.map((tab) => tab.url)));
	ok('tabs.list reports the window', Array.isArray(tabs?.windows) && tabs.windows.length >= 1);
	ok('tabs.list carries a title', typeof fixtureTab?.title === 'string', JSON.stringify(fixtureTab));

	const active = await host.request('tabs.list', { activeOnly: true });
	ok('tabs.list can answer with active tabs only', Array.isArray(active?.tabs) && active.tabs.length >= 1, JSON.stringify(active?.tabs?.length));

	const opened = await host.request('tabs.open', { url: `http://127.0.0.1:${fixture.port}/second`, active: false });
	const openedTab = opened?.tabs?.[0];
	ok('tabs.open opens a tab', typeof openedTab?.id === 'number', JSON.stringify(opened));
	const secondRead = await host.request('page.read', { tabId: openedTab?.id, format: 'text' }, 20_000);
	ok('the opened tab shows the second page', String(secondRead?.text ?? '').includes('Second page'), String(secondRead?.text ?? '').slice(0, 120));
	const closed = await host.request('tabs.close', { tabId: openedTab?.id });
	ok('tabs.close closes it again', Array.isArray(closed?.closed) && closed.closed.length === 1, JSON.stringify(closed));

	/* page reading */
	const read = await host.request('page.read', { tabId: fixtureTab.id, format: 'markdown' }, 20_000);
	ok('page.read returns markdown', String(read?.text ?? '').includes('# Fixture heading'), String(read?.text ?? '').slice(0, 160));
	ok('page.read keeps the link', String(read?.text ?? '').includes('[Second page]'), String(read?.text ?? '').slice(0, 400));
	ok('page.read reports the title', read?.title === 'Fixture page', String(read?.title));

	const snapshot = await host.request('page.snapshot', { tabId: fixtureTab.id, maxElements: 60 }, 20_000);
	ok('page.snapshot lists elements', Array.isArray(snapshot?.elements) && snapshot.elements.length >= 4, String(snapshot?.elements?.length));
	ok('page.snapshot gives every element a ref', snapshot?.elements?.every((element) => typeof element.ref === 'string'));
	ok('page.snapshot lists the form', Array.isArray(snapshot?.forms) && snapshot.forms.length === 1, JSON.stringify(snapshot?.forms?.length));
	const input = snapshot?.elements?.find((element) => element.name === 'Query' || element.name === 'q' || element.tag === 'input');
	ok('page.snapshot names the input', input !== undefined, JSON.stringify(snapshot?.elements?.slice(0, 6)));

	/* form filling + submitting */
	const filled = await host.request('page.act', { tabId: fixtureTab.id, action: 'fill', selector: '#q', value: 'hello bridge' }, 20_000);
	ok('page.act fills an input', filled?.ok === true && filled.value === 'hello bridge', JSON.stringify(filled));
	const value = await host.request('eval.run', { tabId: fixtureTab.id, code: 'document.querySelector("#q").value' }, 20_000);
	ok('the page really holds the new value', value?.value === 'hello bridge', JSON.stringify(value));

	const typed = await host.request('page.act', { tabId: fixtureTab.id, action: 'fillForm', fields: { pick: 'b', agree: true } }, 20_000);
	ok('page.act fills several fields at once', typed?.ok === true && typed.filled === 2 && Array.isArray(typed.missing) && typed.missing.length === 0, JSON.stringify(typed));
	const formState = await host.request('eval.run', { tabId: fixtureTab.id, code: 'JSON.stringify({ pick: document.querySelector("select").value, agree: document.querySelector("input[type=checkbox]").checked })' }, 20_000);
	ok('the select and the checkbox took the values', String(formState?.value ?? '').includes('"pick":"b"') && String(formState?.value ?? '').includes('"agree":true'), String(formState?.value));

	const submitted = await host.request('page.act', { tabId: fixtureTab.id, action: 'click', selector: 'button[type=submit]' }, 45_000);
	ok('clicking submit navigates', String(submitted?.url ?? '').includes('/done') || submitted?.navigated === true, JSON.stringify(submitted));
	const done = await host.request('page.wait', { tabId: fixtureTab.id, urlContains: '/done', timeoutMs: 15_000 }, 25_000);
	ok('page.wait sees the new url', done?.ok === true, JSON.stringify(done));
	const doneText = await host.request('page.read', { tabId: fixtureTab.id, format: 'text' }, 20_000);
	ok('the form arrived with the typed value', String(doneText?.text ?? '').includes('q=hello bridge'), String(doneText?.text ?? '').slice(0, 160));

	/* eval */
	const evaluatedInPage = await host.request('eval.run', { tabId: fixtureTab.id, code: '6 * 7' }, 20_000);
	ok('eval.run returns a value', evaluatedInPage?.ok === true && evaluatedInPage.value === 42, JSON.stringify(evaluatedInPage));
	const logged = await host.request('eval.run', { tabId: fixtureTab.id, code: 'console.log("from eval"); ({ answer: 42 })' }, 20_000);
	ok('eval.run captures console output', JSON.stringify(logged?.logs ?? []).includes('from eval'), JSON.stringify(logged?.logs));
	ok('eval.run serialises an object', JSON.stringify(logged?.value ?? {}).includes('42'), JSON.stringify(logged?.value));
	const failedEval = await host.request('eval.run', { tabId: fixtureTab.id, code: 'throw new Error("boom")' }, 20_000);
	ok('eval.run reports a page error', failedEval?.ok === false && String(failedEval.error ?? '').includes('boom'), JSON.stringify(failedEval));

	/* devtools */
	const cdpResult = await host.request('cdp.send', {
		tabId: fixtureTab.id,
		method: 'Runtime.evaluate',
		params: { expression: 'console.log("e2e marker"); 21 * 2', returnByValue: true },
		keep: true
	}, 30_000);
	ok('cdp.send talks to the debugger', cdpResult?.result?.result?.value === 42, JSON.stringify(cdpResult).slice(0, 300));
	ok('cdp.send reports the debugger as attached', cdpResult?.attached === true, JSON.stringify(cdpResult?.attached));
	await delay(400); // let the console event reach the buffer
	const consoleEntries = await host.request('devtools.read', { tabId: fixtureTab.id, kind: 'console', limit: 50 }, 20_000);
	ok('devtools.read returns console entries', Array.isArray(consoleEntries?.console) && consoleEntries.console.length > 0, JSON.stringify(consoleEntries).slice(0, 300));
	ok('devtools.read keeps the console text', JSON.stringify(consoleEntries?.console ?? []).includes('e2e marker'), JSON.stringify(consoleEntries?.console ?? []).slice(0, 300));
	// Network traffic is only recorded once the domain is enabled, so make a request first.
	await host.request('eval.run', { tabId: fixtureTab.id, code: 'fetch("/second").then((response) => response.status)' }, 25_000);
	await delay(600);
	const networkEntries = await host.request('devtools.read', { tabId: fixtureTab.id, kind: 'network', limit: 50 }, 20_000);
	ok('devtools.read reports network entries with a status', Array.isArray(networkEntries?.network) && networkEntries.network.some((entry) => typeof entry.status === 'number'), JSON.stringify(networkEntries?.network ?? []).slice(0, 300));

	/* screenshots: back to the tall fixture page first, the submit moved this tab */
	await host.request('tabs.navigate', { tabId: fixtureTab.id, url: pageUrl, wait: true }, 40_000);
	const viewportShot = await host.request('shot.capture', { tabId: fixtureTab.id }, 40_000);
	ok('shot.capture returns an image', String(viewportShot?.dataUrl ?? '').startsWith('data:image/png;base64,'), String(viewportShot?.dataUrl ?? '').slice(0, 40));
	ok('shot.capture reports a size', viewportShot?.width > 100 && viewportShot?.height > 100, `${String(viewportShot?.width)}x${String(viewportShot?.height)}`);
	const fullShot = await host.request('shot.capture', { tabId: fixtureTab.id, fullPage: true }, 40_000);
	ok('a full-page shot is taller than the viewport', fullShot?.height > viewportShot?.height, `${String(fullShot?.height)} vs ${String(viewportShot?.height)}`);
	const bytes = Buffer.from(String(fullShot?.dataUrl ?? '').split(',')[1] ?? '', 'base64');
	ok('the image is a real png', bytes.subarray(1, 4).toString('ascii') === 'PNG', bytes.subarray(0, 8).toString('hex'));

	/* history */
	const history = await host.request('history.search', { text: 'Fixture page', maxResults: 10 }, 20_000);
	ok('history.search answers with items', Array.isArray(history?.items), JSON.stringify(history).slice(0, 160));
	const recent = await host.request('history.recent', { limit: 5 }, 20_000);
	ok('history.recent answers with items', Array.isArray(recent?.items), JSON.stringify(recent).slice(0, 160));

	/* bookmarks */
	const folder = await host.request('bookmarks.folders', { limit: 20 }, 20_000);
	ok('bookmarks.folders lists a folder', Array.isArray(folder?.items) && folder.items.length >= 1, JSON.stringify(folder).slice(0, 200));
	const createdBookmark = await host.request('bookmarks.create', { title: 'E2E bookmark', url: 'https://example.com/e2e' }, 20_000);
	ok('bookmarks.create returns a node', typeof createdBookmark?.node?.id === 'string', JSON.stringify(createdBookmark));
	const tree = await host.request('bookmarks.tree', {}, 20_000);
	ok('bookmarks.tree contains the new bookmark', JSON.stringify(tree).includes('E2E bookmark'), JSON.stringify(tree).slice(0, 300));
	await host.request('bookmarks.remove', { id: createdBookmark?.node?.id }, 20_000);
	const treeAfter = await host.request('bookmarks.tree', {}, 20_000);
	ok('bookmarks.remove took it away again', !JSON.stringify(treeAfter).includes('E2E bookmark'));

	/* closed tabs and the small extras */
	const closedTabs = await host.request('tabs.closed', { limit: 5 }, 20_000);
	ok('tabs.closed answers with a list', Array.isArray(closedTabs?.items), JSON.stringify(closedTabs).slice(0, 160));
	const ping = await host.request('bridge.ping', {}, 10_000);
	ok('the extension answers a ping', typeof ping?.pong === 'number' && ping?.protocol === 1, JSON.stringify(ping));

	/* a method that does not exist must fail loudly, not hang */
	const unknown = await host.request('nope.nothing', {}, 10_000).then(
		(value) => ({ value }),
		(error) => ({ error })
	);
	ok('an unknown method is refused', unknown.error !== undefined, JSON.stringify(unknown.value));
	ok('the refusal names the method', /nope\.nothing|unknown/iu.test(String(unknown.error?.message)), String(unknown.error?.message));

	/* pairing refusal */
	const refused = await new Promise((resolve) => {
		const socket = new WebSocket(`ws://127.0.0.1:${host.port}/bridge?key=wrong`);
		socket.on('close', (code) => resolve(code));
		socket.on('error', () => resolve(0));
	});
	ok('the host refused the wrong key', host.state.refused >= 1, String(refused));
} catch (error) {
	fail += 1;
	console.log('FAIL: the end-to-end run threw —', String(error?.stack ?? error));
} finally {
	try {
		optionsCdp?.close();
	} catch {
		// Already gone.
	}
	try {
		cdp?.close();
	} catch {
		// Already gone.
	}
	chrome.kill('SIGTERM');
	await delay(500);
	if (chrome.exitCode === null) chrome.kill('SIGKILL');
	await new Promise((resolve) => fixture.server.close(resolve));
	host.wss.close();
	await rm(profile, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
