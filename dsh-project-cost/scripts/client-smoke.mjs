/**
 * Wiring smoke test for the client bundle: loads `lib/client.js` in a stubbed
 * module-loader environment (fake `react`, fake slot/locale services) and
 * asserts the two registrations the GUI expects — the panel icon (carrying the
 * total) and the `main` keyed body — plus the `inject` list.
 *
 *   node scripts/client-smoke.mjs
 *
 * @module dsh-project-cost/scripts/client-smoke
 */

import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// --- stub platform modules -------------------------------------------------
const calls = [];
const fakeReact = {
	createElement: (type, props, ...children) => ({ type, props, children }),
	useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
	useEffect: () => {},
	useRef: (initial) => ({ current: initial }),
	useCallback: (fn) => fn,
	useMemo: (fn) => fn()
};

function fakeRequire(spec) {
	if (spec === 'react') return fakeReact;
	throw new Error(`unexpected require("${spec}") — client bundles may only use baseline modules`);
}

// --- stub loader facade ----------------------------------------------------
let loaded;
const sandbox = {
	window: {
		__ModuleLoader__: {
			load(entry) {
				loaded = entry;
			}
		}
	},
	// The bundle references document only in other packages' CSS blocks; ours
	// never touches it, but keep a guard surface anyway.
	document: undefined
};
vm.createContext(sandbox);
vm.runInContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), sandbox);

if (loaded === undefined) throw new Error('client bundle never called __ModuleLoader__.load');
if (loaded.id !== 'dsh-project-cost') throw new Error(`wrong module id: ${loaded.id}`);

const mod = loaded.factory(fakeRequire);
if (typeof mod.apply !== 'function') throw new Error('bundle exports no apply');
if (!Array.isArray(mod.inject)) throw new Error('bundle exports no inject');

// --- stub client context ---------------------------------------------------
const effects = [];
const registrations = [];
const dictionaries = [];
const ctx = {
	effect(fn, label) {
		effects.push(label);
		fn();
		return () => {};
	},
	locale: {
		bind(ns) {
			return (key, params) => (params === undefined ? key : `${key}:${JSON.stringify(params)}`);
		},
		register(ns, dicts) {
			dictionaries.push({ ns, locales: Object.keys(dicts), copy: dicts });
			return () => {};
		}
	},
	slots: {
		inject(slot, factory) {
			const registration = factory();
			registrations.push({ slot, ...registration.options, component: registration.component });
			return () => {};
		},
		register(options, component) {
			return { options, component };
		}
	},
	layout: {
		selectPanel(id) {
			calls.push(`selectPanel:${id}`);
		}
	}
};

mod.apply(ctx);

