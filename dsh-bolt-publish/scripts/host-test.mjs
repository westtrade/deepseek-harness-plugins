import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply, STATE_PATH, PUBLISH_PATH } from '../lib/index.js';

const root = await mkdtemp(join(tmpdir(), 'dsh-bolt-publish-'));
const originalPath = process.env.PATH;
const originalLog = process.env.PUBLISH_LOG;

try {
	const project = join(root, 'project');
	const bin = join(root, 'bin');
	const log = join(root, 'calls.log');
	await mkdir(project);
	await mkdir(bin);
	await writeFile(join(project, 'composer.json'), JSON.stringify({ require: { 'bolt/bolt': '^1.0' } }));
	await writeFile(join(bin, 'git'), `#!/bin/sh
printf 'git' >> "$PUBLISH_LOG"
for arg do printf ' <%s>' "$arg" >> "$PUBLISH_LOG"; done
printf '\\n' >> "$PUBLISH_LOG"
if [ "$1" = status ]; then printf ' M README.md\\n'; fi
if [ "$1" = diff ] && [ "$2" = --cached ]; then exit 1; fi
if [ "$1" = diff ]; then printf 'diff --git a/README.md b/README.md\\n+publish buttons\\n'; fi
`);
	await writeFile(join(bin, 'make'), `#!/bin/sh\nprintf 'make' >> "$PUBLISH_LOG"\nfor arg do printf ' <%s>' "$arg" >> "$PUBLISH_LOG"; done\nprintf '\\n' >> "$PUBLISH_LOG"\n`);
	await chmod(join(bin, 'git'), 0o755);
	await chmod(join(bin, 'make'), 0o755);
	process.env.PATH = `${bin}:${originalPath}`;
	process.env.PUBLISH_LOG = log;

	const routes = new Map();
	const llmCalls = [];
	let titleCount = 0;
	const session = {
		id: 'session-1',
		requestContext: () => ({ provider: 'deepseek', model: 'model-current' })
	};
	const ctx = {
		llm: {
			stream: async function* (options) {
				llmCalls.push(options);
				titleCount += 1;
				yield { type: 'text-delta', text: `${titleCount === 1 ? 'feat: add direct buttons' : 'fix: deploy directly'}\nExplanation is ignored` };
				yield { type: 'finish', reason: { kind: 'stop' } };
			}
		},
		sessions: { get: (id) => id === session.id ? session : undefined },
		workingDirectory: { get: () => project },
		webServer: { register: (route) => { routes.set(route.path, route); return () => {}; } },
		effect: (factory) => factory()
	};
	apply(ctx);

	const stateRoute = routes.get(STATE_PATH);
	const publishRoute = routes.get(PUBLISH_PATH);
	assert.equal(stateRoute.auth, 'required');
	assert.equal(publishRoute.auth, 'required');
	const state = await stateRoute.resource(new Request(`http://local${STATE_PATH}?sessionId=session-1`));
	assert.deepEqual(await state.json(), { bolt: true });
	assert.equal((await stateRoute.resource(new Request(`http://local${STATE_PATH}?sessionId=missing`))).status, 404);
	assert.equal((await publishRoute.resource(new Request(`http://local${PUBLISH_PATH}`))).status, 405);

	const post = (deploy = false) => publishRoute.resource(new Request(`http://local${PUBLISH_PATH}`, {
		method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: session.id, deploy })
	}));
	const pushed = await post(false);
	assert.equal(pushed.status, 200);
	assert.deepEqual(await pushed.json(), { ok: true, changed: true, message: 'feat: add direct buttons', output: '' });
	const deployed = await post(true);
	assert.equal(deployed.status, 200);
	assert.equal((await deployed.json()).message, 'fix: deploy directly');
	assert.equal(llmCalls.length, 2);
	assert.equal(llmCalls[0].provider, 'deepseek');
	assert.equal(llmCalls[0].model, 'model-current');
	assert.equal(llmCalls[0].sessionId, session.id);
	assert.match(llmCalls[0].messages[0].content[0].text, /\+publish buttons/);
	assert.equal(llmCalls[0].tools, undefined);

	const calls = await readFile(log, 'utf8');
	assert.match(calls, /git <add> <-A>/);
	assert.match(calls, /git <commit> <-m> <feat: add direct buttons>/);
	assert.match(calls, /git <commit> <-m> <fix: deploy directly>/);
	assert.equal((calls.match(/^git <push>$/gm) ?? []).length, 2);
	assert.equal((calls.match(/^make <deploy>$/gm) ?? []).length, 1);
	assert.ok(calls.lastIndexOf('git <push>') < calls.lastIndexOf('make <deploy>'));

	await writeFile(join(project, 'composer.json'), JSON.stringify({ require: {} }));
	assert.equal((await post(false)).status, 400);
	console.log('dsh-bolt-publish host: OK');
} finally {
	process.env.PATH = originalPath;
	if (originalLog === undefined) delete process.env.PUBLISH_LOG;
	else process.env.PUBLISH_LOG = originalLog;
	await rm(root, { recursive: true, force: true });
}
