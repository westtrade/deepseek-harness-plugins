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
		get(namespace) {
			return namespace === LLM_SETTINGS_NAMESPACE ? this.section : undefined;
		},
		async update(namespace, patch) {
			calls.push({ namespace, patch });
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
equal(settings.calls[0].namespace, LLM_SETTINGS_NAMESPACE, 'the write targets the model catalog namespace');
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

// --- defaults ---------------------------------------------------------------

equal(DEFAULT_CRON, '0 4 * * *', 'the refresh defaults to 04:00 daily');
ok(MANAGED_PROVIDERS.includes('router-ai') && MANAGED_PROVIDERS.includes('plusvibeapi'), 'both priced providers are managed');

console.log(`model-names-test: ${passed} assertions passed`);