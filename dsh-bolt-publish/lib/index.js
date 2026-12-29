import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

export const name = 'bolt-publish';
export const inject = ['llm', 'sessions', 'workingDirectory', 'webServer'];

export const STATE_PATH = '/api/bolt-publish/state';
export const PUBLISH_PATH = '/api/bolt-publish/publish';
const SCRIPT = fileURLToPath(new URL('../scripts/publish.sh', import.meta.url));

async function isBoltProject(cwd) {
	try {
		const composer = JSON.parse(await readFile(`${cwd}/composer.json`, 'utf8'));
		return Object.keys(composer.require ?? {}).some((name) => name.endsWith('/bolt'));
	} catch {
		return false;
	}
}

function run(command, args, cwd, signal) {
	return new Promise((resolve, reject) => {
		const child = spawn(command, args, {
			cwd, signal, shell: false,
			env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
		});
		let output = '';
		const collect = (chunk) => { output = `${output}${chunk}`.slice(-50000); };
		child.stdout.on('data', collect);
		child.stderr.on('data', collect);
		child.once('error', reject);
		child.once('close', (code) => resolve({ code, output: output.trim() }));
	});
}

async function publishScript(cwd, message, deploy, signal) {
	const result = await run(SCRIPT, [message, ...(deploy ? ['--deploy'] : [])], cwd, signal);
	if (result.code !== 0) throw new Error(result.output || `Bolt publish exited with code ${result.code}`);
	return { ok: true, output: result.output };
}

async function readBody(request) {
	if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
		throw new Error('Expected application/json');
	}
	const text = await request.text();
	if (text.length > 16384) throw new Error('Request body is too large');
	return JSON.parse(text);
}

function cleanCommitTitle(text) {
	const first = text.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? '';
	return first.replace(/^[-*\s]+/, '').replace(/^[`"']|[`"']$/g, '').slice(0, 200).trim();
}

async function generateCommitTitle(ctx, session, cwd, signal) {
	const status = await run('git', ['status', '--short'], cwd, signal);
	if (status.code !== 0) throw new Error(status.output || 'git status failed');
	if (status.output === '') return null;
	const diff = await run('git', ['diff', '--no-ext-diff', '--unified=3', 'HEAD', '--'], cwd, signal);
	const model = session.requestContext?.() ?? session.requestHeader?.().config;
	if (!model?.provider || !model?.model) throw new Error('The session has no selected model yet');
	const prompt = [
		'Write exactly one short Conventional Commit subject in English for this change.',
		'Output only the subject: no explanation, Markdown, quotes or trailing period.',
		'Base it on the actual status and diff. Use feat, fix, refactor, docs, test, chore or another suitable type.',
		'', '$ git status --short', status.output, '', '$ git diff HEAD',
		diff.code === 0 && diff.output ? diff.output.slice(0, 40000) : '(diff unavailable; infer from status only)'
	].join('\n');
	let answer = '';
	for await (const chunk of ctx.llm.stream({
		provider: model.provider,
		model: model.model,
		messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
		system: 'You name Git commits. Never run tools or perform Git operations; return only one commit subject.',
		temperature: 0.2,
		maxTokens: 80,
		sessionId: session.id,
		signal
	})) {
		if (chunk.type === 'text-delta') answer += chunk.text;
		if (chunk.type === 'finish' && (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted')) {
			throw new Error(chunk.reason.failure?.message || 'Commit title generation failed');
		}
	}
	const title = cleanCommitTitle(answer);
	if (!title) throw new Error('The model returned an empty commit title');
	return title;
}

export function apply(ctx) {
	const { sessions, workingDirectory, webServer } = ctx;
	const publishing = new Set();

	function resolve(id) {
		const session = sessions.get(id);
		if (!session) throw Object.assign(new Error('Session not found'), { status: 404 });
		return session;
	}

	ctx.effect(() => webServer.register({
		auth: 'required', kind: 'exact', path: STATE_PATH,
		resource: async (request) => {
			try {
				const id = new URL(request.url).searchParams.get('sessionId') ?? '';
				const session = resolve(id);
				return Response.json({ bolt: await isBoltProject(workingDirectory.get(session)) }, {
					headers: { 'cache-control': 'no-store' }
				});
			} catch (error) {
				return Response.json({ error: error.message }, { status: error.status ?? 500 });
			}
		}
	}), 'bolt-publish: project detection');

	ctx.effect(() => webServer.register({
		auth: 'required', kind: 'exact', path: PUBLISH_PATH,
		resource: async (request) => {
			if (request.method !== 'POST') return Response.json({ error: 'Method not allowed' }, { status: 405 });
			let id = '';
			try {
				const body = await readBody(request);
				id = typeof body.sessionId === 'string' ? body.sessionId : '';
				const session = resolve(id);
				if (publishing.has(id)) return Response.json({ error: 'Publication is already running' }, { status: 409 });
				publishing.add(id);
				try {
					const cwd = workingDirectory.get(session);
					if (!await isBoltProject(cwd)) return Response.json({ error: 'Not a Bolt project' }, { status: 400 });
					const message = await generateCommitTitle(ctx, session, cwd, request.signal);
					if (message === null) return Response.json({ ok: true, changed: false, output: 'No changes to publish.' });
					const result = await publishScript(cwd, message, body.deploy === true, request.signal);
					return Response.json({ ...result, changed: true, message }, { headers: { 'cache-control': 'no-store' } });
				} finally {
					publishing.delete(id);
				}
			} catch (error) {
				return Response.json({ ok: false, error: error.message }, { status: error.status ?? 500 });
			}
		}
	}), 'bolt-publish: direct publish');
}
