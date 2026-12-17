/**
 * Live check: a real `dsh` process, the real plugin installed into a real
 * profile, the real built extension in a real browser — no stand-ins anywhere.
 *
 * `e2e-test.mjs` proves the extension side against a scripted host, and
 * `host-test.mjs` proves the host side against a scripted extension. This test
 * is the only one that puts both real halves together, so it is the one that can
 * catch what the others cannot: a plugin that fails at Cordis boot, a tool schema
 * the real registry rejects, a route that collides with the harness's own, a
 * status payload the panel cannot read, or a browser_* call that only works
 * because the test mocked the browser.
 *
 * What it does, in order:
 *   1. creates a throwaway $DSH_HOME and a profile from the shipped `web` template
 *      (the real `~/.dsh` is read-only here, and its profiles are not ours to touch)
 *   2. `dsh plugin add` installs dsh-browser-bridge plus a test-only probe plugin
 *   3. boots `dsh --profile live --port 0` and reads the port from its banner
 *   4. checks the routes over plain HTTP: status payload, key file, 401s
 *   5. pairs a WebSocket by hand, then rotates the key and checks the old one dies
 *   6. launches the real extension, pairs it through its own options page, and
 *      lets the probe plugin call the browser_* tools inside the dsh process
 *   7. asserts on what the agent would have seen, then tears everything down
 *
 * Needs `dsh` on PATH, a build (`npm run build`), and Chromium / Chrome for
 * Testing (branded Chrome ignores `--load-extension`). Skips, with exit code 0
 * and a reason, when a piece is missing.
 *
 * Run: `node scripts/live-test.mjs` (`LIVE_DEBUG=1` prints the dsh log live)
 */

import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { cdpClient, delay, extensionIdOf, findBrowser, serveFixture } from './harness.mjs';

const DEBUG = process.env.LIVE_DEBUG === '1';
const ROOT = path.resolve(new URL('..', import.meta.url).pathname);
const BRIDGE_DIR = path.resolve(ROOT, '..', 'dsh-browser-bridge');
const PROBE_DIR = path.join(ROOT, 'scripts', 'live-probe');
/* DSH_BRIDGE_BUILD lets the same run load an unpacked copy taken from the
 * packaged zip, so the artifact that ships is what gets exercised. */
const BUILD = process.env.DSH_BRIDGE_BUILD
	? path.resolve(process.env.DSH_BRIDGE_BUILD)
	: path.join(ROOT, '.output', 'chrome-mv3');

let pass = 0;
let fail = 0;
function ok(label, condition, extra = '') {
	if (condition) {
		pass += 1;
		if (DEBUG) console.log('ok  :', label, extra === '' ? '' : `— ${extra}`);
		return true;
	}
	fail += 1;
	console.log('FAIL:', label, extra === '' ? '' : `— ${extra}`);
	return false;
}

function skip(reason) {
	console.log(`skipping the live check: ${reason}`);
	process.exit(0);
}

/* ------------------------------------------------------------- preconditions */

const dsh = (() => {
	try {
		return execFileSync('which', ['dsh'], { encoding: 'utf8' }).trim();
	} catch {
		return '';
	}
})();
if (dsh === '') skip('`dsh` is not on PATH');
if (!existsSync(path.join(BUILD, 'manifest.json'))) skip(`no extension build at ${BUILD} (run \`npm run build\`)`);
if (!existsSync(path.join(BRIDGE_DIR, 'lib', 'index.js'))) skip(`no host plugin at ${BRIDGE_DIR}`);
const browser = findBrowser();
if (browser === undefined) skip('no Chromium or Chrome for Testing is installed (branded Chrome ignores --load-extension)');

const tmp = await mkdtemp(path.join(tmpdir(), 'dsh-live-'));
const home = path.join(tmp, 'home');
const logFile = path.join(tmp, 'dsh.log');
const probeOut = path.join(tmp, 'probe.json');
const probeGo = path.join(tmp, 'probe.go');
const profileDir = path.join(home, 'profiles', 'live');
const env = {
	...process.env,
	DSH_HOME: home,
	DSH_BRIDGE_PROBE_OUT: probeOut,
	DSH_BRIDGE_PROBE_GO: probeGo,
	DSH_BRIDGE_PROBE_TIMEOUT: '240000',
	/* Keep pnpm's content store inside the throwaway directory: `dsh plugin add`
	 * runs pnpm, and a store left in the repository is litter the test should not
	 * create. */
	npm_config_store_dir: path.join(tmp, 'pnpm-store')
};

