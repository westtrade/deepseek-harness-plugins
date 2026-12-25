/**
 * Browser bridge: a DSH chat drives the browser the person actually uses.
 *
 * The pieces:
 * - `bridge.js` owns the WebSocket each extension opens and multiplexes
 *   requests over it;
 * - `tools.js` is the model-facing surface (status, tabs, history, bookmarks,
 *   read, snapshot, query, act, wait, eval, cdp, console, screenshot);
 * - `screenshots.js` turns a captured `data:` URL into a file plus, when the
 *   calling route accepts images, a real image block.
 *
 * The host half also serves the small API the settings panel needs: the pairing
 * key, the endpoint, and which browsers are connected.
 */
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const REV = new URL(import.meta.url).search;

// Submodules load through the plugin's own revision query, so bumping `?rev=`
// in the profile reloads the whole graph instead of just this file.
const { Bridge, AUTH_FAILED_MESSAGE, PROTOCOL_VERSION } = await import('./bridge.js' + REV);
const { createTools } = await import('./tools.js' + REV);
const { toParameterSchema } = await import('./tool-schema.js' + REV);
const { checkDirectory, defaultShotsDirectory, dshHome, readSettings, settingsFile, shotsDirectory, writeSettings } = await import('./screenshots.js' + REV);

/** Plugin id. */
export const name = 'browser-bridge';

/** Services this plugin cannot work without. */
export const inject = ['webServer'];

/** Where the extension's socket is accepted. */
export const DEFAULT_ENDPOINT = '/api/browser-bridge/socket';

/** The panel's read endpoint. */
export const STATUS_PATH = '/api/browser-bridge/status';

/** The panel's pairing-key rotation endpoint. */
export const KEY_PATH = '/api/browser-bridge/key';

/** The panel's screenshot-folder endpoint. */
export const SETTINGS_PATH = '/api/browser-bridge/settings';

/** The pairing key file, when the caller does not say otherwise. */
function defaultKeyFile() {
	return path.join(dshHome(), 'browser-bridge.json');
}

/** Expand a leading `~` so a person can type a familiar path. */
function expandHome(input) {
	const home = process.env.HOME ?? process.env.USERPROFILE ?? '';
	if (home === '') return input;
	if (input === '~') return home;
	if (input.startsWith('~/') || input.startsWith('~\\')) return path.join(home, input.slice(2));
	return input;
}

/** A positive integer from config, or the fallback. */
function positive(value, fallback) {
	return Number.isInteger(value) && value > 0 ? value : fallback;
}

/** Write one JSON response. */
function sendJson(res, status, payload) {
	const body = JSON.stringify(payload);
	res.writeHead(status, {
		'content-type': 'application/json; charset=utf-8',
		'content-length': Buffer.byteLength(body),
		'cache-control': 'no-store'
	});
	res.end(body);
}

/** Read a JSON request body. */
async function readJson(req) {
	const chunks = [];
	let size = 0;
	for await (const chunk of req) {
		size += chunk.length;
		if (size > 64 * 1024) throw Object.assign(new Error('request body is too large'), { status: 413 });
		chunks.push(chunk);
	}
	const raw = Buffer.concat(chunks).toString('utf8').trim();
	if (raw === '') return {};
	try {
		const parsed = JSON.parse(raw);
		return parsed !== null && typeof parsed === 'object' ? parsed : {};
	} catch {
		throw Object.assign(new Error('request body is not JSON'), { status: 400 });
	}
}

/** A fresh pairing key: 32 URL-safe characters, which is 192 bits of entropy. */
function newKey() {
	return randomBytes(24).toString('base64url');
}

/** The origins a browser extension sends on its own WebSocket handshake. */
const EXTENSION_ORIGIN = /^(?:chrome|moz|safari-web)-extension:\/\/[A-Za-z0-9_.-]+$/;

