/**
 * Shared helpers for the two browser tests.
 *
 * `e2e-test.mjs` drives the extension against a stand-in DSH host; `live-test.mjs`
 * drives it against a real `dsh` process. Both need the same three things: a
 * fixture site to act on, a DevTools-protocol client, and a browser that will
 * actually load an unpacked extension.
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';

export const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* ---------------------------------------------------------------- fixtures */

const FIXTURE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Fixture page</title></head>
<body>
	<h1>Fixture heading</h1>
	<p>A paragraph with <a href="/second">Second page</a> linked.</p>
	<form action="/done" method="get">
		<label for="q">Query</label>
		<input id="q" name="q" placeholder="type here">
		<select name="pick"><option value="a">A</option><option value="b">B</option></select>
		<input type="checkbox" name="agree" aria-label="Agree">
		<button type="submit">Search</button>
	</form>
	<button id="local" type="button">Just a button</button>
	<div style="height:2200px">tall</div>
	<script>console.log('fixture ready');</script>
</body></html>`;

const SECOND = '<!doctype html><html><head><title>Second page</title></head><body><h1>Second page</h1></body></html>';
const DONE = '<!doctype html><html><head><title>Done</title></head><body><h1>Done</h1><p id="echo"></p></body></html>';

/** Serve the fixture page, `/second` and `/done` on an ephemeral loopback port. */
export async function serveFixture() {
	const server = createServer((req, res) => {
		const url = new URL(req.url ?? '/', 'http://localhost');
		res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
		if (url.pathname === '/second') {
			res.end(SECOND);
			return;
		}
		if (url.pathname === '/done') {
			res.end(DONE.replace('<p id="echo"></p>', `<p id="echo">q=${url.searchParams.get('q') ?? ''}</p>`));
			return;
		}
		res.end(FIXTURE);
	});
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	return { server, port: server.address().port };
}

/* --------------------------------------------------------------------- CDP */

/** A tiny DevTools-protocol client: enough to evaluate one expression. */
export async function cdpClient(wsUrl) {
	const socket = new WebSocket(wsUrl);
	const pending = new Map();
	let seq = 0;
	await new Promise((resolve, reject) => {
		socket.on('open', resolve);
		socket.on('error', reject);
	});
	socket.on('message', (raw) => {
		const message = JSON.parse(String(raw));
		if (message.id === undefined) return;
		const waiter = pending.get(message.id);
		if (waiter === undefined) return;
		pending.delete(message.id);
		if (message.error !== undefined) waiter.reject(new Error(String(message.error.message ?? 'cdp error')));
		else waiter.resolve(message.result);
	});
	const send = (method, params = {}) => new Promise((resolve, reject) => {
		const id = (seq += 1);
		pending.set(id, { resolve, reject });
		socket.send(JSON.stringify({ id, method, params }));
	});
	return { send, close: () => socket.close() };
}

/* --------------------------------------------------------------- the browser */

/**
 * A browser that will actually load an unpacked extension.
 *
 * Branded Google Chrome ignores `--load-extension` from version 137 on, so a
 * plain `google-chrome` is not good enough: the run needs Chromium or Chrome for
 * Testing, which is what Playwright caches. `CHROME_BIN` wins when it is set.
 */
export function findBrowser() {
	const version = (binary) => {
		try {
			return execFileSync(binary, ['--version'], { encoding: 'utf8', timeout: 20_000 }).trim();
		} catch {
			return '';
		}
	};
	const candidates = [];
	if (typeof process.env.CHROME_BIN === 'string' && process.env.CHROME_BIN !== '') candidates.push(process.env.CHROME_BIN);
	const playwright = path.join(homedir(), '.cache', 'ms-playwright');
	if (existsSync(playwright)) {
		const builds = readdirSync(playwright).filter((name) => name.startsWith('chromium-')).sort().reverse();
		for (const build of builds) {
			for (const dir of ['chrome-linux64', 'chrome-linux']) {
				const binary = path.join(playwright, build, dir, 'chrome');
				if (existsSync(binary)) candidates.push(binary);
			}
		}
	}
	for (const dir of ['/usr/bin', '/usr/local/bin', '/snap/bin', '/opt/google/chrome']) {
		for (const name of ['chromium', 'chromium-browser', 'chrome', 'google-chrome']) {
			const binary = path.join(dir, name);
			if (existsSync(binary)) candidates.push(binary);
		}
	}
	for (const binary of candidates) {
		const text = version(binary);
		if (/Chromium|for Testing/iu.test(text)) return { binary, version: text };
	}
	return undefined;
}

/**
 * The id of an unpacked extension: the first 32 hex nibbles of
 * `sha256(absolute path)`, each mapped from 0-f to a-p.
 */
export function extensionIdOf(buildDir) {
	return [...createHash('sha256').update(buildDir).digest('hex').slice(0, 32)]
		.map((nibble) => String.fromCharCode(97 + Number.parseInt(nibble, 16)))
		.join('');
}
