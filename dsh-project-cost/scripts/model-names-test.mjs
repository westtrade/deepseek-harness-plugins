/**
 * Assertions for the model price-label helpers and the settings write path.
 *
 * The settings service is faked: the point is the shape of the patch and the
 * "only write when something changed" rule, not the harness settings stack.
 */

import { baseModelName, formatPrice, formatRate, priceForModel, renameModels, syncModelNames, DEFAULT_CRON, LLM_SETTINGS_NAMESPACE, MANAGED_PROVIDERS } from '../lib/model-names.js';

let passed = 0;

function ok(condition, message) {
	if (!condition) throw new Error(message);
	passed += 1;
}

function equal(actual, expected, message) {
	if (actual !== expected) throw new Error(`${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
	passed += 1;
}

function throws(fn, message) {
	let threw = false;
	try {
		fn();
	} catch {
		threw = true;
	}
	ok(threw, message);
}

// --- labels -----------------------------------------------------------------

equal(baseModelName('DeepSeek: DeepSeek V4.1 Flash — 12.14/15.17 ₽'), 'DeepSeek: DeepSeek V4.1 Flash', 'an existing price label is stripped');
equal(baseModelName('  Qwen: Qwen3.8 Flash  '), 'Qwen: Qwen3.8 Flash', 'outer whitespace is trimmed');
equal(baseModelName('', 'qwen/qwen3.8-flash'), 'qwen/qwen3.8-flash', 'an empty name falls back to the id');
equal(baseModelName(undefined, 'qwen/qwen3.8-flash'), 'qwen/qwen3.8-flash', 'a missing name falls back to the id');
equal(baseModelName('Name — free'), 'Name — free', 'a suffix without the ruble sign is not a price label');

equal(formatRate(2), '2', 'a whole rate loses its decimals');
equal(formatRate(2.5), '2.5', 'a fractional rate keeps two decimals');
equal(formatRate(0.375), '0.38', 'a sub-ruble rate is rounded to two decimals');
equal(formatRate(12.14), '12.14', 'a two-decimal rate is untouched');
equal(formatRate(Number.NaN), null, 'a non-finite rate has no label');

equal(formatPrice({ prompt: 2e-6, completion: 8e-6 }), '2/8 ₽', 'per-token prices become rubles per million tokens');
equal(formatPrice({ prompt: 12.14e-6, cacheRead: 1e-6 }), null, 'a missing completion rate has no suffix');
equal(formatPrice(undefined), null, 'no price means no suffix');

// --- matching ---------------------------------------------------------------

const table = {
	'router-ai/deepseek/deepseek-v4.1-flash-1017': { prompt: 2e-6, completion: 8e-6 },
	'router-ai/qwen/qwen3.8-flash': { prompt: 16.26e-6, completion: 50.93e-6 },
	'plusvibeapi/deepseek-v4.1-flash-1017': { prompt: 2e-6, completion: 8e-6 },
	'plusvibeapi/gemini-4-argon': { prompt: 78e-6, completion: 382e-6 },
	'other-provider/whatever': { prompt: 1e-6, completion: 2e-6 }
};

equal(priceForModel(table, 'router-ai', 'deepseek/deepseek-v4.1-flash-1017')?.prompt, 2e-6, 'an exact provider/id key wins');
equal(priceForModel(table, 'router-ai', 'qwen3.8-flash')?.prompt, 16.26e-6, 'a bare id matches a suffixed catalog id');
equal(priceForModel(table, 'plusvibeapi', 'gemini-4-argon'), table['plusvibeapi/gemini-4-argon'], 'plusvibe ids are keyed as-is');
equal(priceForModel(table, 'router-ai', 'missing'), undefined, 'an unknown id is unpriced');
equal(priceForModel({ models: table }, 'router-ai', 'qwen3.8-flash')?.prompt, 16.26e-6, 'a loadPrices result is accepted as well as the table');
equal(priceForModel(undefined, 'router-ai', 'x'), undefined, 'an absent table is unpriced');

// A catalog that has both `a/x` and `a/b/x`: the shortest suffix wins, so the
// label never depends on object insertion order.
const ambiguous = {
	'router-ai/a/b/x': { prompt: 3e-6, completion: 3e-6 },
	'router-ai/a/x': { prompt: 1e-6, completion: 1e-6 }
};
equal(priceForModel(ambiguous, 'router-ai', 'x')?.prompt, 1e-6, 'the shortest matching suffix wins');

// --- renameModels -----------------------------------------------------------

const models = [
	{ id: 'deepseek-v4.1-flash-1017', name: 'deepseek-v4.1-flash-1017' },
	{ id: 'gemini-4-argon', name: 'Gemini 4 Argon' },
	{ id: 'unpriced-model', name: 'Unpriced' }
];
const renamed = renameModels(models, 'plusvibeapi', table);
equal(renamed.changed, 2, 'two priced models change');
equal(renamed.unmatched, 1, 'the unpriced model is counted');
equal(renamed.models[0].name, 'deepseek-v4.1-flash-1017 — 2/8 ₽', 'the label is appended to the fallback name');
equal(renamed.models[1].name, 'Gemini 4 Argon — 78/382 ₽', 'a custom name is kept as the base');
equal(renamed.models[2], models[2], 'an unpriced entry is returned by reference');
ok(renamed.models[0] !== models[0], 'a changed entry is a copy, not a mutation');
equal(models[0].name, 'deepseek-v4.1-flash-1017', 'the input array is not mutated');

const again = renameModels(renamed.models, 'plusvibeapi', table);
equal(again.changed, 0, 'a second pass over fresh labels changes nothing');
ok(again.models.every((entry, index) => entry === renamed.models[index]), 'stable labels are returned by reference');

const stale = renameModels([{ id: 'gemini-4-argon', name: 'Gemini 4 Argon — 1/1 ₽' }], 'plusvibeapi', table);
equal(stale.models[0].name, 'Gemini 4 Argon — 78/382 ₽', 'a stale label is replaced, not appended');

equal(renameModels(undefined, 'router-ai', table).changed, 0, 'a missing model list is tolerated');

// --- syncModelNames ---------------------------------------------------------

function fakeSettings(section) {
	const calls = [];
	return {
		calls,
		section,
		revision: 7,
		describe() {
			if (this.section === undefined) return [];
			return [{ ns: LLM_SETTINGS_NAMESPACE, value: this.section, revision: this.revision }];
		},
		async update(ns, patch, expectedRevision) {
			calls.push({ ns, patch, expectedRevision });
			// Mimic the real service well enough to prove preservation: plain
			// objects merge recursively, arrays replace wholesale.
			const merge = (under, over) => {
				if (over === undefined) return under;
				if (over === null || typeof over !== 'object' || Array.isArray(over)) return over;
				if (under === null || typeof under !== 'object' || Array.isArray(under)) return over;
				const merged = { ...under };
				for (const [key, value] of Object.entries(over)) merged[key] = merge(merged[key], value);
				return merged;
			};
			this.section = merge(this.section, patch);
			this.revision += 1;
		}
	};
}

const settings = fakeSettings({
	providers: {
		'router-ai': { label: 'RouterAI', apiKeyEnv: 'ROUTERAI_API_KEY', models: [{ id: 'qwen/qwen3.8-flash', name: 'Qwen: Qwen3.8 Flash' }] },
		plusvibeapi: { label: 'PlusVibe', models: [{ id: 'gemini-4-argon', name: 'Gemini 4 Argon' }] },
		'unrelated-provider': { label: 'Other', models: [{ id: 'whatever', name: 'Whatever' }] }
	}
});

const first = await syncModelNames(settings, table);
equal(first.updated, 2, 'both managed providers are updated');
equal(first.error, undefined, 'a successful run has no error');
equal(first.providers.length, MANAGED_PROVIDERS.length, 'every managed provider is summarised');
equal(first.providers.find((entry) => entry.provider === 'plusvibeapi').changed, 1, 'the plusvibe change is counted');
equal(settings.calls.length, 1, 'one settings write covers both providers');
equal(settings.calls[0].ns, LLM_SETTINGS_NAMESPACE, 'the write targets the model catalog entry');
equal(settings.calls[0].expectedRevision, 7, 'the write carries the revision the labels were read at');
ok(!('unrelated-provider' in settings.calls[0].patch.providers), 'unrelated providers are never written');
equal(settings.section.providers['router-ai'].label, 'RouterAI', 'provider fields other than models survive');
equal(settings.section.providers['router-ai'].apiKeyEnv, 'ROUTERAI_API_KEY', 'the api key reference survives');
equal(settings.section.providers['unrelated-provider'].models[0].name, 'Whatever', 'an unrelated provider is untouched');

const second = await syncModelNames(settings, table);
equal(second.updated, 0, 'a scheduled run over fresh labels reports no change');
equal(settings.calls.length, 1, 'a no-op run does not write settings');

// A provider the catalog knows nothing about stays as it is, and an unpriced
// model keeps its previous name instead of losing it.
const partial = fakeSettings({
	providers: {
		'router-ai': { models: [{ id: 'nowhere', name: 'Nowhere' }, { id: 'qwen/qwen3.8-flash', name: '' }] },
		plusvibeapi: { models: [] }
	}
});
const partialResult = await syncModelNames(partial, table);
equal(partialResult.updated, 1, 'only the priced model is written');
equal(partialResult.providers.find((entry) => entry.provider === 'plusvibeapi').changed, 0, 'an empty provider list changes nothing');
equal(partial.section.providers['router-ai'].models[0].name, 'Nowhere', 'an unpriced model keeps its name');
equal(partial.section.providers['router-ai'].models[1].name, 'qwen/qwen3.8-flash — 16.26/50.93 ₽', 'an empty name borrows the id');

equal((await syncModelNames(undefined, table)).error, 'settings service unavailable', 'a missing settings service is reported');
equal((await syncModelNames(fakeSettings(undefined), table)).error, 'llm-pi-ai settings unavailable', 'a missing catalog section is reported');

// --- Config schema ----------------------------------------------------------
// The Host validates the plugin config through `Config["~standard"]` and offers
// the live settings form exactly the paths `Config` marks volatile.

const { Config } = await import('../lib/index.js');
const validate = (value) => Config['~standard'].validate(value).value;

equal(validate({}).cron, DEFAULT_CRON, 'an empty config resolves to the default schedule');
equal(validate({ cron: ' 5 4 * * * ', cacheTtlMs: 1200 }).cron, '5 4 * * *', 'a given schedule is trimmed');
equal(validate({ cron: '5 4 * * *', cacheTtlMs: 1200 }).cacheTtlMs, 1200, 'other options survive validation');
equal(validate({ cron: 5 }).cron, DEFAULT_CRON, 'a non-string schedule falls back to the default');
equal(validate({ cacheTtlMs: 'fast' }).cacheTtlMs, 30000, 'a non-numeric option falls back to its default');
equal(validate(undefined).pricesTtlMs, 600000, 'the price memo default is declared');
equal(Config.dict.cron.meta.volatile, true, 'the schedule is the volatile field the form may write');
equal(Config.dict.priceUrl.meta.volatile, undefined, 'the price url is not writable from the form');

const serialised = Config.toJSON().refs;
const root = serialised[Config.toJSON().uid];
const volatileRefs = Object.entries(serialised).filter(([, node]) => node.meta?.volatile === true);
equal(volatileRefs.length, 1, 'exactly one field is serialised as volatile');
equal(serialised[root.dict.cron].meta.volatile, true, 'the volatile field serialises as the schedule');

// --- defaults ---------------------------------------------------------------

equal(DEFAULT_CRON, '0 * * * *', 'the refresh defaults to hourly at :00');
ok(MANAGED_PROVIDERS.includes('router-ai') && MANAGED_PROVIDERS.includes('plusvibeapi'), 'both priced providers are managed');

console.log(`model-names-test: ${passed} assertions passed`);
