/**
 * The `master` agent preset is a YAML composition, and the only thing that can
 * really load it is the harness. This test therefore checks the file itself —
 * the rows that must be there, the rows that must not, and the metadata beside
 * it — without pulling in a YAML parser the plugin does not ship.
 *
 * The rule the row lists encode: a master hands work to CHATS, so the direct
 * subagent rows are absent; a master still has to check the team's work and run
 * scripted sweeps, so the shell, `workflow` and `ralph` stay.
 */

import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { assert, assertEqual, run, test } from './assert.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PRESET_DIR = join(HERE, '..', 'presets', 'master');

const composition = await readFile(join(PRESET_DIR, 'agent.cordis.yml'), 'utf8');
const metadata = await readFile(join(PRESET_DIR, 'preset.yml'), 'utf8');

/** The same file with comment lines dropped, so prose cannot satisfy a check. */
const active = composition
	.split('\n')
	.filter((line) => !line.trimStart().startsWith('#'))
	.join('\n');

/**
 * Top-level rows, in file order. The composition is a flat YAML list, so a row
 * starts at column 0 with `- id:` and its `name:` is the next line that is
 * indented by exactly two spaces.
 */
function topLevelRows(source) {
	const rows = [];
	const lines = source.split('\n');
	for (let index = 0; index < lines.length; index += 1) {
		const match = /^- id: (.+)$/.exec(lines[index]);
		if (match === null) continue;
		let name;
		for (let next = index + 1; next < lines.length; next += 1) {
			if (/^- id: /.test(lines[next])) break;
			const nameMatch = /^ {2}name: (.+)$/.exec(lines[next]);
			if (nameMatch !== null) {
				name = nameMatch[1].trim().replace(/^'|'$/g, '');
				break;
			}
		}
		rows.push({ id: match[1].trim(), name });
	}
	return rows;
}

/** Every `name:` in the file, nested rows included. */
function allNames(source) {
	return [...source.matchAll(/^\s*(?: {2})*name: '?([^'\n]+)'?$/gm)].map((match) => match[1].trim());
}

const rows = topLevelRows(composition);

test('the preset is a flat list of rows with names', () => {
	assert(rows.length >= 15, `expected at least 15 rows, got ${rows.length}`);
	for (const row of rows) assert(typeof row.name === 'string' && row.name !== '', `row "${row.id}" has no name`);
});

test('every row is a harness package or a cordis group', () => {
	for (const name of allNames(composition)) {
		assert(
			name.startsWith('@deepseek-ai/') || name === 'cordis:group',
			`row name "${name}" is neither a harness package nor a cordis group`
		);
	}
});

test('the master keeps a shell, a workflow engine and ralph', () => {
	for (const id of ['tool-bash', 'tool-pwsh', 'tool-jobs', 'automation', 'tool-workflow', 'tool-ralph', 'workflow-worker-thread']) {
		assert(active.includes(`- id: ${id}`), `the composition has no "${id}" row`);
	}
	// `run_in_background` resolves through the jobs registry, so a shell without
	// these controls is a trap rather than a feature.
	assert(/id: tool-bash\n {2}name: '@deepseek-ai\/dsh-tool-bash'/.test(active), 'tool-bash lost its package');
	assert(/isolate:\n\s+workflowEngine: true/.test(active), 'the automation group does not isolate the workflow engine');
});

test('the master has no direct subagent rows', () => {
	const names = allNames(composition);
	assert(!names.some((name) => name === '@deepseek-ai/dsh-tool-subagent'), 'the composition registers a subagent tool');
	assert(!active.includes('tool-subagent-fork'), 'the composition registers a subagent fork');
	assert(!active.includes('toolName: subagent'), 'the composition names a subagent tool');
});

test('the master still has the tools it needs to manage', () => {
	for (const id of ['persona', 'agent-instructions', 'tool-fs', 'tool-fs-search', 'tool-skill', 'tool-ask-user', 'tool-todo', 'tool-web']) {
		assert(active.includes(`- id: ${id}`), `the composition has no "${id}" row`);
	}
	// Goals, plan mode and compaction are what keep a long management session
	// from turning into one unbounded turn.
	for (const id of ['command-goal', 'tool-goal', 'plan-mode', 'compaction-basic', 'tool-result-pruner']) {
		assert(active.includes(`- id: ${id}`), `the composition has no "${id}" row`);
	}
});

test('the persona tells the model to hand work to chats, not to subagents', () => {
	const persona = rows.find((row) => row.id === 'persona');
	assert(persona?.name === '@deepseek-ai/dsh-persona', 'the first row is not the persona');
	assert(/master agent of a team of chats/.test(composition), 'the persona does not say what the agent is');
	for (const tool of ['chat_create', 'chat_send', 'chat_wait', 'chat_read', 'chat_list', 'chat_stop', 'chat_ask', 'chat_notify']) {
		assert(composition.includes(tool), `the persona never mentions ${tool}`);
	}
	assert(/no subagent tool in your catalog/.test(composition), 'the persona does not say the subagent tool is absent');
	assert(/shell, workflow and ralph/.test(composition), 'the persona does not mention the shell, workflow and ralph');
	// The cron tools are registered by the cron plugin, so the persona has to
	// teach the ownership rule rather than rely on the catalog.
	assert(/cron_update/.test(composition) && /all: true/.test(composition), 'the persona does not explain schedule ownership');
});

test('the composition is indentation-safe YAML', () => {
	assert(!composition.includes('\t'), 'the composition contains a tab, which YAML forbids');
	assert(!/\n {1}(?=[a-z])/.test(composition), 'the composition has a one-space indent');
	assert(composition.endsWith('\n'), 'the composition does not end with a newline');
});

test('the metadata names the preset for the person', () => {
	assertEqual(/^name: (.+)$/m.exec(metadata)?.[1], 'Мастер', 'the preset has the wrong display name');
	assertEqual(/^order: (.+)$/m.exec(metadata)?.[1], '0', 'the master preset should sort first');
	assert(/^description: .{40,}$/m.test(metadata), 'the preset description is missing or too short');
});

await run('preset');
