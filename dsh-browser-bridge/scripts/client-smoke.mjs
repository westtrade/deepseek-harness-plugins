/**
 * Client-bundle checks for `dsh-browser-bridge`.
 *
 * Evaluates `lib/client.js` the way the browser does — a CommonJS factory
 * registered on `window.__ModuleLoader__`, requiring only `react` — and asserts
 * the sidebar row, the panel page and the copy it needs.
 *
 * Run: `node scripts/client-smoke.mjs`
 */

import { readFile } from 'node:fs/promises';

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

/** Minimal React stand-in: the bundle only calls createElement and the hooks. */
const reactStub = {
	Fragment: 'Fragment',
	createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
	useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
	useEffect: () => {},
	useLayoutEffect: () => {},
	useCallback: (fn) => fn,
	useMemo: (fn) => fn(),
	useRef: (value) => ({ current: value })
};

/** A fake client context recording every registration. */
function fakeContext() {
	const registrations = [];
	const dictionaries = [];
	const effects = [];
	const injections = [];
	const languages = [];
	const ctx = {
		locale: {
			bind: () => (key) => key,
			addLanguage: (input) => {
				languages.push(input);
				return () => {};
			},
			register: (ns, dicts) => {
				dictionaries.push({ ns, dicts });
				return () => {};
			}
		},
		slots: {
			inject: (slot, callback) => {
				injections.push(slot);
				callback();
				return () => {};
			},
			register: (options, component) => {
				registrations.push({ options, component });
				return () => {};
			}
		},
		effect: (factory, label) => {
			effects.push(label);
			return factory();
		}
	};
	return { ctx, registrations, dictionaries, effects, injections, languages };
}

const source = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8');

let captured;
globalThis.window = {
	__ModuleLoader__: {
		load: (definition) => {
			captured = definition;
		}
	}
};

const requireShim = (specifier) => {
	if (specifier === 'react') return reactStub;
	throw new Error(`unexpected require(${specifier})`);
};
const factory = new Function('require', 'window', 'module', 'exports', source);
const moduleShim = { exports: {} };
factory(requireShim, globalThis.window, moduleShim, moduleShim.exports);

ok('bundle registered itself', captured !== undefined);
ok('module id matches the package', captured?.id === 'dsh-browser-bridge', captured?.id);

const bundle = captured.factory(requireShim);
ok('bundle exports apply', typeof bundle.apply === 'function');
ok('bundle exports inject', Array.isArray(bundle.inject));
ok('the bundle only needs slots and locale', JSON.stringify(bundle.inject) === JSON.stringify(['slots', 'locale']), JSON.stringify(bundle.inject));

const host = fakeContext();
bundle.apply(host.ctx);

/* ------------------------------------------------------------- sidebar row */

ok('the sidebar slot is claimed', host.injections.includes('sidebar.panellist'), JSON.stringify(host.injections));
const row = host.registrations.find((entry) => entry.options.name === 'sidebar.panellist');
ok('a sidebar row is registered', row !== undefined);
ok('the row id matches the panel key', row?.options.id === 'browser-bridge', row?.options.id);
ok('the row sorts after the other plugins', row?.options.order === 76, String(row?.options.order));
ok('the row label is translated', typeof row?.options.label === 'function' && row.options.label() === 'panel.title', String(row?.options.label?.()));
ok('the row has a glyph component', typeof row?.component === 'function');

/* -------------------------------------------------------------- panel page */

ok('the main slot is claimed', host.injections.includes('main'), JSON.stringify(host.injections));
const panel = host.registrations.find((entry) => entry.options.name === 'main');
ok('a panel page is registered', panel !== undefined);
ok('the panel key matches the row id', panel?.options.key === 'browser-bridge', panel?.options.key);
ok('the panel is localized through its own namespace', panel?.options.locale === 'browserBridge', panel?.options.locale);
ok('the panel is a component', typeof panel?.component === 'function');

/**
 * Walk an element tree the way React would, so a component that throws on
 * render is caught here rather than in the browser.
 */
function render(node, depth = 0) {
	if (node === null || node === undefined || node === false) return null;
	if (typeof node === 'string' || typeof node === 'number') return node;
	if (Array.isArray(node)) return node.map((child) => render(child, depth));
	if (typeof node === 'object' && typeof node.type === 'function') {
		if (depth > 40) return null;
		return render(node.type({ ...node.props, children: node.children }), depth + 1);
	}
	return node;
}

