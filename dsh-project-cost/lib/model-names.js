/**
 * Model price labels: strip the old price from a catalog model's display name,
 * append the current one (`in/out ₽` per million tokens), and write the names
 * back through the harness settings service.
 *
 * The model catalog is the user layer of the `llm-pi-ai` settings namespace:
 * each provider has a `models` array of `{ id, name, ... }`. Rewriting only
 * the `models` arrays keeps every other provider setting (API key env, base
 * URL, context window, capabilities) intact — `settings.update` deep-merges
 * objects and replaces arrays wholesale.
 *
 * @module dsh-project-cost/model-names
 */

import { PLUSVIBE_PROVIDER, ROUTER_PROVIDER } from './prices.js';

/** Providers whose catalog names carry live price labels. */
export const MANAGED_PROVIDERS = [ROUTER_PROVIDER, PLUSVIBE_PROVIDER];

/** Settings namespace of the model catalog (`llm-pi-ai`). */
export const LLM_SETTINGS_NAMESPACE = 'llm-pi-ai';

/** Default refresh schedule: once a day at 04:00 server-local time. */
export const DEFAULT_CRON = '0 * * * *';

const RUB_PRICE = /[\d\s.,]+\s*₽\s*\/\s*[\d\s.,]+\s*₽/gu;
const IN_OUT_PRICE = /\d[\d.,]*(?:\s*₽)?\s*\/\s*\d[\d.,]*(?:\s*₽)?/gu;

/**
 * Remove any old price segment from a display name.
 *
 * Old labels appear in several shapes: `2/8  id`, `366,67 ₽ / 733,34 ₽ id`,
 * `DeepSeek: 3.01/30 Name`, `Google 430/2152: Name`, `Name — 12.14/15.17 ₽`.
 * Every shape contains an `in/out` pair, optionally with ruble signs, so one
 * pair of patterns strips them all and leaves the human-readable name.
 *
 * @param name - current model name.
 * @param fallback - value to return when nothing but the price was present.
 * @returns the name without a price segment.
 */
export function baseModelName(name, fallback = '') {
	const source = typeof name === 'string' ? name : '';
	const cleaned = source
		.replace(RUB_PRICE, ' ')
		.replace(IN_OUT_PRICE, ' ')
		.replace(/\s+/g, ' ')
		.replace(/\s*:\s*/g, ': ')
		.replace(/^[\s\-–—:|]+|[\s\-–—:|]+$/g, '')
		.trim();
	if (cleaned !== '') return cleaned;
	const tail = typeof fallback === 'string' ? fallback.trim() : '';
	return tail === '' ? 'model' : tail;
}

/** Format one rubles-per-million rate, dropping trailing zeros. */
export function formatRate(value) {
	if (typeof value !== 'number' || !Number.isFinite(value)) return null;
	return String(Math.round(value * 100) / 100);
}

/**
 * Format one per-token price entry as `in/out ₽` per million tokens.
 *
 * @param price - `{ prompt, completion }` in rubles per token.
 * @returns the label, or null when the entry has no finite rates.
 */
export function formatPrice(price) {
	if (price === null || typeof price !== 'object') return null;
	if (typeof price.prompt !== 'number' || !Number.isFinite(price.prompt)) return null;
	if (typeof price.completion !== 'number' || !Number.isFinite(price.completion)) return null;
	return `${formatRate(price.prompt * 1e6)}/${formatRate(price.completion * 1e6)} ₽`;
}

/**
 * Find the price for one provider model id.
 *
 * Prefer the exact `provider/id` key. PlusVibe publishes some models under a
 * namespaced address (e.g. `plusvibeapi/google/gemini-4-argon` for the model id
 * `gemini-4-argon`), so fall back to the shortest key ending in `/id` under
 * the same provider.
 *
 * @param prices - `{ models }` from `loadPrices`, or the models table itself.
 * @param provider - harness provider id.
 * @param id - model id as written in settings.
 * @returns the per-token price entry, or undefined when not priced.
 */
export function priceForModel(prices, provider, id) {
	const models = prices?.models ?? prices;
	if (models === null || typeof models !== 'object') return undefined;
	if (typeof provider !== 'string' || typeof id !== 'string' || id === '') return undefined;
	const exact = models[`${provider}/${id}`];
	if (exact !== undefined) return exact;
	const prefix = `${provider}/`;
	let best;
	for (const [key, price] of Object.entries(models)) {
		if (!key.startsWith(prefix)) continue;
		const bare = key.slice(prefix.length);
		if (bare === id || !bare.endsWith(`/${id}`)) continue;
		if (best === undefined || bare.length < best.length) best = { length: bare.length, price };
	}
	return best?.price;
}

