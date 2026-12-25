/**
 * Host checks for `dsh-browser-bridge`.
 *
 * The point is the wire, not the browser: a mock extension speaks the same
 * protocol a real one does (hello → welcome → request/result), over a real
 * websocket, through the plugin's real upgrade route. If this passes, the
 * extension's contract is verified from the DSH side.
 *
 * Run: `node scripts/host-test.mjs`
 */

import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { WebSocket } from 'ws';
import { apply, AUTH_FAILED_MESSAGE, DEFAULT_ENDPOINT, KEY_PATH, SETTINGS_PATH, STATUS_PATH } from '../lib/index.js';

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

/**
 * Import the real `@deepseek-ai/dsh-tools` that belongs to the installed `dsh`,
 * so the schema check uses production validation instead of a local imitation.
 * Returns `undefined` when the install cannot be found (the check then skips).
 */
async function loadRealToolValidator() {
	const candidates = [];
	if (process.env.DSH_TOOLS_PATH) candidates.push(process.env.DSH_TOOLS_PATH);
	try {
		const bin = execFileSync('which', ['dsh'], { encoding: 'utf8' }).trim();
		if (bin !== '') {
			const real = await realpath(bin);
			candidates.push(path.join(path.dirname(real), '..', '..', 'dsh-tools', 'lib', 'index.js'));
		}
	} catch {
		/* no dsh on PATH: the check is optional */
	}
	for (const candidate of candidates) {
		try {
			return await import(pathToFileURL(candidate).href);
		} catch {
			/* try the next candidate */
		}
	}
	return undefined;
}