let dshProcess;
let chrome;
let fixture;
let optionsCdp;
let logText = '';

const run = (args, extraEnv = {}) => execFileSync(dsh, args, {
	env: { ...env, ...extraEnv },
	encoding: 'utf8',
	timeout: 300_000,
	stdio: ['ignore', 'pipe', 'pipe']
});

try {
	/* ------------------------------------------------ a real profile, a real install */

	console.log('creating a throwaway profile from the shipped web template…');
	run(['--profile', 'live', '--from-default-profile', 'web', '--help']);

	/* The default template live-reloads its patch file through Cordis HMR, which
	 * needs an inotify instance this sandbox does not hand out. The plugin layer is
	 * baked into the profile at install time, so a startup-only profile is the same
	 * plugin graph without the watcher. */
	const manifestPath = path.join(profileDir, 'package.json');
	const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
	manifest.dsh.profile.patchReload = 'startup';
	await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

	console.log('installing the bridge and the probe into it…');
	run(['plugin', '--profile', 'live', 'add', `file:${BRIDGE_DIR}`, `file:${PROBE_DIR}`]);
	const installed = JSON.parse(readFileSync(manifestPath, 'utf8'));
	const deps = installed.dependencies ?? {};
	ok('the profile depends on the bridge plugin', typeof deps['dsh-browser-bridge'] === 'string', deps['dsh-browser-bridge']);
	ok('the profile depends on the probe plugin', typeof deps['dsh-bridge-live-probe'] === 'string', deps['dsh-bridge-live-probe']);
	ok('both landed in the bundle list',
		(installed.dsh?.profile?.bundles ?? []).includes('dsh-browser-bridge') && (installed.dsh?.profile?.bundles ?? []).includes('dsh-bridge-live-probe'),
		JSON.stringify(installed.dsh?.profile?.bundles ?? []));

	/* ------------------------------------------------------------ boot the harness */

	console.log('booting dsh…');
	fixture = await serveFixture();
	const pageUrl = `http://127.0.0.1:${fixture.port}/`;
	env.DSH_BRIDGE_PROBE_URL = pageUrl;

	dshProcess = spawn(dsh, ['--profile', 'live', '--port', '0', '--no-open'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
	const onData = (chunk) => {
		const text = String(chunk);
		logText += text;
		if (DEBUG) process.stdout.write(text);
	};
	dshProcess.stdout.on('data', onData);
	dshProcess.stderr.on('data', onData);

	let baseUrl;
	for (let attempt = 0; attempt < 400 && baseUrl === undefined; attempt += 1) {
		const match = /dsh web: (http:\/\/127\.0\.0\.1:\d+)/u.exec(logText);
		if (match !== null) baseUrl = match[1];
		else await delay(150);
	}
	ok('dsh boots and prints its URL', typeof baseUrl === 'string', baseUrl ?? logText.slice(-300).replace(/\n/gu, ' | '));
	if (baseUrl === undefined) throw new Error('dsh never printed a URL');

	/* Boot failures the plugin could cause surface in the log rather than in a route. */
	const fatal = logText.split('\n').filter((line) => /must declare output|duplicate upgrade route|ERR_MODULE_NOT_FOUND|Cannot find module|UnhandledPromiseRejection|TypeError:/u.test(line));
	ok('the log has no boot failure', fatal.length === 0, fatal.slice(0, 3).join(' | '));
	ok('the log does not mention a missing tool schema', !/must declare output/u.test(logText));

	/* ---------------------------------------------------------------- HTTP routes */

	const status = await (await fetch(`${baseUrl}/api/browser-bridge/status`)).json();
	ok('the status route answers', status !== undefined && typeof status === 'object');
	ok('the status reports protocol 1', status.protocol === 1, String(status.protocol));
	ok('the status names the socket endpoint', status.endpoint === '/api/browser-bridge/socket', String(status.endpoint));
	ok('the pairing url carries the key', typeof status.pairingUrl === 'string' && status.pairingUrl.includes(status.key) && status.pairingUrl.startsWith('ws://'), String(status.pairingUrl));
	ok('the key is long enough', typeof status.key === 'string' && status.key.length >= 16, `${String(status.key).length} chars`);
	ok('no browser is connected yet', Array.isArray(status.sessions) && status.sessions.length === 0, JSON.stringify(status.sessions));
	ok('the status names the screenshot directory', typeof status.shotsDir === 'string' && status.shotsDir.startsWith(home), String(status.shotsDir));
	ok('the status names the default screenshot directory', status.shotsDirDefault === status.shotsDir, String(status.shotsDirDefault));
	ok('no folder is pinned by config', status.shotsDirPinned === false, String(status.shotsDirPinned));

	/* The folder is moved from the panel, over the same route the panel uses. */
	const chosenShots = path.join(home, 'chosen-shots');
	const moved = await fetch(`${baseUrl}/api/browser-bridge/settings`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ shotsDir: chosenShots })
	});
	const movedBody = await moved.json();
	ok('the settings route moves the screenshot folder', moved.status === 200 && movedBody.shotsDir === chosenShots, movedBody.error ?? movedBody.shotsDir);
	ok('the new folder exists on disk', statSync(chosenShots).isDirectory());
	const settingsFile = movedBody.settingsFile;
	ok('the choice is stored next to the key', typeof settingsFile === 'string' && settingsFile.startsWith(home), String(settingsFile));
	ok('the stored choice is the new folder', JSON.parse(readFileSync(settingsFile, 'utf8')).shotsDir === chosenShots);
	ok('the status reports the moved folder', (await (await fetch(`${baseUrl}/api/browser-bridge/status`)).json()).shotsDir === chosenShots);
	const unusable = await fetch(`${baseUrl}/api/browser-bridge/settings`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ shotsDir: path.join(settingsFile, 'below-a-file') })
	});
	ok('a folder below a file is refused', unusable.status === 400, `${unusable.status}: ${(await unusable.text()).slice(0, 120)}`);
	const reset = await (await fetch(`${baseUrl}/api/browser-bridge/settings`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ shotsDir: '' })
	})).json();
	ok('an empty path returns the default folder', reset.shotsDir === status.shotsDir, String(reset.shotsDir));

	const keyFile = status.keyFile;
	ok('the key file sits under DSH_HOME', typeof keyFile === 'string' && keyFile.startsWith(home), String(keyFile));
	const keyOnDisk = JSON.parse(readFileSync(keyFile, 'utf8'));
	ok('the key file holds the same key', keyOnDisk.key === status.key);
	const mode = statSync(keyFile).mode & 0o777;
	ok('the key file is owner-only', mode === 0o600, mode.toString(8));

	/* The panel's three routes must all be live, not just the socket. */
	const panel = await (await fetch(`${baseUrl}/api/browser-bridge/key`, { method: 'POST' })).json();
	ok('the key route rotates the key', typeof panel.key === 'string' && panel.key !== status.key, `${String(panel.key).slice(0, 6)}…`);
	ok('the rotated key reaches the key file', JSON.parse(readFileSync(keyFile, 'utf8')).key === panel.key);
	ok('the status shows the rotated key', (await (await fetch(`${baseUrl}/api/browser-bridge/status`)).json()).key === panel.key);
	let key = panel.key;

	/* ------------------------------------------------------------ the socket fence */

	/** Open a socket and report how the server treated it. */
	const dial = (query) => new Promise((resolve) => {
		const socket = new WebSocket(`ws://127.0.0.1:${new URL(baseUrl).port}/api/browser-bridge/socket${query}`);
		let settled = false;
		const done = (value) => {
			if (settled) return;
			settled = true;
			resolve(value);
		};
		socket.on('unexpected-response', (_request, response) => {
			let body = '';
			response.on('data', (chunk) => { body += String(chunk); });
			response.on('end', () => {
				socket.terminate();
				done({ status: response.statusCode, body });
			});
		});
		socket.on('open', () => done({ status: 101, socket }));
		socket.on('error', (error) => done({ status: 0, body: String(error?.message ?? error) }));
	});

	const wrong = await dial('?key=not-the-key-at-all');
	ok('a wrong key is refused before the handshake', wrong.status === 401, String(wrong.status));
	ok('the refusal explains the fix', typeof wrong.body === 'string' && /key does not match/u.test(wrong.body), String(wrong.body).slice(0, 120));

	const missing = await dial('');
	ok('a missing key is refused too', missing.status === 401, String(missing.status));

	const accepted = await dial(`?key=${encodeURIComponent(key)}`);
	ok('the right key completes the handshake', accepted.status === 101, String(accepted.status));
	if (accepted.socket === undefined) throw new Error('the socket was refused');

	const sessionId = await new Promise((resolve) => {
		let id;
		accepted.socket.on('message', (raw) => {
			const message = JSON.parse(String(raw));
			if (message.type === 'welcome') id = message.sessionId;
		});
		accepted.socket.send(JSON.stringify({
			type: 'hello',
			browser: { name: 'LiveProbeSocket', version: '0.0.1', userAgent: 'probe', platform: 'test' },
			capabilities: ['tabs.list'],
			extensionVersion: '0.0.1'
		}));
		const timer = setInterval(() => {
			if (id !== undefined) {
				clearInterval(timer);
				resolve(id);
			}
		}, 50);
		setTimeout(() => {
			clearInterval(timer);
			resolve(undefined);
		}, 10_000);
	});
	ok('the server welcomes the socket with a session id', typeof sessionId === 'string' && sessionId.length > 0, String(sessionId));

	const listed = await (await fetch(`${baseUrl}/api/browser-bridge/status`)).json();
	ok('the status lists the connected socket', listed.sessions.length === 1 && listed.sessions[0].id === sessionId, JSON.stringify(listed.sessions.map((entry) => entry.id)));
	ok('the status names the browser it reported', listed.sessions[0]?.browser === 'LiveProbeSocket', String(listed.sessions[0]?.browser));

	/* The old key must be dead now, and the live socket must survive its own key. */
	const stale = await dial('?key=' + encodeURIComponent(status.key));
	ok('the previous key is refused after rotation', stale.status === 401, String(stale.status));

	accepted.socket.close();
	await delay(300);

	/* --------------------------------------------------- the real extension, paired */

	console.log('launching the browser with the built extension…');
	const chromeProfile = path.join(tmp, 'chrome');
	chrome = spawn(browser.binary, [
		'--headless=new',
		'--no-sandbox',
		'--disable-gpu',
		'--no-first-run',
		'--no-default-browser-check',
		'--disable-features=Translate,MediaRouter',
		`--user-data-dir=${chromeProfile}`,
		`--load-extension=${BUILD}`,
		`--disable-extensions-except=${BUILD}`,
		'--remote-debugging-port=0',
		'--window-size=1000,800',
		pageUrl
	], { stdio: 'ignore' });

	let devtoolsPort;
	for (let attempt = 0; attempt < 250 && devtoolsPort === undefined; attempt += 1) {
		await delay(200);
		try {
			devtoolsPort = Number((await readFile(path.join(chromeProfile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]);
		} catch {
			// Not written yet.
		}
	}
	ok('the browser exposes a debugging port', Number.isInteger(devtoolsPort) && devtoolsPort > 0, String(devtoolsPort));
	if (devtoolsPort === undefined) throw new Error('the browser never started');

	const extensionId = extensionIdOf(BUILD);
	let loaded = false;
	for (let attempt = 0; attempt < 200 && !loaded; attempt += 1) {
		const targets = await (await fetch(`http://127.0.0.1:${devtoolsPort}/json/list`)).json();
		loaded = targets.some((target) => String(target.url).startsWith(`chrome-extension://${extensionId}/`));
		if (!loaded) await delay(250);
	}
	ok('the built extension is loaded', loaded, extensionId);
	if (!loaded) throw new Error(`the extension ${extensionId} never loaded (${browser.version})`);

	/* Pair it the way a person does: through the extension's own options page.
	 * The page is opened by CDP, so it may still be loading its script: wait for
	 * it to be usable, then retry, because a message sent before the service
	 * worker and the page listener are ready is rejected as "Uncaught". */
	const created = await fetch(`http://127.0.0.1:${devtoolsPort}/json/new?chrome-extension://${extensionId}/options.html`, { method: 'PUT' });
	optionsCdp = await cdpClient((await created.json()).webSocketDebuggerUrl);
	const pageReady = async () => {
		const probe = await optionsCdp.send('Runtime.evaluate', {
			returnByValue: true,
			expression: `document.readyState === 'complete' && typeof chrome !== 'undefined' && Boolean(chrome.runtime?.id)`
		});
		return probe?.result?.value === true;
	};
	for (let attempt = 0; attempt < 60 && !(await pageReady()); attempt += 1) await delay(250);

	const socketUrl = `ws://127.0.0.1:${new URL(baseUrl).port}/api/browser-bridge/socket`;
	let paired;
	for (let attempt = 0; attempt < 40; attempt += 1) {
		paired = await optionsCdp.send('Runtime.evaluate', {
			awaitPromise: true,
			returnByValue: true,
			expression: `chrome.runtime.sendMessage({ type: 'dsh-bridge:save', payload: { url: ${JSON.stringify(socketUrl)}, key: ${JSON.stringify(key)} } })
				.then((saved) => chrome.runtime.sendMessage({ type: 'dsh-bridge:connect' }).then((connected) => JSON.stringify({ saved, connected })))`
		});
		if (typeof paired?.result?.value === 'string' && paired.result.value.includes('"connected"')) break;
		if (process.env.LIVE_DEBUG) console.log(`pairing attempt ${attempt + 1}: ${String(paired?.result?.value ?? paired?.exceptionDetails?.text)}`);
		await delay(250);
	}
	ok('the options page saves and connects', typeof paired?.result?.value === 'string' && paired.result.value.includes('"connected"'), String(paired?.result?.value ?? paired?.exceptionDetails?.text));

	let connected;
	for (let attempt = 0; attempt < 240 && connected === undefined; attempt += 1) {
		const current = await (await fetch(`${baseUrl}/api/browser-bridge/status`)).json();
		connected = current.sessions.find((entry) => entry.browser !== 'LiveProbeSocket' && entry.ready === true);
		if (connected === undefined) await delay(250);
	}
	ok('the real extension reaches the real dsh', connected !== undefined, JSON.stringify((await (await fetch(`${baseUrl}/api/browser-bridge/status`)).json()).sessions.map((entry) => `${entry.browser} ready=${entry.ready}`)));
	if (connected === undefined) {
		/* Ask the extension itself before giving up: its own state and last error
		 * are the only evidence that separates "the socket never opened" from
		 * "the socket opened and something closed it". */
		const own = await optionsCdp?.send('Runtime.evaluate', {
			awaitPromise: true,
			returnByValue: true,
			expression: `chrome.runtime.sendMessage({ type: 'dsh-bridge:status' }).then((s) => JSON.stringify(s))`
		});
		console.log('extension says:', String(own?.result?.value ?? own?.exceptionDetails?.text));
		throw new Error('the extension never paired with dsh');
	}
	ok('the extension names its browser', typeof connected.browser === 'string' && connected.browser.length > 0, String(connected.browser));
	ok('the extension reports an extension version', typeof connected.extensionVersion === 'string' && connected.extensionVersion.length > 0, String(connected.extensionVersion));

	/* --------------------------------------------------- the tools, inside dsh */

	console.log('letting the probe call the browser_* tools inside dsh…');
	await writeFile(probeGo, 'go');

	let probe;
	for (let attempt = 0; attempt < 600; attempt += 1) {
		try {
			probe = JSON.parse(await readFile(probeOut, 'utf8'));
		} catch {
			// Not written yet.
		}
		if (probe?.done === true) break;
		if (dshProcess.exitCode !== null) break;
		await delay(250);
	}
	ok('the probe finished inside dsh', probe?.done === true, probe === undefined ? 'no probe output' : `done=${String(probe.done)} timedOut=${String(probe.timedOut)}`);
	ok('the probe did not crash', typeof probe?.fatal !== 'string', String(probe?.fatal ?? '').slice(0, 400));

	const byLabel = new Map((probe?.results ?? []).map((entry) => [entry.label, entry]));
	const failedCalls = (probe?.results ?? []).filter((entry) => entry.ok !== true);
	ok('every browser_* call the probe made succeeded', failedCalls.length === 0,
		failedCalls.map((entry) => `${entry.label}: ${String(entry.error ?? '').slice(0, 160)}`).join(' | '));

	const statusText = byLabel.get('status')?.text ?? '';
	ok('browser_status sees the real browser', /1 browser connected/u.test(statusText) && /Working:/u.test(statusText), statusText.slice(0, 200));
	ok('browser_status lists the fixture tab', statusText.includes(`127.0.0.1:${fixture.port}`), statusText.slice(0, 200));

	const readText = byLabel.get('read')?.text ?? '';
	ok('browser_read returns the page as markdown', readText.includes('Fixture heading') && readText.includes('Second page'), readText.slice(0, 160));

	const snapshotText = byLabel.get('snapshot')?.text ?? '';
	ok('browser_snapshot finds the form controls', /Query/u.test(snapshotText) && /Search/u.test(snapshotText), snapshotText.slice(0, 200));

	ok('browser_act fills a field', (byLabel.get('fill')?.text ?? '').length > 0, (byLabel.get('fill')?.text ?? '').slice(0, 160));
	ok('browser_act submits the form', (byLabel.get('submit')?.text ?? '').length > 0, (byLabel.get('submit')?.text ?? '').slice(0, 160));
	ok('browser_wait sees the navigation', /Done/u.test(byLabel.get('wait')?.text ?? ''), (byLabel.get('wait')?.text ?? '').slice(0, 160));

	const evalText = byLabel.get('eval')?.text ?? '';
	ok('browser_eval runs in the page', evalText.includes('Done'), evalText.slice(0, 160));

	const shot = byLabel.get('shot');
	ok('browser_screenshot answers', shot?.ok === true, String(shot?.error ?? ''));
	ok('browser_screenshot writes a png', typeof shot?.path === 'string' && shot.path.endsWith('.png') && existsSync(shot.path), String(shot?.path));
	if (typeof shot?.path === 'string' && existsSync(shot.path)) {
		const bytes = readFileSync(shot.path);
		ok('the png has png magic bytes', bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47, bytes.subarray(0, 4).toString('hex'));
		ok('the png is not empty', bytes.length > 1000, `${bytes.length} bytes`);
	}

	ok('browser_history answers', (byLabel.get('history')?.text ?? '').length > 0, (byLabel.get('history')?.text ?? '').slice(0, 160));
	const historyText = `${byLabel.get('history')?.text ?? ''}\n${byLabel.get('history-retry')?.text ?? ''}`;
	ok('browser_history shows the fixture visit', historyText.includes('127.0.0.1'), historyText.slice(0, 200));
	ok('browser_bookmarks answers', (byLabel.get('bookmarks')?.text ?? '').length > 0, (byLabel.get('bookmarks')?.text ?? '').slice(0, 160));

	const cdpText = byLabel.get('cdp')?.text ?? '';
	ok('browser_cdp evaluates through the debugger', cdpText.includes('42'), cdpText.slice(0, 200));
	ok('browser_console answers', byLabel.get('console')?.ok === true, String(byLabel.get('console')?.error ?? ''));
	ok('browser_tabs closed answers', byLabel.get('closed')?.ok === true, String(byLabel.get('closed')?.error ?? ''));

	/* The plugin must not have broken anything else on the way. */
	const after = logText.split('\n').filter((line) => /must declare output|duplicate upgrade route|UnhandledPromiseRejection|TypeError:/u.test(line));
	ok('nothing failed in the log during the run', after.length === 0, after.slice(0, 3).join(' | '));
	ok('dsh is still running', dshProcess.exitCode === null, `exit code ${String(dshProcess.exitCode)}`);
} catch (error) {
	ok('the live check ran to the end', false, String(error?.stack ?? error).split('\n').slice(0, 6).join(' | '));
} finally {
	if (DEBUG && logText !== '') {
		console.log('--- dsh log tail ---');
		console.log(logText.split('\n').slice(-25).join('\n'));
	}
	await writeFile(logFile, logText).catch(() => {});
	try { optionsCdp?.close(); } catch { /* already gone */ }
	try { chrome?.kill('SIGKILL'); } catch { /* already gone */ }
	try { dshProcess?.kill('SIGTERM'); } catch { /* already gone */ }
	await delay(500);
	try { dshProcess?.kill('SIGKILL'); } catch { /* already gone */ }
	try { fixture?.server.close(); } catch { /* already closed */ }
	await rm(tmp, { recursive: true, force: true }).catch(() => {});

	console.log(`\n${pass} passed, ${fail} failed`);
	process.exit(fail === 0 ? 0 : 1);
}