/** Read one header from either a Fetch `Headers` or Node's header record. */
function headerValue(headers, name) {
	if (headers === undefined || headers === null) return undefined;
	if (typeof headers.get === 'function') return headers.get(name) ?? undefined;
	const found = headers[name] ?? headers[name.toLowerCase()];
	return Array.isArray(found) ? found[0] : found;
}

/**
 * Whether an HTTP upgrade is the browser extension dialling the bridge.
 *
 * The extension's service worker opens a WebSocket to the DSH web server, and
 * Chrome (Firefox, Safari) attaches `Origin: chrome-extension://<id>` to that
 * handshake. The DSH client-connection fence rejects every Origin that is not
 * the listener's own authority with 403 — correct for web pages, but it also
 * blocks the extension. This admits that one case: only the configured
 * endpoint, only an upgrade, only an extension origin, only a loopback (or the
 * bound) authority, and only with the current pairing key. The socket handler
 * verifies the key again before the extension is trusted.
 *
 * @param request - the authorization request DSH describes.
 * @param endpoint - the bridge endpoint pathname.
 * @param key - the current pairing key.
 * @param bindHost - the address the web server is bound to, if known.
 * @param protocol - `http:` or `https:`, as the web server speaks it.
 * @returns true when the bridge's upgrade route may be admitted.
 */
export function isExtensionHandshake(request, endpoint, key, bindHost, protocol = 'http:') {
	if (request?.transport !== 'upgrade') return false;
	if (request.url?.pathname !== endpoint) return false;
	const origin = headerValue(request.headers, 'origin');
	if (typeof origin !== 'string' || !EXTENSION_ORIGIN.test(origin)) return false;
	const host = headerValue(request.headers, 'host');
	if (typeof host !== 'string' || host === '') return false;
	let hostname;
	try {
		hostname = new URL(`${protocol === 'https:' ? 'https:' : 'http:'}//${host}`).hostname;
	} catch {
		return false;
	}
	const loopback = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname === '::1';
	if (!loopback && hostname !== bindHost) return false;
	return request.url.searchParams.get('key') === key;
}

/**
 * Read the stored pairing key, creating one on first run.
 *
 * The key is the whole security boundary between a web page and the person's
 * browser, so it is written with mode 0600 and never logged.
 *
 * @param file - the key file.
 * @param logger - the plugin logger.
 * @returns the key and whether it was just created.
 */
async function loadOrCreateKey(file, logger) {
	try {
		const raw = await readFile(file, 'utf8');
		const parsed = JSON.parse(raw);
		if (typeof parsed?.key === 'string' && parsed.key.length >= 16) {
			return { key: parsed.key, created: false };
		}
	} catch {
		// Missing, unreadable or corrupt: fall through and write a fresh one.
	}
	const key = newKey();
	await mkdir(path.dirname(file), { recursive: true });
	await writeFile(file, `${JSON.stringify({ key, createdAt: new Date().toISOString() }, null, 2)}\n`, { mode: 0o600 });
	logger?.info?.(`browser-bridge: created a pairing key at ${file}`);
	return { key, created: true };
}

/**
 * Mount the plugin.
 *
 * @param ctx - the plugin context.
 * @param config.endpoint - the upgrade path, default {@link DEFAULT_ENDPOINT}.
 * @param config.key - a fixed pairing key, for tests and locked-down setups.
 * @param config.keyFile - where the generated key lives.
 * @param config.requestTimeoutMs - default deadline for one browser request.
 * @param config.maxSessions - how many browsers may stay connected.
 * @param config.shotsDir - where screenshots are written.
 */