/** Run a validator and turn its rejection into a short message. */
function schemaProblem(run) {
	try {
		run();
		return '';
	} catch (error) {
		return String(error?.message ?? error);
	}
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A 1x1 transparent PNG, so the screenshot path has real bytes to write. */
const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

/**
 * A host context that records routes and tool definitions instead of serving
 * them. `llm` and `attachments` are deliberately absent: the degraded
 * screenshot path is part of what this test proves.
 */
function fakeContext() {
	const httpRoutes = new Map();
	const upgradeRoutes = new Map();
	const tools = new Map();
	const disposers = [];
	const hooks = new Map();
	const ctx = {
		logger: { info() {}, warn() {}, debug() {}, error() {} },
		on(name, listener, options) {
			const hook = { callback: listener };
			const list = hooks.get(name) ?? [];
			if (options?.prepend) list.unshift(hook);
			else list.push(hook);
			hooks.set(name, list);
			return () => {
				const index = list.indexOf(hook);
				if (index >= 0) list.splice(index, 1);
				return index >= 0;
			};
		},
		webServer: {
			host: '127.0.0.1',
			protocol: 'http:',
			register(route) {
				httpRoutes.set(`${route.kind}:${route.path}`, route);
				return () => httpRoutes.delete(`${route.kind}:${route.path}`);
			},
			registerUpgrade(route) {
				upgradeRoutes.set(route.path, route);
				return () => upgradeRoutes.delete(route.path);
			}
		},
		effect(run, label) {
			const dispose = run();
			disposers.push({ label, dispose });
			return () => dispose?.();
		},
		inject(names, callback) {
			if (names.includes('tools')) {
				callback({
					tools: {
						register(definition) {
							if (tools.has(definition.name)) throw new Error(`duplicate tool ${definition.name}`);
							tools.set(definition.name, definition);
						}
					}
				});
			}
			// llm / attachments: not mounted.
		},
		get() {
			return undefined;
		}
	};
	return { ctx, httpRoutes, upgradeRoutes, tools, disposers, hooks };
}

/**
 * The DSH authorization dispatch (`webServer.authorize`): the first hook that
 * returns a decision wins, then the route policy decides — or, as with no hook,
 * the DSH client-connection fence refuses a foreign Origin with 403.
 */
function authorize(hooks) {
	return (request, policy) => {
		for (const hook of hooks.get('webserver/authorize') ?? []) {
			const decision = hook.callback(request, policy);
			if (decision !== undefined && decision !== null && decision !== false) return decision;
		}
		return policy === 'anonymous' ? { kind: 'allow' } : { kind: 'deny', status: 503 };
	};
}

/** Serve the plugin's routes over a real socket. */
async function serve(httpRoutes, upgradeRoutes, decide) {
	const server = createServer((req, res) => {
		const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
		const route = httpRoutes.get(`exact:${pathname}`);
		if (route === undefined) {
			res.writeHead(404, { 'content-type': 'text/plain' });
			res.end('no route');
			return;
		}
		route.handler(req, res);
	});
	server.on('upgrade', (req, socket, head) => {
		const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
		const route = upgradeRoutes.get(pathname);
		if (route === undefined) {
			socket.destroy();
			return;
		}
		const admission = decide({
			headers: req.headers,
			method: req.method,
			url: new URL(req.url ?? '/', 'http://x'),
			transport: 'upgrade'
		}, route.auth ?? 'required');
		if (admission.kind === 'deny') {
			const reason = { 401: 'Unauthorized', 403: 'Forbidden', 503: 'Service Unavailable' }[admission.status];
			socket.end(`HTTP/1.1 ${admission.status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
			return;
		}
		route.handler(req, socket, head);
	});
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	const { port } = server.address();
	return { server, port };
}

/**
 * The extension stand-in: same messages, canned answers.
 *
 * `answers` maps a wire method to a function of its params, so a test can assert
 * that the host sends the params it promised to send.
 */
function mockExtension(url, answers) {
	const socket = new WebSocket(url);
	const seen = [];
	const waiters = new Map();
	let welcome;
	let hello;

	socket.on('open', () => {
		hello = {
			type: 'hello',
			browser: { name: 'Mock Chrome', version: '131.0', userAgent: 'mock', platform: 'linux' },
			capabilities: Object.keys(answers),
			extensionVersion: '0.1.0'
		};
		socket.send(JSON.stringify(hello));
	});

	socket.on('message', (raw) => {
		const message = JSON.parse(String(raw));
		seen.push(message);
		if (message.type === 'welcome') {
			welcome = message;
			return;
		}
		if (message.type === 'request') {
			const handler = answers[message.method];
			if (handler === undefined) {
				socket.send(JSON.stringify({
					type: 'result',
					id: message.id,
					ok: false,
					error: { message: `mock: no handler for ${message.method}`, code: 'unknown-method' }
				}));
				return;
			}
			try {
				const result = handler(message.params ?? {});
				socket.send(JSON.stringify({ type: 'result', id: message.id, ok: true, result }));
			} catch (error) {
				socket.send(JSON.stringify({
					type: 'result',
					id: message.id,
					ok: false,
					error: { message: String(error?.message ?? error), code: error?.code ?? 'failed' }
				}));
			}
			return;
		}
		waiters.get(message.type)?.(message);
	});

	return {
		socket,
		seen,
		welcomeOf: async () => {
			for (let attempt = 0; attempt < 50 && welcome === undefined; attempt += 1) await delay(20);
			return welcome;
		},
		requests: () => seen.filter((message) => message.type === 'request'),
		helloOf: () => hello,
		close: () => socket.close()
	};
}

/* ------------------------------------------------------------------ setup */

const dir = await mkdtemp(path.join(tmpdir(), 'dsh-bridge-'));
const keyFile = path.join(dir, 'browser-bridge.json');
const shotsDir = path.join(dir, 'shots');
const { ctx, httpRoutes, upgradeRoutes, tools, disposers, hooks } = fakeContext();

/*
 * Stand-in for the DSH client-connection fence, registered before the plugin
 * the way DSH mounts it: any request whose Origin is not the listener's own
 * authority is refused with 403. The bridge hook must be prepended to let the
 * extension's chrome-extension:// handshake through, and only that one.
 */
ctx.on('webserver/authorize', (request) => {
	const origin = request.headers.origin;
	const host = request.headers.host ?? '';
	if (origin !== undefined && origin !== `http://${host}`) return { kind: 'deny', status: 403 };
	return { kind: 'allow' };
});

await apply(ctx, { keyFile, shotsDir });
const { server, port } = await serve(httpRoutes, upgradeRoutes, authorize(hooks));

const statusRoute = httpRoutes.get(`exact:${STATUS_PATH}`);
const keyRoute = httpRoutes.get(`exact:${KEY_PATH}`);
ok('status route is registered', statusRoute !== undefined);
ok('key route is registered', keyRoute !== undefined);
ok('upgrade route is registered', upgradeRoutes.has(DEFAULT_ENDPOINT));

/** One HTTP call against a test server. */
async function httpOn(portNumber, method, pathname, body) {
	const response = await fetch(`http://127.0.0.1:${portNumber}${pathname}`, {
		method,
		headers: body === undefined ? {} : { 'content-type': 'application/json' },
		body: body === undefined ? undefined : JSON.stringify(body)
	});
	const text = await response.text();
	let json;
	try {
		json = JSON.parse(text);
	} catch {
		json = undefined;
	}
	return { status: response.status, text, json };
}

/** One HTTP call against the main test server. */
function http(method, pathname, body) {
	return httpOn(port, method, pathname, body);
}

const status = await http('GET', STATUS_PATH);
ok('status answers 200', status.status === 200, status.text);
ok('status reports protocol 1', status.json?.protocol === 1);
ok('status carries a pairing key', typeof status.json?.key === 'string' && status.json.key.length >= 16);
ok('status pairing url contains the key', String(status.json?.pairingUrl).includes(`key=${encodeURIComponent(status.json?.key ?? '')}`));
ok('status lists no sessions yet', Array.isArray(status.json?.sessions) && status.json.sessions.length === 0);
ok('status reports the shots dir', status.json?.shotsDir === shotsDir, status.json?.shotsDir);
ok('the key file was written', (await stat(keyFile)).isFile());

const keyOnDisk = JSON.parse(await readFile(keyFile, 'utf8')).key;
ok('the key file holds the same key', keyOnDisk === status.json?.key);

/* ------------------------------------------- extension-origin handshake */

const extensionOrigin = 'chrome-extension://bddpijiejnjlokgbldiajnefkjcdbdih';

/** Try one WebSocket handshake carrying `headers`; resolves to its HTTP status or 101. */
function handshake(headers, key = status.json?.key ?? '') {
	return new Promise((resolve) => {
		const socket = new WebSocket(`ws://127.0.0.1:${port}${DEFAULT_ENDPOINT}?key=${encodeURIComponent(key)}`, { headers });
		socket.on('open', () => {
			socket.close();
			resolve(101);
		});
		socket.on('unexpected-response', (request, response) => resolve(response.statusCode));
		socket.on('error', () => resolve(0));
	});
}

ok('the extension Origin with the key is admitted', (await handshake({ origin: extensionOrigin })) === 101);
ok('a web-page Origin with the key is still refused', (await handshake({ origin: 'https://example.test' })) === 403);
ok('the extension Origin with a wrong key is refused', (await handshake({ origin: extensionOrigin }, 'wrong-key')) === 403);
ok('a foreign Host is refused even with the extension Origin', await new Promise((resolve) => {
	const socket = new WebSocket(`ws://127.0.0.1:${port}${DEFAULT_ENDPOINT}?key=${encodeURIComponent(status.json?.key ?? '')}`, {
		headers: { origin: extensionOrigin, host: 'evil.example' }
	});
	socket.on('open', () => {
		socket.close();
		resolve(false);
	});
	socket.on('unexpected-response', (request, response) => resolve(response.statusCode === 403));
	socket.on('error', () => resolve(false));
}));

/* --------------------------------------------------------------- the tools */

const expectedTools = [
	'browser_status', 'browser_tabs', 'browser_history', 'browser_bookmarks', 'browser_read',
	'browser_snapshot', 'browser_query', 'browser_act', 'browser_wait', 'browser_eval',
	'browser_cdp', 'browser_console', 'browser_screenshot'
];
for (const name of expectedTools) {
	ok(`tool ${name} is registered`, tools.has(name));
}

for (const [name, definition] of tools) {
	ok(`${name}: parameters are an object schema`, definition.parameters?.type === 'object', name);
	ok(`${name}: output has a schema and a render`, typeof definition.output?.schema === 'object' && typeof definition.output?.render === 'function', name);
	ok(`${name}: has a description`, typeof definition.description === 'string' && definition.description.length > 40, name);
	const rendered = definition.output.render({}, { summary: 'probe' });
	ok(`${name}: renders one text block`, Array.isArray(rendered) && rendered[0]?.type === 'text' && rendered[0].text === 'probe', name);
}

/*
 * The fake context above cannot prove that DSH itself accepts these schemas:
 * the real registry calls `assertSupportedJsonSchema` on every output schema
 * and rejects the whole plugin on the first unsupported node. So when the
 * `dsh` install is reachable, run the real validator over the real
 * definitions.
 */
const validator = await loadRealToolValidator();
if (validator === undefined) {
	console.log('note: @deepseek-ai/dsh-tools is not reachable from here, so the real schema validator was skipped');
} else {
	for (const [name, definition] of tools) {
		const outputProblem = schemaProblem(() => validator.assertSupportedJsonSchema(definition.output.schema));
		ok(`${name}: output schema is accepted by DSH`, outputProblem === '', outputProblem);
		const parameterProblem = schemaProblem(() => validator.assertSupportedJsonSchema(definition.parameters));
		ok(`${name}: parameter schema is accepted by DSH`, parameterProblem === '', parameterProblem);
	}
}

const tabsTool = tools.get('browser_tabs');
ok('browser_tabs has an action enum', Array.isArray(tabsTool.parameters.properties.action.enum));

/* ------------------------------------------------------ pairing refusal */

const refused = await new Promise((resolve) => {
	const socket = new WebSocket(`ws://127.0.0.1:${port}${DEFAULT_ENDPOINT}?key=wrong-key-entirely`);
	socket.on('unexpected-response', (request, response) => {
		const chunks = [];
		response.on('data', (chunk) => chunks.push(chunk));
		response.on('end', () => resolve({ status: response.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
	});
	socket.on('open', () => resolve({ status: 101, text: 'the socket opened, which it must not' }));
	socket.on('error', () => resolve({ status: 0, text: 'socket error' }));
});
ok('a wrong key is refused before the handshake', refused.status === 401, String(refused.status));
ok('the refusal explains what to do', refused.text.trim() === AUTH_FAILED_MESSAGE, JSON.stringify(refused.text));

const noKey = await new Promise((resolve) => {
	const socket = new WebSocket(`ws://127.0.0.1:${port}${DEFAULT_ENDPOINT}`);
	socket.on('unexpected-response', (request, response) => resolve(response.statusCode));
	socket.on('open', () => resolve(101));
	socket.on('error', () => resolve(0));
});
ok('a missing key is refused too', noKey === 401, String(noKey));

/* -------------------------------------------------------- live conversation */

const answers = {
	'tabs.list': () => ({
		tabs: [
			{ id: 7, windowId: 1, index: 0, active: true, pinned: false, status: 'complete', title: 'Example Domain', url: 'https://example.com/' },
			{ id: 9, windowId: 1, index: 1, active: false, pinned: true, status: 'complete', title: 'Docs', url: 'https://example.com/docs' }
		],
		windows: [{ id: 1, type: 'normal', focused: true, incognito: false, tabs: 2, title: 'Example Domain' }],
		total: 2,
		truncated: false
	}),
	'tabs.open': (params) => ({
		tabs: [{ id: 11, windowId: 1, index: 2, active: params.active === true, pinned: false, status: 'loading', title: '', url: `https://${params.url ?? 'about:newtab'}/` }]
	}),
	'history.search': () => ({
		items: [{ url: 'https://example.com/', title: 'Example Domain', lastVisitTime: 1_700_000_000_000, visitCount: 3 }]
	}),
	'bookmarks.tree': () => ({
		tree: [{ id: '1', title: 'Bookmarks bar', children: [{ id: '5', title: 'Example', url: 'https://example.com/' }] }]
	}),
	'page.read': () => ({ title: 'Example Domain', url: 'https://example.com/', text: '# Example Domain\n\nThis domain is for use in examples.', chars: 52, truncated: false }),
	'eval.run': () => ({ ok: true, type: 'string', value: 'hello from the page', logs: ['LOG 1'], title: 'Example Domain', url: 'https://example.com/' }),
	'shot.capture': () => ({
		dataUrl: TINY_PNG,
		format: 'png',
		mediaType: 'image/png',
		bytes: 68,
		width: 1,
		height: 1,
		tabId: 7,
		title: 'Example Domain',
		url: 'https://example.com/',
		fullPage: false,
		segments: 1,
		truncated: false
	})
};

const extension = mockExtension(`ws://127.0.0.1:${port}${DEFAULT_ENDPOINT}?key=${encodeURIComponent(status.json?.key ?? '')}`, answers);
const welcome = await extension.welcomeOf();
ok('the server welcomes the extension', welcome?.type === 'welcome', JSON.stringify(welcome));
ok('the welcome carries protocol 1', welcome?.protocol === 1);
ok('the welcome names the session', typeof welcome?.sessionId === 'string' && welcome.sessionId.length > 0);
ok('the hello advertised capabilities', Array.isArray(extension.helloOf()?.capabilities) && extension.helloOf().capabilities.length > 0, JSON.stringify(extension.helloOf()));

const connected = await http('GET', STATUS_PATH);
ok('status now lists one browser', connected.json?.sessions?.length === 1, JSON.stringify(connected.json?.sessions));
ok('status names the browser', String(connected.json?.sessions?.[0]?.browser).includes('Mock Chrome'));

const exec = { agent: { id: 'agent-1' } };

/* status + probe */
const statusResult = await tools.get('browser_status').execute({}, exec);
ok('browser_status probes the browser', /Working: 1 window/u.test(statusResult.summary), statusResult.summary);
ok('browser_status names the active tab', statusResult.summary.includes('Example Domain'), statusResult.summary);
ok('the probe asked for active tabs only', extension.requests().some((request) => request.method === 'tabs.list' && request.params?.activeOnly === true));

/* tabs */
const list = await tools.get('browser_tabs').execute({ action: 'list' }, exec);
ok('browser_tabs lists both tabs', list.summary.includes('Example Domain') && list.summary.includes('Docs'), list.summary);
ok('browser_tabs marks the active one', /(active|→|current)/u.test(list.summary), list.summary);
ok('tabs.list was called without sessionId', extension.requests().every((request) => request.params?.sessionId === undefined));

const opened = await tools.get('browser_tabs').execute({ action: 'open', url: 'example.com', active: false }, exec);
ok('browser_tabs open forwards the url', extension.requests().some((request) => request.method === 'tabs.open' && request.params?.url === 'example.com'));
ok('browser_tabs open returns a summary', typeof opened.summary === 'string' && opened.summary.length > 0);

/* history + bookmarks */
const history = await tools.get('browser_history').execute({ action: 'search', text: 'example' }, exec);
ok('browser_history prints the hit', history.summary.includes('example.com'), history.summary);
const bookmarks = await tools.get('browser_bookmarks').execute({ action: 'tree' }, exec);
ok('browser_bookmarks prints the tree', bookmarks.summary.includes('Bookmarks bar') && bookmarks.summary.includes('Example'), bookmarks.summary);

/* page */
const read = await tools.get('browser_read').execute({ format: 'markdown' }, exec);
ok('browser_read prints the page text', read.summary.includes('This domain is for use in examples.'), read.summary);
const evaluated = await tools.get('browser_eval').execute({ code: 'document.title' }, exec);
ok('browser_eval prints the value', evaluated.summary.includes('hello from the page'), evaluated.summary);
ok('browser_eval forwards the code verbatim', extension.requests().some((request) => request.method === 'eval.run' && request.params?.code === 'document.title'));

/* screenshot, with no attachment store mounted */
const shot = await tools.get('browser_screenshot').execute({}, exec);
ok('browser_screenshot writes a file', typeof shot.path === 'string' && shot.path.startsWith(shotsDir), shot.path);
ok('the screenshot file exists', (await stat(shot.path)).size > 0);
ok('the screenshot file is a png', (await readFile(shot.path)).subarray(1, 4).toString('ascii') === 'PNG');
ok('the summary says the image is on disk only', /disk only|not attached/u.test(shot.summary), shot.summary);
ok('no image block without an attachment store', shot.image === undefined);
const renderedShot = tools.get('browser_screenshot').output.render({}, shot);
ok('the screenshot tool renders text only in this case', renderedShot.length === 1 && renderedShot[0].type === 'text');

/* ------------------------------------------------ the screenshot folder */

ok('settings route is registered', httpRoutes.has(`exact:${SETTINGS_PATH}`));
ok('status reports the default folder', typeof status.json?.shotsDirDefault === 'string' && status.json.shotsDirDefault.endsWith(path.join('browser-shots')), status.json?.shotsDirDefault);
ok('status says a config folder is pinned', status.json?.shotsDirPinned === true);
ok('status names the settings file', typeof status.json?.settingsFile === 'string');

const pinnedChange = await http('POST', SETTINGS_PATH, { shotsDir: path.join(dir, 'other') });
ok('a pinned folder refuses changes', pinnedChange.status === 409, pinnedChange.text);
ok('the refusal names the config key', /config\.shotsDir/u.test(pinnedChange.text), pinnedChange.text);
ok('the pinned folder did not move', (await http('GET', STATUS_PATH)).json?.shotsDir === shotsDir);

// A second instance with nothing pinned, so the panel route itself is exercised:
// over a real socket, with a mock extension, ending in a real file on disk.
process.env.DSH_HOME = path.join(dir, 'home');
const second = fakeContext();
await apply(second.ctx, { keyFile: path.join(dir, 'second-key.json') });
const secondServer = await serve(second.httpRoutes, second.upgradeRoutes, authorize(second.hooks));
const secondStatus = await httpOn(secondServer.port, 'GET', STATUS_PATH);
const defaultShots = secondStatus.json?.shotsDir;
ok('an unpinned instance starts on the default folder', secondStatus.json?.shotsDirPinned === false && defaultShots === secondStatus.json?.shotsDirDefault, String(defaultShots));
ok('the default folder lives under DSH_HOME', String(defaultShots).startsWith(path.join(dir, 'home')), String(defaultShots));

const secondExtension = mockExtension(`ws://127.0.0.1:${secondServer.port}${DEFAULT_ENDPOINT}?key=${encodeURIComponent(secondStatus.json?.key ?? '')}`, answers);
await secondExtension.welcomeOf();
ok('the second instance has its own browser', secondExtension.socket.readyState === WebSocket.OPEN);

ok('a GET on settings is refused', (await httpOn(secondServer.port, 'GET', SETTINGS_PATH)).status === 405);
ok('a non-string folder is refused', (await httpOn(secondServer.port, 'POST', SETTINGS_PATH, { shotsDir: 42 })).status === 400);

const blocker = path.join(dir, 'blocker');
await writeFile(blocker, 'not a directory');
const unusable = await httpOn(secondServer.port, 'POST', SETTINGS_PATH, { shotsDir: path.join(blocker, 'below') });
ok('an unusable folder is refused', unusable.status === 400, unusable.text);
ok('the refusal says why', /not usable/u.test(unusable.text), unusable.text);

const chosenShots = path.join(dir, 'chosen-shots');
const changed = await httpOn(secondServer.port, 'POST', SETTINGS_PATH, { shotsDir: chosenShots });
ok('the panel can move the folder', changed.status === 200 && changed.json?.shotsDir === chosenShots, changed.text);
ok('the choice is stored', JSON.parse(await readFile(path.join(dir, 'home', 'browser-bridge-settings.json'), 'utf8')).shotsDir === chosenShots);

const secondShot = await second.tools.get('browser_screenshot').execute({}, exec);
ok('a new capture lands in the chosen folder', typeof secondShot.path === 'string' && path.dirname(secondShot.path) === chosenShots, secondShot.path);
ok('the capture is really on disk', typeof secondShot.path === 'string' && (await stat(secondShot.path)).size > 0);

const restored = await httpOn(secondServer.port, 'POST', SETTINGS_PATH, { shotsDir: '' });
ok('an empty value goes back to the default', restored.json?.shotsDir === defaultShots, restored.text);
ok('the reset is stored as empty', JSON.parse(await readFile(path.join(dir, 'home', 'browser-bridge-settings.json'), 'utf8')).shotsDir === '');

secondExtension.close();
await new Promise((resolve) => secondServer.server.close(resolve));

/* ------------------------------------------------------------- failures */

const unknownSession = await tools.get('browser_tabs').execute({ action: 'list', sessionId: 'nope' }, exec).then(
	(value) => ({ value }),
	(error) => ({ error })
);
ok('an unknown sessionId fails loudly', unknownSession.error !== undefined, JSON.stringify(unknownSession.value));
ok('the failure is written for a model', /browser/iu.test(String(unknownSession.error?.message)), String(unknownSession.error?.message));

const unknownAction = await tools.get('browser_tabs').execute({ action: 'teleport' }, exec).then(
	(value) => ({ value }),
	(error) => ({ error })
);
ok('an unknown action is rejected', unknownAction.error !== undefined || /unknown|teleport/iu.test(unknownAction.value?.summary ?? ''));

/* a method the extension does not implement */
const notImplemented = await tools.get('browser_console').execute({}, exec).then(
	(value) => ({ value }),
	(error) => ({ error })
);
ok('a missing extension handler surfaces as an error', notImplemented.error !== undefined, JSON.stringify(notImplemented.value));

/* ---------------------------------------------------------- key rotation */

const before = status.json?.key;
const rotated = await http('POST', KEY_PATH, {});
ok('rotation answers 200', rotated.status === 200, rotated.text);
ok('rotation returns a new key', rotated.json?.key !== before);
ok('rotation persists the new key', JSON.parse(await readFile(keyFile, 'utf8')).key === rotated.json?.key);

const closed = await new Promise((resolve) => {
	if (extension.socket.readyState === WebSocket.CLOSED) {
		resolve({ code: extension.socket._closeCode ?? 0 });
		return;
	}
	extension.socket.on('close', (code) => resolve({ code }));
});
ok('rotation drops the live extension', closed.code === 4003, JSON.stringify(closed));

const staleKey = await new Promise((resolve) => {
	const socket = new WebSocket(`ws://127.0.0.1:${port}${DEFAULT_ENDPOINT}?key=${encodeURIComponent(before ?? '')}`);
	socket.on('unexpected-response', (request, response) => resolve(response.statusCode));
	socket.on('open', () => resolve(101));
	socket.on('error', () => resolve(0));
});
ok('the old key stops working', staleKey === 401, String(staleKey));

/* ------------------------------------------------------------- teardown */

for (const { dispose } of disposers.reverse()) {
	try {
		dispose?.();
	} catch {
		// Disposal of a fake route is not what this test is about.
	}
}
await new Promise((resolve) => server.close(resolve));
await rm(dir, { recursive: true, force: true });

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