/**
 * Copy one provider's model list with fresh price labels.
 *
 * Models without a price keep their current name; unmatched ids are counted so
 * the status line can say so. Unchanged entries are returned as the same
 * object reference.
 *
 * @param models - provider `models` array from settings.
 * @param provider - harness provider id.
 * @param prices - price table.
 * @returns `{ models, changed, unmatched }`.
 */
export function renameModels(models, provider, prices) {
	const list = Array.isArray(models) ? models : [];
	let changed = 0;
	let unmatched = 0;
	const next = list.map((entry) => {
		if (entry === null || typeof entry !== 'object' || typeof entry.id !== 'string') return entry;
		const price = priceForModel(prices, provider, entry.id);
		if (price === undefined) {
			unmatched += 1;
			return entry;
		}
		const suffix = formatPrice(price);
		if (suffix === null) {
			unmatched += 1;
			return entry;
		}
		const name = `${baseModelName(entry.name, entry.id)} — ${suffix}`;
		if (name === entry.name) return entry;
		changed += 1;
		return { ...entry, name };
	});
	return { models: next, changed, unmatched };
}

/**
 * Find the profile entry that owns the model catalog.
 *
 * The harness projects live config into `settings.describe()` descriptors, one
 * per configurable profile entry, keyed by entry id. The catalog lives in the
 * entry whose resolved value carries a `providers` object — normally the
 * `llm-pi-ai` entry, but a loader may mount it under a composed id
 * (`include:llm-pi-ai`), so match on the shape and prefer the canonical id.
 *
 * @param settings - the harness settings service.
 * @returns the descriptor, or `undefined` when the catalog is not configurable.
 */
export function catalogDescriptor(settings) {
	const rows = typeof settings.describe === 'function' ? settings.describe() : [];
	let fallback;
	for (const row of rows) {
		if (row === null || typeof row !== 'object') continue;
		const providers = row.value?.providers;
		if (providers === null || typeof providers !== 'object' || Array.isArray(providers)) continue;
		if (row.ns === LLM_SETTINGS_NAMESPACE) return row;
		if (fallback === undefined) fallback = row;
	}
	return fallback;
}

/**
 * Refresh model names for every managed provider through `settings.update`.
 *
 * Writes only when at least one label changed, so a scheduled run on a stable
 * catalog is a read-only settings access. The write carries the revision read
 * with the descriptor: a person editing providers meanwhile makes the harness
 * refuse the write instead of dropping their change. Returns a summary the settings card
 * shows: total changed labels, per-provider results, and an error string when
 * the catalog or settings service is unavailable.
 *
 * @param settings - the harness settings service.
 * @param prices - price table from `loadPrices`.
 * @returns `{ updated, providers, error? }`.
 */
export async function syncModelNames(settings, prices) {
	if (settings === undefined || settings === null
		|| typeof settings.describe !== 'function' || typeof settings.update !== 'function') {
		return { updated: 0, providers: [], error: 'settings service unavailable' };
	}
	const descriptor = catalogDescriptor(settings);
	const providers = descriptor?.value?.providers;
	if (providers === null || typeof providers !== 'object') {
		return { updated: 0, providers: [], error: 'llm-pi-ai settings unavailable' };
	}
	const patch = {};
	const summary = [];
	let updated = 0;
	for (const provider of MANAGED_PROVIDERS) {
		const entry = providers[provider];
		if (entry === null || typeof entry !== 'object' || !Array.isArray(entry.models)) continue;
		const result = renameModels(entry.models, provider, prices);
		summary.push({ provider, changed: result.changed, unmatched: result.unmatched });
		if (result.changed > 0) {
			patch[provider] = { models: result.models };
			updated += result.changed;
		}
	}
	if (Object.keys(patch).length > 0) {
		try {
			await settings.update(descriptor.ns, { providers: patch }, descriptor.revision);
		} catch (error) {
			if (error?.code === 'SETTINGS_CONFLICT') {
				return { updated: 0, providers: summary, error: 'the model catalog changed while it was being relabelled' };
			}
			throw error;
		}
	}
	return { updated, providers: summary };
}
