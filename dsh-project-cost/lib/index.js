/**
 * Host entry for the `dsh-project-cost` plugin: one exact web route serving
 * the per-directory spend report, plus a small TTL cache so the GUI can poll
 * it cheaply while a size/mtime scan cache keeps rescans incremental.
 *
 * Mount it beside `dsh-host-webserver` (the Web composition already does):
 *
 * ```yaml
 * - id: project-cost
 *   name: 'dsh-project-cost'
 * ```
 *
 * @module dsh-project-cost
 */

// Hot reload: when the loader re-imports this entry through a `?rev=…` URL
// (see the `name` in cordis.patch.yml), forward the query to local modules so
// Node's ESM cache re-reads them instead of pinning the first-loaded copies.
const REV = new URL(import.meta.url).search;
const { buildReport, defaultSessionsRoot, defaultPriceCachePath } = await import('./report.js' + REV);
const { loadPrices } = await import('./prices.js' + REV);
const { fetchBalance, fetchPlusvibeBalance, resolveApiKey, DEFAULT_API_KEY_ENV, DEFAULT_BALANCE_URL, DEFAULT_PLUSVIBE_BALANCE_URL, PLUSVIBE_API_KEY_ENV } = await import('./balance.js' + REV);
const { CronSyntaxError, parseCron, nextOccurrence } = await import('./cron.js' + REV);
	const { DEFAULT_CRON, catalogDescriptor, syncModelNames } = await import('./model-names.js' + REV);

/** Cordis service name for this plugin (also its loader row id). */
export const name = 'project-cost';

/** Required Host services: the report is served over the browser HTTP server. */
export const inject = ['webServer', 'settings'];

/** Exact route answering the report JSON. */
export const REPORT_PATH = '/api/project-cost';

/** Exact route answering the routerai.ru price table (for in-chat pricing). */
export const PRICES_PATH = '/api/project-cost/prices';

/** Exact route answering the remaining routerai.ru credit. */
export const BALANCE_PATH = '/api/project-cost/balance';

/** Exact route answering the model price label settings and status. */
export const MODEL_NAMES_PATH = '/api/project-cost/model-names';

/**
 * Settings namespace for the model price labels.
 *
 * Registering it with the harness settings service is what lets the browser
 * card read and save through the shared settings form: the client registers a
 * `settings.section` page (Project costs) that opens the namespace this Host
 * serves. DSH 0.3.0-rc.3 removed the Settings → Plugins tab that used to
 * render the card.
 */
export const SETTINGS_NAMESPACE = 'project-cost';

/** Largest accepted request body. */
const MAX_BODY_BYTES = 64 * 1024;

/** Raised for a bad request to the model price label route. */
class ModelNamesInputError extends Error {
	constructor(message, field) {
		super(message);
		this.name = 'ModelNamesInputError';
		this.field = field;
	}
}

/** Send one JSON response. */
function sendJson(res, status, payload) {
	res.writeHead(status, {
		'content-type': 'application/json; charset=utf-8',
		'cache-control': 'no-store'
	});
	res.end(JSON.stringify(payload));
}

/** Read a bounded UTF-8 JSON object body. */
async function readJson(req) {
	const chunks = [];
	let size = 0;
	for await (const chunk of req) {
		size += chunk.byteLength;
		if (size > MAX_BODY_BYTES) {
			req.resume();
			throw new ModelNamesInputError('request body is too large', 'body');
		}
		chunks.push(chunk);
	}
	const text = Buffer.concat(chunks, size).toString('utf8');
	if (text.trim() === '') return {};
	let parsed;
	try {
		parsed = JSON.parse(text);
	} catch {
		throw new ModelNamesInputError('request body is not valid JSON', 'body');
	}
	if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
		throw new ModelNamesInputError('request body must be a JSON object', 'body');
	}
	return parsed;
}

