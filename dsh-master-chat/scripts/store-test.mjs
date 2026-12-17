/**
 * Store tests: the durable link table.
 *
 * The table is the only state the plugin keeps, so these cases cover the two
 * things that would hurt most in production — a record surviving a restart
 * intact, and a bad or half-written file never taking the plugin down.
 */
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PREVIEW_MAX_CHARS, QUESTION_MAX_CHARS, ROLE_MAX_CHARS, openChatStore } from '../lib/store.js';
import { assert, assertEqual, assertRejects, run, test } from './assert.mjs';

/** A throwaway directory per test. */
async function tempDir() {
	return await mkdtemp(path.join(tmpdir(), 'master-chat-store-'));
}

/**
 * Flush pending writes before removing the directory.
 *
 * A test that removed its directory first would race the store's coalesced
 * write and fail with ENOTEMPTY — noise that says nothing about the store.
 */
async function cleanup(store, dir) {
	await store.flush().catch(() => {});
	await rm(dir, { recursive: true, force: true });
}

test('a first run has no records and no load error', async () => {
	const dir = await tempDir();
	const store = await openChatStore({ file: path.join(dir, 'links.json') });
	assertEqual(store.list(), [], 'empty table');
	assert(store.loadError === undefined, 'a missing file is not a load error');
	assertEqual(store.get('session-chat-x'), undefined, 'unknown id');
	await cleanup(store, dir);
});

test('upsert stores a record and get finds it', async () => {
	const dir = await tempDir();
	const store = await openChatStore({ file: path.join(dir, 'links.json'), now: () => 1_000 });
	const link = store.upsert({ id: 'session-chat-a', parentId: 'root', title: 'Research', workspace: '/tmp/w', depth: 1 });
	assertEqual(link.id, 'session-chat-a', 'id');
	assertEqual(link.status, 'idle', 'a new record is idle');
	assertEqual(link.createdAt, 1_000, 'createdAt defaults to now');
	assertEqual(store.get('session-chat-a').title, 'Research', 'stored title');
	assertEqual(store.get('nope'), undefined, 'unknown id');
	await cleanup(store, dir);
});

test('a record needs both an id and a parent id', async () => {
	const dir = await tempDir();
	const store = await openChatStore({ file: path.join(dir, 'links.json') });
	await assertRejects(() => store.upsert({ id: 'a' }), /needs an id and a parent id/, 'no parent');
	await assertRejects(() => store.upsert({ parentId: 'a' }), /needs an id and a parent id/, 'no id');
	await assertRejects(() => store.upsert({ id: '', parentId: 'a' }), /needs an id and a parent id/, 'empty id');
	await cleanup(store, dir);
});

test('list is newest change first, children are oldest first', async () => {
	const dir = await tempDir();
	let clock = 10;
	const store = await openChatStore({ file: path.join(dir, 'links.json'), now: () => (clock += 1) });
	store.upsert({ id: 'session-chat-a', parentId: 'root', depth: 1 });
	store.upsert({ id: 'session-chat-b', parentId: 'root', depth: 1 });
	store.upsert({ id: 'session-chat-c', parentId: 'root', depth: 1 });
	assertEqual(store.list().map((link) => link.id), ['session-chat-c', 'session-chat-b', 'session-chat-a'], 'list order');
	assertEqual(store.childrenOf('root').map((link) => link.id), ['session-chat-a', 'session-chat-b', 'session-chat-c'], 'children order');
	await cleanup(store, dir);
});

test('descendantsOf walks the whole subtree depth-first', async () => {
	const dir = await tempDir();
	const store = await openChatStore({ file: path.join(dir, 'links.json') });
	store.upsert({ id: 'session-chat-a', parentId: 'root', depth: 1 });
	store.upsert({ id: 'session-chat-b', parentId: 'root', depth: 1 });
	store.upsert({ id: 'session-chat-a1', parentId: 'session-chat-a', depth: 2 });
	store.upsert({ id: 'session-chat-a2', parentId: 'session-chat-a', depth: 2 });
	store.upsert({ id: 'session-chat-a1x', parentId: 'session-chat-a1', depth: 3 });
	assertEqual(
		store.descendantsOf('root').map((link) => link.id),
		['session-chat-a', 'session-chat-a1', 'session-chat-a1x', 'session-chat-a2', 'session-chat-b'],
		'descendant order'
	);
	assertEqual(store.childrenOf('session-chat-a1x'), [], 'a leaf has no children');
	assertEqual(store.parentOf('session-chat-a1x').id, 'session-chat-a1', 'parent lookup');
	assertEqual(store.parentOf('root'), undefined, 'the root is not ours');
	await cleanup(store, dir);
});

