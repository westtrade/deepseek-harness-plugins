import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8');
let definition;
globalThis.window = { __ModuleLoader__: { load: (value) => { definition = value; } } };
new Function('require', 'window', 'module', 'exports', source)(() => {}, globalThis.window, { exports: {} }, {});
let stateIndex = 0;
const react = {
	createElement: (type, props, ...children) => ({ type, props, children }),
	useState: (initial) => [stateIndex++ === 0 ? true : initial, () => {}],
	useEffect: () => {}
};
const api = definition.factory((name) => {
	assert.equal(name, 'react');
	return react;
});
assert.equal(definition.id, 'dsh-bolt-publish');
assert.deepEqual(api.inject, ['slots']);
assert.equal('promptFor' in api, false);

let component;
api.apply({
	effect: (factory) => factory(),
	slots: {
		inject: (_name, callback) => callback(),
		register: (_options, value) => { component = value; return () => {}; }
	}
});
const calls = [];
globalThis.fetch = async (url, options) => {
	calls.push({ url, options });
	return { ok: true, json: async () => ({ ok: true, changed: true, message: 'feat: direct publish' }) };
};
stateIndex = 0;
const view = component({ sessionId: 's1' });
const buttons = view.children.flat(Infinity).filter((child) => child?.type === 'button');
assert.equal(buttons.length, 2);
await buttons[1].props.onClick();
assert.equal(calls.length, 1);
assert.equal(calls[0].url, '/api/bolt-publish/publish');
assert.deepEqual(JSON.parse(calls[0].options.body), { sessionId: 's1', deploy: true });
assert.equal(calls[0].options.headers['content-type'], 'application/json');
console.log('dsh-bolt-publish client: OK');