export async function apply(ctx, config = {}) {
	const endpoint = typeof config.endpoint === 'string' && config.endpoint.startsWith('/') ? config.endpoint : DEFAULT_ENDPOINT;
	const keyFile = typeof config.keyFile === 'string' && config.keyFile !== '' ? path.resolve(config.keyFile) : defaultKeyFile();
	const requestTimeoutMs = positive(config.requestTimeoutMs, 60_000);
	const maxSessions = positive(config.maxSessions, 4);

	let key = typeof config.key === 'string' && config.key !== '' ? config.key : undefined;
	if (key === undefined) {
		try {
			const loaded = await loadOrCreateKey(keyFile, ctx.logger);
			key = loaded.key;
		} catch (error) {
			// A read-only home must not take the whole plugin down: fall back to a
			// per-process key and say so, because the person will have to re-pair
			// after every restart.
			key = newKey();
			ctx.logger?.warn?.(`browser-bridge: could not store the pairing key at ${keyFile} (${String(error?.message ?? error)}); using a per-process key`);
		}
	}

	const bridge = new Bridge({ key, logger: ctx.logger, requestTimeoutMs, maxSessions });

	// The screenshot folder is the one setting a person changes often enough to
	// deserve a route of its own. A `config.shotsDir` pins it (a deployment
	// decision); otherwise the panel's saved choice wins, then the default.
	const pinnedShotsDir = typeof config.shotsDir === 'string' && config.shotsDir !== '';
	const settingsPath = typeof config.settingsFile === 'string' && config.settingsFile !== ''
		? path.resolve(config.settingsFile)
		: settingsFile();
	const saved = await readSettings(settingsPath);
	const runtime = {
		...config,
		shotsDir: pinnedShotsDir
			? path.resolve(config.shotsDir)
			: typeof saved.shotsDir === 'string' && saved.shotsDir !== ''
				? path.resolve(saved.shotsDir)
				: defaultShotsDirectory()
	};

	// Optional services: the screenshot tool uses them when present and degrades
	// to "the image is on disk" when they are not.
	const services = {};
	ctx.inject(['llm'], (scope) => {
		services.llm = scope.llm;
	});
	ctx.inject(['attachments'], (scope) => {
		services.attachments = scope.attachments;
	});

	ctx.effect(() => {
		// Prepended, so it decides before the client-connection fence (which
		// refuses any foreign Origin) for the extension's own handshake only.
		const offAuthorize = typeof ctx.on === 'function'
			? ctx.on('webserver/authorize', (request, policy) => {
				if (policy !== 'anonymous') return undefined;
				const webServer = ctx.webServer;
				if (isExtensionHandshake(request, endpoint, key, webServer?.host, webServer?.protocol ?? 'http:')) {
					return { kind: 'allow' };
				}
				return undefined;
			}, { prepend: true })
			: () => {};
		const offUpgrade = ctx.webServer.registerUpgrade({
			auth: 'anonymous',
			kind: 'exact',
			path: endpoint,
			handler: (req, socket, head) => {
				bridge.handleUpgrade(req, socket, head);
			}
		});
		return () => {
			offAuthorize?.();
			offUpgrade?.();
			bridge.close();
		};
	}, 'browser-bridge: extension socket');

	/** The facts the panel shows, shared by both routes. */
	function statusPayload(req) {
		const status = bridge.status();
		const host = typeof req?.headers?.host === 'string' && req.headers.host !== '' ? req.headers.host : '127.0.0.1:3080';
		return {
			protocol: PROTOCOL_VERSION,
			endpoint,
			pairingUrl: `ws://${host}${endpoint}?key=${encodeURIComponent(key)}`,
			key,
			keyFile,
			shotsDir: shotsDirectory(runtime),
			shotsDirDefault: defaultShotsDirectory(),
			shotsDirPinned: pinnedShotsDir,
			settingsFile: settingsPath,
			...status
		};
	}

	ctx.effect(() => ctx.webServer.register({
		auth: 'anonymous',
		kind: 'exact',
		path: STATUS_PATH,
		handler: async (req, res) => {
			if (req.method !== 'GET' && req.method !== 'HEAD') {
				sendJson(res, 405, { error: 'use GET' });
				return;
			}
			sendJson(res, 200, statusPayload(req));
		}
	}), 'browser-bridge: status route');

	ctx.effect(() => ctx.webServer.register({
		auth: 'anonymous',
		kind: 'exact',
		path: KEY_PATH,
		handler: async (req, res) => {
			if (req.method !== 'POST') {
				sendJson(res, 405, { error: 'use POST' });
				return;
			}
			try {
				await readJson(req);
			} catch (error) {
				sendJson(res, Number(error?.status) || 400, { error: String(error?.message ?? error) });
				return;
			}
			const next = newKey();
			try {
				await writeFile(keyFile, `${JSON.stringify({ key: next, createdAt: new Date().toISOString() }, null, 2)}\n`, { mode: 0o600 });
			} catch (error) {
				sendJson(res, 500, { error: `the key could not be stored at ${keyFile}: ${String(error?.message ?? error)}` });
				return;
			}
			// Existing extensions keep working until they reconnect, which would
			// leave a rotated key meaningless; drop them so re-pairing is explicit.
			for (const session of [...bridge.sessions.values()]) {
				try {
					session.socket.close(4003, 'pairing key rotated');
				} catch {
					// Already gone.
				}
			}
			key = next;
			bridge.key = next;
			ctx.logger?.info?.('browser-bridge: pairing key rotated');
			sendJson(res, 200, statusPayload(req));
		}
	}), 'browser-bridge: key rotation route');

	ctx.effect(() => ctx.webServer.register({
		auth: 'anonymous',
		kind: 'exact',
		path: SETTINGS_PATH,
		handler: async (req, res) => {
			if (req.method !== 'POST') {
				sendJson(res, 405, { error: 'use POST' });
				return;
			}
			if (pinnedShotsDir) {
				sendJson(res, 409, { error: `the screenshot folder is fixed by the plugin config (config.shotsDir = ${runtime.shotsDir})` });
				return;
			}
			let body;
			try {
				body = await readJson(req);
			} catch (error) {
				sendJson(res, Number(error?.status) || 400, { error: String(error?.message ?? error) });
				return;
			}
			const requested = body?.shotsDir;
			if (requested !== undefined && typeof requested !== 'string') {
				sendJson(res, 400, { error: 'shotsDir must be a string' });
				return;
			}
			if (requested === undefined || requested.trim() === '') {
				// An empty value means "back to the default": storing it as empty
				// keeps the resolution order intact on the next boot.
				try {
					await writeSettings(settingsPath, { shotsDir: '' });
				} catch (error) {
					sendJson(res, 500, { error: `the setting could not be stored at ${settingsPath}: ${String(error?.message ?? error)}` });
					return;
				}
				runtime.shotsDir = defaultShotsDirectory();
				ctx.logger?.info?.(`browser-bridge: screenshot folder reset to ${runtime.shotsDir}`);
				sendJson(res, 200, statusPayload(req));
				return;
			}
			let resolved;
			try {
				resolved = await checkDirectory(expandHome(requested.trim()));
			} catch (error) {
				sendJson(res, 400, { error: `the folder ${requested.trim()} is not usable: ${String(error?.message ?? error)}` });
				return;
			}
			try {
				await writeSettings(settingsPath, { shotsDir: resolved });
			} catch (error) {
				sendJson(res, 500, { error: `the setting could not be stored at ${settingsPath}: ${String(error?.message ?? error)}` });
				return;
			}
			runtime.shotsDir = resolved;
			ctx.logger?.info?.(`browser-bridge: screenshots now go to ${resolved}`);
			sendJson(res, 200, statusPayload(req));
		}
	}), 'browser-bridge: settings route');

	ctx.inject(['tools'], (scope) => {
		for (const tool of createTools({ bridge, config: runtime, ctx, services, logger: ctx.logger })) {
			scope.tools.register({
				...tool,
				parameters: toParameterSchema(tool.parameters)
			});
		}
		ctx.logger?.info?.(`browser-bridge: tools ready on ${endpoint}`);
	});
}

/** Re-exported for the tests, which exercise the refusal text directly. */
export { AUTH_FAILED_MESSAGE };