let rendered;
let renderError;
try {
	rendered = render(reactStub.createElement(panel.component, { t: (key) => key }));
} catch (error) {
	renderError = error;
}
ok('the panel renders without throwing', renderError === undefined, String(renderError?.stack ?? renderError));

let glyphError;
try {
	render(reactStub.createElement(row.component, {}));
} catch (error) {
	glyphError = error;
}
ok('the glyph renders without throwing', glyphError === undefined, String(glyphError?.stack ?? glyphError));

/** Every string in a rendered tree, for copy checks. */
function texts(node, out = []) {
	if (node === null || node === undefined || node === false) return out;
	if (typeof node === 'string' || typeof node === 'number') {
		out.push(String(node));
		return out;
	}
	if (Array.isArray(node)) {
		for (const child of node) texts(child, out);
		return out;
	}
	if (typeof node === 'object') {
		if (typeof node.type === 'function') return texts(node.type({ ...node.props, children: node.children }), out);
		for (const child of node.children ?? []) texts(child, out);
	}
	return out;
}

const shown = texts(rendered);
ok('the panel shows a title', shown.includes('panel.title'), shown.slice(0, 8).join(' | '));
ok('the panel explains how to install the extension', shown.some((text) => text.startsWith('install.')), shown.join(' | '));
ok('the panel lists the tools', shown.some((text) => text.startsWith('tool.')), shown.join(' | '));
ok('the panel reads the host status route', source.includes('/api/browser-bridge/status'));
ok('the panel can rotate the pairing key', source.includes('/api/browser-bridge/key') && /POST/u.test(source));
ok('the panel can move the screenshot folder', source.includes('/api/browser-bridge/settings'), 'no settings route in the bundle');
ok('the folder field is editable', /onChange: \(event\) => setShotsDraft\(event\.target\.value\)/u.test(source));
ok('polling does not overwrite a typed folder', /setShotsDraft\(\(current\) => \(current === null/u.test(source));
ok('the panel shows the default folder', source.includes('shotsDirDefault'));

/* --------------------------------------------------------------- the copy */

ok('three dictionaries are registered', host.dictionaries.length === 1
	&& ['en', 'ru', 'zh'].every((locale) => host.dictionaries[0].dicts[locale] !== undefined),
	JSON.stringify(Object.keys(host.dictionaries[0]?.dicts ?? {})));
ok('the namespace matches the injected locale', host.dictionaries[0]?.ns === 'browserBridge', host.dictionaries[0]?.ns);

const keys = Object.keys(host.dictionaries[0].dicts.en).sort();
ok('the title key exists', keys.includes('panel.title'), keys.join(','));
ok('the install steps exist', keys.includes('install.step1') && keys.includes('install.step4'), keys.join(','));
ok('every tool is described', ['status', 'tabs', 'history', 'bookmarks', 'read', 'snapshot', 'query', 'act', 'wait', 'eval', 'cdp', 'console', 'shot']
	.every((name) => keys.includes(`tool.${name}`)), keys.join(','));
ok('Russian covers every English key', keys.every((key) => host.dictionaries[0].dicts.ru[key] !== undefined),
	keys.filter((key) => host.dictionaries[0].dicts.ru[key] === undefined).join(','));
ok('Chinese covers every English key', keys.every((key) => host.dictionaries[0].dicts.zh[key] !== undefined),
	keys.filter((key) => host.dictionaries[0].dicts.zh[key] === undefined).join(','));
ok('Russian is added as a language pack', host.languages.some((language) => language.id === 'ru' && language.fallback === 'en'), JSON.stringify(host.languages));
ok('every effect is labelled', host.effects.every((label) => typeof label === 'string' && label.startsWith('browser-bridge:')), JSON.stringify(host.effects));

/* ------------------------------------------------------------ house rules */

ok('host calls are uncached', source.includes('cache: "no-store"'));
ok('no stylesheet is injected by the bundle', !source.includes('createElement("style"') && !source.includes('createElement(\'style\''));
ok('no portal is hand-rolled', !source.includes('createPortal'));
ok('the panel does not poll faster than a second', /POLL_MS = (1\d{3}|[2-9]\d{3})/u.test(source));

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