/**
 * One leaf of the hand-rolled config schema below.
 *
 * The plugin may not import schemastery (a workspace symlink resolves to its
 * real path, where the harness packages are unreachable), so each leaf carries
 * only what the Host reads from a schema node: its `type`, its `meta` (where
 * `volatile` marks the one field the live settings form may write) and a
 * schemastery-compatible `toJSON`.
 *
 * @param type - schemastery type name.
 * @param meta - node metadata (`default`, `volatile`, `description`).
 * @returns a schema node.
 */
function configField(type, meta = {}) {
	const node = (value) => value;
	node.type = type;
	node.meta = meta;
	// A fresh copy every call: the Host's form projection builds a schemastery
	// schema from this and then strips `volatile` from the built nodes, which
	// would otherwise mutate the metadata this plugin keeps its flags in.
	node.toJSON = () => ({ type, meta: { ...node.meta } });
	return node;
}

/** Every option `apply` reads, in the order the settings form lists them. */
const CONFIG_FIELDS = {
	cron: configField('string', {
		volatile: true,
		trim: true,
		default: DEFAULT_CRON,
		description: 'Cron expression (5 fields, local time) that refreshes the model price labels.'
	}),
	cacheTtlMs: configField('number', { default: 30000 }),
	sessionsRoot: configField('string', {}),
	priceCachePath: configField('string', {}),
	priceUrl: configField('string', {}),
	pricesTtlMs: configField('number', { default: 600000 }),
	balanceTtlMs: configField('number', { default: 60000 }),
	balanceUrl: configField('string', {}),
	plusvibeBalanceUrl: configField('string', {}),
	apiKeyEnv: configField('string', {}),
	plusvibeApiKeyEnv: configField('string', {}),
	balanceTimeoutMs: configField('number', {})
};

/**
 * The plugin config schema.
 *
 * The Host validates a plugin config through `Config["~standard"]` and offers
 * the live settings form exactly the paths this schema marks `volatile` — here
 * `cron` alone, so the form can retime the refresh without exposing the paths
 * to the report and price caches.
 *
 * @returns the schema object a Cordis plugin exports as `Config`.
 */
function modelNamesConfigSchema() {
	const schema = (value) => {
		const source = value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {};
		const resolved = {};
		for (const [key, field] of Object.entries(CONFIG_FIELDS)) {
			const given = source[key];
			const typed = field.type === 'number'
				? (Number.isFinite(given) ? given : undefined)
				: (typeof given === 'string' ? (field.meta.trim === true ? given.trim() : given) : undefined);
			if (typed === undefined || typed === '') {
				if (field.meta.default !== undefined) resolved[key] = field.meta.default;
				continue;
			}
			resolved[key] = typed;
		}
		return resolved;
	};
	// Field indices are positional and stable, so the serialised schema — which
	// the Host hashes into a revision — only changes when this list does.
	const dict = {};
	let uid = 0;
	for (const key of Object.keys(CONFIG_FIELDS)) {
		dict[key] = uid;
		uid += 1;
	}
	// Rebuilt per call: a schemastery schema built from it is mutated in place by
	// the Host, so nothing here may be shared with the returned graph.
	const serialise = () => {
		const refs = {};
		for (const [key, field] of Object.entries(CONFIG_FIELDS)) {
			refs[dict[key]] = field.toJSON();
		}
		return { uid, refs: { ...refs, [uid]: { type: 'object', meta: {}, dict: { ...dict } } } };
	};
	schema.type = 'object';
	schema.meta = {};
	schema.dict = CONFIG_FIELDS;
	schema.toJSON = serialise;
	schema['~standard'] = {
		version: 1,
		vendor: 'dsh-project-cost',
		validate: (value) => ({ value: schema(value) })
	};
	return schema;
}

/** Plugin config schema: the Host validates, persists and forms through it. */
export const Config = modelNamesConfigSchema();