test('a cycle in a hand-edited file does not hang the walk', async () => {
	const dir = await tempDir();
	const file = path.join(dir, 'links.json');
	await writeFile(
		file,
		JSON.stringify({
			version: 1,
			links: [
				{ id: 'session-chat-a', parentId: 'session-chat-b', depth: 1 },
				{ id: 'session-chat-b', parentId: 'session-chat-a', depth: 2 }
			]
		}),
		'utf8'
	);
	const store = await openChatStore({ file });
	assertEqual(store.descendantsOf('session-chat-a').map((link) => link.id), ['session-chat-b'], 'one visit per record');
	await cleanup(store, dir);
});

test('patch replaces fields and keeps identity', async () => {
	const dir = await tempDir();
	let clock = 100;
	const store = await openChatStore({ file: path.join(dir, 'links.json'), now: () => (clock += 1) });
	store.upsert({ id: 'session-chat-a', parentId: 'root', title: 'One', depth: 1 });
	const patched = store.patch('session-chat-a', { status: 'running', preview: 'working on it' });
	assertEqual(patched.status, 'running', 'patched status');
	assertEqual(patched.title, 'One', 'untouched field survives');
	assert(patched.updatedAt > patched.createdAt, 'updatedAt moves forward');
	assertEqual(store.patch('session-chat-missing', { status: 'idle' }), undefined, 'patching an unknown id is a no-op');
	await store.flush();
	await cleanup(store, dir);
});

test('remove drops one record', async () => {
	const dir = await tempDir();
	const store = await openChatStore({ file: path.join(dir, 'links.json') });
	store.upsert({ id: 'session-chat-a', parentId: 'root', depth: 1 });
	assertEqual(store.remove('session-chat-a'), true, 'removed');
	assertEqual(store.remove('session-chat-a'), false, 'second remove is a no-op');
	assertEqual(store.list(), [], 'table is empty');
	await cleanup(store, dir);
});

test('records survive a restart with their fields intact', async () => {
	const dir = await tempDir();
	const file = path.join(dir, 'links.json');
	const store = await openChatStore({ file, now: () => 500 });
	store.upsert({
		id: 'session-chat-a',
		parentId: 'session-master',
		title: 'Build the parser',
		role: 'parser maintainer',
		roleSent: true,
		workspace: '/tmp/project',
		depth: 2,
		preset: 'default',
		provider: 'deepseek',
		model: 'deepseek-chat',
		origin: 'ui',
		status: 'running',
		preview: 'halfway there',
		pendingQuestion: 'Which folder?',
		askedAt: 480,
		forwardedSeq: 12,
		questionsAsked: 3
	});
	await store.flush();

	const reopened = await openChatStore({ file });
	const link = reopened.get('session-chat-a');
	assertEqual(link.title, 'Build the parser', 'title');
	assertEqual(link.role, 'parser maintainer', 'role');
	assertEqual(link.roleSent, true, 'the role was already delivered');
	assertEqual(link.workspace, '/tmp/project', 'workspace');
	assertEqual(link.depth, 2, 'depth');
	assertEqual(link.preset, 'default', 'preset');
	assertEqual(link.model, 'deepseek-chat', 'model');
	assertEqual(link.origin, 'ui', 'origin');
	assertEqual(link.status, 'running', 'status');
	assertEqual(link.preview, 'halfway there', 'preview');
	// A restart must not forget who is waiting for an answer, nor repeat a
	// question the master has already been told about.
	assertEqual(link.pendingQuestion, 'Which folder?', 'the pending question survives');
	assertEqual(link.askedAt, 480, 'and when it was asked');
	assertEqual(link.forwardedSeq, 12, 'the forwarded question is remembered');
	assertEqual(link.questionsAsked, 3, 'and how many were asked');
	assert(reopened.loadError === undefined, 'a readable file has no load error');
	await cleanup(store, dir);
});

test('a patch made while a write is in flight still lands', async () => {
	const dir = await tempDir();
	const file = path.join(dir, 'links.json');
	const store = await openChatStore({ file });
	store.upsert({ id: 'session-chat-a', parentId: 'root', depth: 1 });
	const writing = store.flush();
	// The second change arrives after the write started; it must not be lost.
	store.patch('session-chat-a', { preview: 'late answer' });
	await writing;
	const reopened = await openChatStore({ file });
	assertEqual(reopened.get('session-chat-a').preview, 'late answer', 'late patch survived');
	await cleanup(store, dir);
});