// --- assertions ------------------------------------------------------------
const expected = [
	['sidebar.panellist', 'project-cost'],
	['main', 'project-cost'],
	['conversation.input.dock', 'project-cost-context'],
	['settings.section', 'project-cost']
];
if (registrations.some((entry) => entry.slot === 'sidebar.footer.action')) {
	throw new Error('the sidebar footer link must stay removed — its total moved into the panel icon row');
}
for (const [slot, id] of expected) {
	const hit = registrations.find((entry) => entry.slot === slot && (entry.id === id || entry.key === id));
	if (hit === undefined) throw new Error(`missing registration for ${slot} → ${id}`);
}
const main = registrations.find((entry) => entry.slot === 'main');
if (main.key !== 'project-cost') throw new Error('main panel key must be project-cost');
const panel = registrations.find((entry) => entry.slot === 'sidebar.panellist');
if (typeof panel.label !== 'function' && typeof panel.label !== 'string') throw new Error('panel label must be a string or thunk');
const dicts = dictionaries.find((entry) => entry.ns === 'projectCost');
if (dicts === undefined || !dicts.locales.includes('en') || !dicts.locales.includes('zh')) {
	throw new Error('locale dictionaries must register en and zh under projectCost');
}
if (!mod.inject.includes('slots') || !mod.inject.includes('locale')) {
	throw new Error(`inject list incomplete: ${mod.inject.join(', ')}`);
}
if (!effects.includes('project-cost: tree badges') || !effects.includes('project-cost: chat badges')) {
	throw new Error(`badge decorators must start: got [${effects.join(', ')}]`);
}
if (!effects.includes('project-cost: context cost dock')) {
	throw new Error(`the context cost dock must register: got [${effects.join(', ')}]`);
}
// The dock lives in the chat's bottom panel, so it must read the same context
// projection the shipped meter does, and price at the prompt rate.
const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
for (const needle of ['useProjection("contextPressure")', 'useProjection("modelSelection")', 'tokens * price.prompt']) {
	if (!source.includes(needle)) throw new Error(`context cost dock must contain: ${needle}`);
}
if (!source.includes('"context.cost"') || !source.includes('"context.tokens"')) {
	throw new Error('context cost copy keys must exist in both dictionaries');
}
// The sidebar row can show only the summed balance, so the per-provider split
// lives in its hover text — built from the balance parts, not from the summed
// number (which could not name a provider).
for (const needle of ['balanceTitle(state.balanceParts)', 'row.setAttribute("title", split)', 'store.balanceParts = balance.parts']) {
	if (!source.includes(needle)) throw new Error(`balance split must reach the row tooltip: ${needle}`);
}
if (!effects.includes('project-cost: settings section')) {
	throw new Error(`the plugin settings section must register: got [${effects.join(', ')}]`);
}
const settingsCard = registrations.find((entry) => entry.slot === 'settings.section');
if (settingsCard.id !== 'project-cost') throw new Error('settings section id must equal the Host settings namespace (project-cost)');
if (typeof settingsCard.label !== 'function') throw new Error('settings section label must follow the locale (a thunk)');
if (typeof settingsCard.component !== 'function') throw new Error('settings section must have a component');
for (const needle of ['MODEL_NAMES_URL', 'callModelNames("GET")', 'callModelNames("POST", { cron: state.draft })', 'callModelNames("POST", { refresh: true })']) {
	if (!source.includes(needle)) throw new Error(`settings card must contain: ${needle}`);
}
// The sidebar refresh button must also refresh the model price labels; the
// one-minute timer calls loadReport() bare and must not rewrite the catalog.
for (const needle of ['refreshModelNames()', 'loadReport({ refreshModels: true })', 'options?.refreshModels === true']) {
	if (!source.includes(needle)) throw new Error(`manual refresh must refresh model names: ${needle}`);
}
const manualRefresh = source.split('refreshModels: true').length - 1;
if (manualRefresh < 3) throw new Error(`both manual refresh buttons and the key handler must request model refresh: ${manualRefresh}`);
if (source.includes('setInterval(() => loadReport({ refreshModels: true })')) {
	throw new Error('the automatic timer must not refresh model price labels');
}
const enKeys = Object.keys(dicts.copy.en).sort();
const zhKeys = Object.keys(dicts.copy.zh).sort();
if (enKeys.length !== zhKeys.length || enKeys.some((key, index) => key !== zhKeys[index])) {
	throw new Error(`locale dictionaries must have equal key sets: en=${enKeys.length}, zh=${zhKeys.length}`);
}
for (const key of ['settings.title', 'settings.hint', 'settings.cron', 'settings.cronHint', 'settings.nextRun', 'settings.lastSync', 'settings.never', 'settings.refreshNow', 'settings.refreshing', 'settings.saved', 'settings.refreshed', 'settings.unmatched', 'settings.lastError', 'settings.save', 'settings.saving', 'settings.discard', 'settings.unsaved', 'settings.expand', 'settings.collapse']) {
	if (!(key in dicts.copy.en) || !(key in dicts.copy.zh)) throw new Error(`missing model names copy key: ${key}`);
}

console.log('client wiring OK');
console.log('  module id :', loaded.id);
console.log('  inject    :', mod.inject.join(', '));
console.log('  effects   :', effects.join(' | '));
for (const entry of registrations) console.log('  registered:', entry.slot, '→', entry.key ?? entry.id);
