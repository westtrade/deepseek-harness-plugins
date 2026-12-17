/**
 * Contract check between the two halves.
 *
 * The host plugin calls the extension by method name over a websocket; nothing
 * in either package's types knows about the other, so the names are the whole
 * contract. This reads both source trees and fails when the host asks for a
 * method the extension does not implement, or when the protocol constants the
 * two sides hard-code have drifted apart.
 *
 * The host plugin is optional here: the extension can be built on its own, and
 * then only the local half of the check runs.
 *
 * Run: `node scripts/contract-test.mjs`
 */

import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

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

const here = path.dirname(new URL(import.meta.url).pathname);
const extensionLib = path.join(here, '..', 'lib');
const hostLib = path.join(here, '..', '..', 'dsh-browser-bridge', 'lib');

/** Every source file of a directory, as `{name, text}`. */
async function sources(directory) {
	const names = (await readdir(directory)).filter((name) => name.endsWith('.ts') || name.endsWith('.js'));
	const out = [];
	for (const name of names) out.push({ name, text: await readFile(path.join(directory, name), 'utf8') });
	return out;
}

/* --------------------------------------------------- methods the host calls */

const hostFiles = await sources(hostLib).catch(() => undefined);
if (hostFiles === undefined) {
	console.log('the host plugin is not next to this package: skipping the cross-check');
}

const called = new Set();
for (const { text } of hostFiles ?? []) {
	for (const match of text.matchAll(/call\(\s*exec,\s*'([a-z]+\.[a-z]+)'/gu)) called.add(match[1]);
	// One call site builds its method name from the action: `tabs.${action}`.
	// The cases it can carry are the ones listed right above it.
	for (const match of text.matchAll(/call\(\s*exec,\s*`tabs\.\$\{action\}`/gu)) {
		const above = text.slice(Math.max(0, match.index - 900), match.index);
		for (const label of above.matchAll(/case '([a-z]+)':/gu)) called.add(`tabs.${label[1]}`);
	}
}

/* ---------------------------------------------- methods the extension serves */

const served = new Set();
const extensionSources = await sources(extensionLib);
for (const { text } of extensionSources) {
	for (const match of text.matchAll(/^\s*'([a-z]+\.[a-z]+)':/gmu)) served.add(match[1]);
}

ok('the extension serves at least thirty methods', served.size >= 30, String(served.size));
if (hostFiles !== undefined) {
	ok('the host calls at least thirty methods', called.size >= 30, String(called.size));
	const missing = [...called].filter((method) => !served.has(method)).sort();
	ok('every method the host calls exists in the extension', missing.length === 0, missing.join(', '));
}

/* -------------------------------------------------- protocol constants */

const bridgeSource = hostFiles?.find((file) => file.name === 'bridge.js')?.text ?? '';
const protocolSource = extensionSources.find((file) => file.name === 'protocol.ts')?.text ?? '';
const connectionSource = extensionSources.find((file) => file.name === 'connection.ts')?.text ?? '';

const hostProtocol = /PROTOCOL_VERSION = (\d+)/u.exec(bridgeSource)?.[1];
const extensionProtocol = /PROTOCOL_VERSION = (\d+)/u.exec(protocolSource)?.[1];
ok('both sides agree on the protocol version', hostProtocol !== undefined && hostProtocol === extensionProtocol, `${String(hostProtocol)} vs ${String(extensionProtocol)}`);

const hostHello = /HELLO_TIMEOUT_MS = ([\d_]+)/u.exec(bridgeSource)?.[1];
const extensionHello = /HELLO_TIMEOUT_MS = ([\d_]+)/u.exec(connectionSource)?.[1];
ok('both sides agree on the hello timeout', hostHello !== undefined && hostHello.replaceAll('_', '') === extensionHello?.replaceAll('_', ''), `${String(hostHello)} vs ${String(extensionHello)}`);

if (hostFiles !== undefined) {
	ok('the host pings to keep the socket alive', /HEARTBEAT_MS/u.test(bridgeSource));
	ok('the extension answers pings', /on\('ping'|'pong'|pong/iu.test(connectionSource) || /ws\.(addEventListener|on)/u.test(connectionSource));
	const hostAll = (hostFiles ?? []).map((file) => file.text).join('\n');
	for (const code of ['4001', '4002', '4003']) {
		ok(`close code ${code} is understood by both sides`, hostAll.includes(code) && connectionSource.includes(code));
	}
	ok('the host checks the key before the handshake', /401 Unauthorized/u.test(bridgeSource));
	ok('the extension sends a hello first', /type: 'hello'|type: "hello"/u.test(connectionSource));
	ok('the extension sends a pairing key in the query', /searchParams\.set\('key'|searchParams\.set\("key"|\?key=/u.test(connectionSource));
}

/* -------------------------------------------------------------- the entrypoints */

const root = path.join(here, '..');
const manifestCheck = async () => {
	const config = await readFile(path.join(root, 'wxt.config.ts'), 'utf8');
	ok('the manifest asks for tabs', config.includes("'tabs'"));
	ok('the manifest asks for history', config.includes("'history'"));
	ok('the manifest asks for bookmarks', config.includes("'bookmarks'"));
	ok('the manifest asks for scripting', config.includes("'scripting'"));
	ok('the manifest asks for sessions (closed tabs)', config.includes("'sessions'"));
	ok('the manifest asks for the debugger, on chromium only', /debugger/u.test(config) && /chromium/u.test(config));
	ok('the manifest asks for all urls', config.includes('<all_urls>'));
	ok('the extension has a background entrypoint', (await readdir(path.join(root, 'entrypoints'))).includes('background.ts'));
	ok('the extension has an options page', (await readdir(path.join(root, 'entrypoints', 'options'))).includes('index.html'));
};
await manifestCheck();

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