test('the write is atomic and leaves no temporary file behind', async () => {
	const dir = await tempDir();
	const file = path.join(dir, 'links.json');
	const store = await openChatStore({ file });
	store.upsert({ id: 'session-chat-a', parentId: 'root', depth: 1 });
	await store.flush();
	const entries = await readdir(dir);
	assertEqual(entries, ['links.json'], 'only the table is left');
	const body = JSON.parse(await readFile(file, 'utf8'));
	assertEqual(body.version, 1, 'version is written');
	assertEqual(body.links.length, 1, 'one record is written');
	await cleanup(store, dir);
});

test('a corrupt file is reported once and then ignored', async () => {
	const dir = await tempDir();
	const file = path.join(dir, 'links.json');
	await writeFile(file, '{ this is not json', 'utf8');
	const store = await openChatStore({ file });
	assert(store.loadError !== undefined, 'the load error is surfaced');
	assertEqual(store.list(), [], 'a corrupt table reads as empty');
	// Losing the table must not stop new chats from working.
	store.upsert({ id: 'session-chat-a', parentId: 'root', depth: 1 });
	await store.flush();
	const reopened = await openChatStore({ file });
	assertEqual(reopened.get('session-chat-a').parentId, 'root', 'the table is usable again');
	await cleanup(store, dir);
});

test('a bad entry is dropped instead of failing the whole load', async () => {
	const dir = await tempDir();
	const file = path.join(dir, 'links.json');
	await writeFile(
		file,
		JSON.stringify({
			version: 1,
			links: [
				{ id: 'session-chat-a', parentId: 'root', depth: 1 },
				{ id: 'session-chat-broken' },
				null,
				'not a record',
				{ id: 'session-chat-c', parentId: 'root', depth: 'deep', status: 'exploded', createdAt: 'yesterday' }
			]
		}),
		'utf8'
	);
	const store = await openChatStore({ file });
	assertEqual(store.list().map((link) => link.id).sort(), ['session-chat-a', 'session-chat-c'], 'good entries survive');
	const salvaged = store.get('session-chat-c');
	assertEqual(salvaged.depth, 1, 'a bad depth falls back to 1');
	assertEqual(salvaged.status, 'idle', 'an unknown status falls back to idle');
	assertEqual(salvaged.createdAt, 0, 'a bad timestamp falls back to 0');
	await cleanup(store, dir);
});

test('a stored preview is bounded', async () => {
	const dir = await tempDir();
	const store = await openChatStore({ file: path.join(dir, 'links.json') });
	store.upsert({ id: 'session-chat-a', parentId: 'root', depth: 1, preview: 'x'.repeat(PREVIEW_MAX_CHARS * 2) });
	assertEqual(store.get('session-chat-a').preview.length, PREVIEW_MAX_CHARS, 'preview is truncated');
	await cleanup(store, dir);
});

test('a stored role is trimmed and bounded', async () => {
	const dir = await tempDir();
	const store = await openChatStore({ file: path.join(dir, 'links.json') });
	store.upsert({ id: 'session-chat-a', parentId: 'root', depth: 1, role: '  reviewer  ' });
	assertEqual(store.get('session-chat-a').role, 'reviewer', 'the role is trimmed');
	store.upsert({ id: 'session-chat-b', parentId: 'root', depth: 1, role: 'r'.repeat(ROLE_MAX_CHARS * 2) });
	assertEqual(store.get('session-chat-b').role.length, ROLE_MAX_CHARS, 'a long role is truncated');
	store.upsert({ id: 'session-chat-c', parentId: 'root', depth: 1, role: '   ' });
	assertEqual(store.get('session-chat-c').role, undefined, 'a blank role is dropped');
	assertEqual(store.get('session-chat-a').roleSent, false, 'a role starts undelivered');
	await cleanup(store, dir);
});

test('a stored question is bounded and cleared cleanly', async () => {
	const dir = await tempDir();
	const store = await openChatStore({ file: path.join(dir, 'links.json') });
	store.upsert({ id: 'session-chat-a', parentId: 'root', depth: 1, pendingQuestion: 'q'.repeat(QUESTION_MAX_CHARS * 2), askedAt: 10 });
	assertEqual(store.get('session-chat-a').pendingQuestion.length, QUESTION_MAX_CHARS, 'the question is truncated');
	store.patch('session-chat-a', { pendingQuestion: undefined, askedAt: undefined });
	assertEqual(store.get('session-chat-a').pendingQuestion, undefined, 'a patch clears the question');
	assertEqual(store.get('session-chat-a').askedAt, undefined, 'and its timestamp');
	await cleanup(store, dir);
});

await run('store');