/**
 * Host plugin body: registers `GET /api/project-cost`.
 *
 * The report is built lazily per request and served for `cacheTtlMs`
 * (default 30 s); the per-artifact scan cache lives for the plugin's
 * lifetime, so each poll after the first only re-reads session logs that
 * actually changed.
 *
 * @param ctx - Host context carrying `webServer` (and optionally
 *   `credentials`, used to resolve the routerai.ru API key for the balance).
 * @param config - optional `{ cacheTtlMs, sessionsRoot, priceCachePath,
 *   priceUrl, pricesTtlMs, balanceTtlMs, balanceUrl, apiKeyEnv,
 *   balanceTimeoutMs }` overrides.
 */
export function apply(ctx, config = {}) {
	const cache = new Map();
	const ttlMs = Number.isFinite(config.cacheTtlMs) ? config.cacheTtlMs : 30000;
	const options = {
		sessionsRoot: config.sessionsRoot ?? defaultSessionsRoot(),
		cachePath: config.priceCachePath ?? defaultPriceCachePath(),
		priceUrl: config.priceUrl,
		cache
	};
	let cached = undefined;
	let cachedAt = 0;
	let inflight = undefined;

	function report() {
		const now = Date.now();
		if (cached !== undefined && now - cachedAt < ttlMs) return Promise.resolve(cached);
		if (inflight !== undefined) return inflight;
		inflight = buildReport(options).then((value) => {
			cached = value;
			cachedAt = Date.now();
			return value;
		}).finally(() => {
			inflight = undefined;
		});
		return inflight;
	}

	const handler = async (req, res) => {
		if (req.method !== 'GET' && req.method !== 'HEAD') {
			res.writeHead(405, { allow: 'GET, HEAD' });
			res.end();
			return;
		}
		try {
			const body = JSON.stringify(await report());
			res.writeHead(200, {
				'content-type': 'application/json; charset=utf-8',
				'cache-control': 'no-store'
			});
			res.end(req.method === 'HEAD' ? undefined : body);
		} catch (error) {
			ctx.logger?.error?.(error);
			res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
			res.end(JSON.stringify({ error: String(error?.message ?? error) }));
		}
	};

	// The price table moves far slower than the report, so it answers from its
	// own ten-minute memo on top of `loadPrices`' fetch → disk → snapshot chain.
	let pricesCached = undefined;
	let pricesAt = 0;
	let pricesInflight = undefined;
	const pricesTtlMs = Number.isFinite(config.pricesTtlMs) ? config.pricesTtlMs : 600000;

	function prices(optionsArg = {}) {
		const force = optionsArg.force === true;
		const now = Date.now();
		if (!force && pricesCached !== undefined && now - pricesAt < pricesTtlMs) return Promise.resolve(pricesCached);
		if (pricesInflight !== undefined) return pricesInflight;
		pricesInflight = resolveApiKey(ctx, PLUSVIBE_API_KEY_ENV)
			.catch(() => undefined)
			.then((plusvibeApiKey) => loadPrices({
				url: options.priceUrl,
				cachePath: options.cachePath,
				plusvibeApiKey,
				...(force ? { ttlMs: 0 } : {})
			})).then((value) => {
			pricesCached = value;
			pricesAt = Date.now();
			return value;
		}).finally(() => {
			pricesInflight = undefined;
		});
		return pricesInflight;
	}

	const pricesHandler = async (req, res) => {
		if (req.method !== 'GET' && req.method !== 'HEAD') {
			res.writeHead(405, { allow: 'GET, HEAD' });
			res.end();
			return;
		}
		try {
			const body = JSON.stringify(await prices());
			res.writeHead(200, {
				'content-type': 'application/json; charset=utf-8',
				'cache-control': 'public, max-age=600'
			});
			res.end(req.method === 'HEAD' ? undefined : body);
		} catch (error) {
			ctx.logger?.error?.(error);
			res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
			res.end(JSON.stringify({ error: String(error?.message ?? error) }));
		}
	};

	// The credit endpoint is a small, rate-limited account call, so it answers
	// from its own minute memo and degrades to `{ unavailable }` instead of a
	// failing route: the spend meter stays useful without a configured key.
	let balanceCached = undefined;
	let balanceAt = 0;
	let balanceInflight = undefined;
	const balanceTtlMs = Number.isFinite(config.balanceTtlMs) ? config.balanceTtlMs : 60000;
	const balanceUrl = config.balanceUrl ?? DEFAULT_BALANCE_URL;
	const plusvibeBalanceUrl = config.plusvibeBalanceUrl ?? DEFAULT_PLUSVIBE_BALANCE_URL;
	const plusvibeApiKeyEnv = config.plusvibeApiKeyEnv ?? PLUSVIBE_API_KEY_ENV;
	const apiKeyEnv = config.apiKeyEnv ?? DEFAULT_API_KEY_ENV;

	function balance() {
		const now = Date.now();
		if (balanceCached !== undefined && now - balanceAt < balanceTtlMs) return Promise.resolve(balanceCached);
		if (balanceInflight !== undefined) return balanceInflight;
		const providers = ['router-ai', 'plusvibeapi'];
		const settle = (provider, call) => call.catch((error) => ({
			provider,
			creditsRub: undefined,
			unavailable: String(error?.code ?? error?.message ?? error)
		}));
		// Both providers bill in rubles, so the remaining credit adds up into the
		// one number the sidebar row shows; `parts` keeps them separable.
		balanceInflight = Promise.all([
			settle('router-ai', fetchBalance(ctx, { url: balanceUrl, apiKeyEnv, timeoutMs: config.balanceTimeoutMs })),
			settle('plusvibeapi', fetchPlusvibeBalance(ctx, { url: plusvibeBalanceUrl, apiKeyEnv: plusvibeApiKeyEnv, timeoutMs: config.balanceTimeoutMs }))
		]).then((parts) => {
			const known = parts.filter((part) => typeof part.creditsRub === 'number' && Number.isFinite(part.creditsRub));
			const missing = parts.filter((part) => !known.includes(part));
			return {
				creditsRub: known.length === 0 ? undefined : known.reduce((sum, part) => sum + part.creditsRub, 0),
				currency: 'RUB',
				fetchedAt: Date.now(),
				// A successful reading carries no provider of its own, so the
				// fixed fetch order names it here.
				parts: parts.map((part, index) => ({ provider: part.provider ?? providers[index], creditsRub: part.creditsRub, ...(part.unavailable === undefined ? {} : { unavailable: part.unavailable }) })),
				...(missing.length === 0 ? {} : { unavailable: missing.map((part) => `${part.provider}: ${part.unavailable}`).join('; ') })
			};
		}).then((value) => {
			balanceCached = value;
			balanceAt = Date.now();
			return value;
		}).finally(() => {
			balanceInflight = undefined;
		});
		return balanceInflight;
	}

	const balanceHandler = async (req, res) => {
		if (req.method !== 'GET' && req.method !== 'HEAD') {
			res.writeHead(405, { allow: 'GET, HEAD' });
			res.end();
			return;
		}
		try {
			const body = JSON.stringify(await balance());
			res.writeHead(200, {
				'content-type': 'application/json; charset=utf-8',
				'cache-control': 'no-store'
			});
			res.end(req.method === 'HEAD' ? undefined : body);
		} catch (error) {
			ctx.logger?.error?.(error);
			res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
			res.end(JSON.stringify({ error: String(error?.message ?? error) }));
		}
	};

	// ---- Model price labels -------------------------------------------------
	const settings = ctx.settings;
	let currentCron = DEFAULT_CRON;
	let nextScheduledAt = null;
	let lastSyncAt = null;
	let lastResult = null;
	let lastError = null;
	let syncing = null;
	let timer;
	let startupRetry;
	let startupAttempt = 0;

	// The webserver admits a request and passes its Peer to the handler; after
	// the connection layer dropped requestRejection, the admitted Peer is what
	// names the caller. Only the local owner is a person at the panel.
	const trust = (peer) => peer?.principal?.kind === 'owner';

	const pickCron = (value) => {
		const text = typeof value?.cron === 'string' ? value.cron.trim() : '';
		if (text === '') return DEFAULT_CRON;
		try {
			parseCron(text);
			return text;
		} catch {
			return DEFAULT_CRON;
		}
	};

	// The profile patch is the store now: the Host projects each configurable
	// entry into a `settings.describe()` descriptor and persists a live write
	// back into `cordis.patch.yml`, so the schedule survives a restart without a
	// file of its own.
	const ownDescriptor = () => {
		if (settings === undefined || settings === null || typeof settings.describe !== 'function') return undefined;
		let rows;
		try {
			rows = settings.describe();
		} catch {
			return undefined;
		}
		for (const row of rows ?? []) {
			if (row === null || typeof row !== 'object') continue;
			if (row.ns === SETTINGS_NAMESPACE || row.ns === `include:${SETTINGS_NAMESPACE}`) return row;
			if (typeof row.ns === 'string' && row.ns.endsWith(`:${SETTINGS_NAMESPACE}`)) return row;
		}
		return undefined;
	};

	const adoptCron = (cron) => {
		if (cron === currentCron) return;
		currentCron = cron;
		scheduleModelNames();
	};

	currentCron = pickCron({ cron: config.cron });

	/** Re-read the schedule from the profile after the Host rewrote it. */
	function refreshCronFromProfile() {
		const descriptor = ownDescriptor();
		if (descriptor === undefined) return;
		adoptCron(pickCron(descriptor.value));
	}

	function armModelNameTimer(target) {
		if (timer !== undefined) clearTimeout(timer);
		timer = undefined;
		const delay = Math.max(0, target - Date.now());
		timer = setTimeout(() => {
			timer = undefined;
			if (Date.now() < target) {
				armModelNameTimer(target);
				return;
			}
			void runModelNamesSync('schedule', { force: true }).finally(() => {
				if (timer === undefined) scheduleModelNames();
			});
		}, Math.min(delay, 0x7fffffff));
		timer.unref?.();
	}

	function scheduleModelNames() {
		if (timer !== undefined) {
			clearTimeout(timer);
			timer = undefined;
		}
		nextScheduledAt = null;
		let next;
		try {
			next = nextOccurrence(parseCron(currentCron), Date.now());
		} catch {
			return;
		}
		if (next === undefined) return;
		nextScheduledAt = next;
		armModelNameTimer(next);
	}

	function runModelNamesSync(trigger, syncOptions = {}) {
		if (syncing !== null) return syncing;
		syncing = (async () => {
			try {
				const table = await prices({ force: syncOptions.force === true });
				const result = await syncModelNames(settings, table);
				lastSyncAt = Date.now();
				lastResult = { ...result, trigger, source: table?.source ?? null };
				lastError = result.error ?? null;
				return lastResult;
			} catch (error) {
				lastSyncAt = Date.now();
				lastError = String(error?.message ?? error);
				lastResult = { updated: 0, providers: [], trigger };
				return lastResult;
			}
		})().finally(() => {
			syncing = null;
		});
		return syncing;
	}

	function modelNamesStatus() {
		return {
			cron: currentCron,
			// Whether the Host offers this entry a live config form; the settings
			// card can only save a schedule when it does.
			configurable: ownDescriptor() !== undefined,
			nextRunAt: nextScheduledAt,
			lastSyncAt,
			lastError,
			lastResult
		};
	}

	/**
	 * Follow the schedule a person saved, here or straight into the profile.
	 *
	 * The Host announces every persisted document change, so the timer re-arms
	 * from the profile instead of from a private copy of the value.
	 */
	function watchOwnConfig() {
		refreshCronFromProfile();
		try {
			ctx.on?.('settings/document-updated', (ns) => {
				if (typeof ns !== 'string') return;
				if (ns !== SETTINGS_NAMESPACE && ns !== `include:${SETTINGS_NAMESPACE}` && !ns.endsWith(`:${SETTINGS_NAMESPACE}`)) return;
				refreshCronFromProfile();
			});
		} catch (error) {
			ctx.logger?.warn?.(`project-cost: schedule watcher failed: ${String(error?.message ?? error)}`);
		}
	}

	/**
	 * Persist a new schedule into the profile patch.
	 *
	 * @param cron - a validated cron expression.
	 */
	async function writeCron(cron) {
		const descriptor = ownDescriptor();
		if (descriptor === undefined) {
			throw new ModelNamesInputError('this plugin has no configurable profile entry yet', 'cron');
		}
		try {
			await settings.update(descriptor.ns, { cron }, descriptor.revision);
		} catch (error) {
			if (error?.code === 'SETTINGS_CONFLICT') {
				throw new ModelNamesInputError('the profile config changed while it was being saved, please try again', 'cron');
			}
			throw error;
		}
	}

	const modelNamesHandler = async (req, res, peer) => {
		try {
			if (req.method === 'GET') {
				sendJson(res, 200, modelNamesStatus());
				return;
			}
			if (req.method !== 'POST') {
				res.writeHead(405, { allow: 'GET, POST' });
				res.end();
				return;
			}
			if (!trust(peer)) {
				throw new ModelNamesInputError('model price labels can only be changed by a person in the Web panel', 'trust');
			}
			const body = await readJson(req);
			if (body.refresh === true) {
				const result = await runModelNamesSync('manual', { force: true });
				sendJson(res, 200, { ...modelNamesStatus(), result });
				return;
			}
			if (typeof body.cron !== 'string') throw new ModelNamesInputError('cron must be a string', 'cron');
			const cron = body.cron.trim();
			try {
				parseCron(cron);
			} catch (error) {
				throw new ModelNamesInputError(String(error?.message ?? error), 'cron');
			}
			await writeCron(cron);
			adoptCron(cron);
			sendJson(res, 200, modelNamesStatus());
		} catch (error) {
			if (error instanceof ModelNamesInputError || error instanceof CronSyntaxError) {
				sendJson(res, 400, { error: String(error.message), field: error.field });
				return;
			}
			ctx.logger?.error?.(error);
			sendJson(res, 500, { error: String(error?.message ?? error) });
		}
	};

	function startModelNamesSync() {
		startupRetry = undefined;
		if (catalogDescriptor(settings) === undefined) {
			startupAttempt += 1;
			if (startupAttempt < 40) {
				startupRetry = setTimeout(startModelNamesSync, 500);
				startupRetry.unref?.();
				return;
			}
		}
		void runModelNamesSync('startup', { force: true });
	}

	watchOwnConfig();
	scheduleModelNames();
	startModelNamesSync();
	ctx.effect(() => () => {
		if (timer !== undefined) {
			clearTimeout(timer);
			timer = undefined;
		}
		if (startupRetry !== undefined) {
			clearTimeout(startupRetry);
			startupRetry = undefined;
		}
	}, 'project-cost: model name refresh timer');
	ctx.effect(() => ctx.webServer.register({
		auth: 'required',
		kind: 'exact',
		path: MODEL_NAMES_PATH,
		handler: modelNamesHandler
	}), 'project-cost: model names route');

	ctx.effect(() => ctx.webServer.register({
		auth: 'anonymous',
		kind: 'exact',
		path: REPORT_PATH,
		handler
	}), 'project-cost: report route');
	ctx.effect(() => ctx.webServer.register({
		auth: 'anonymous',
		kind: 'exact',
		path: PRICES_PATH,
		handler: pricesHandler
	}), 'project-cost: prices route');
	ctx.effect(() => ctx.webServer.register({
		auth: 'anonymous',
		kind: 'exact',
		path: BALANCE_PATH,
		handler: balanceHandler
	}), 'project-cost: balance route');
}
