/**
 * Bookmarks: the tree, search, folders, and create/update/remove.
 */
import { browser } from 'wxt/browser';
import type { Browser } from 'wxt/browser';
import { MethodError } from './protocol';
import { clamp, normalizeUrl, toInt } from './util';

/** The fields of a bookmark node worth sending. */
function nodeToJson(node: Browser.bookmarks.BookmarkTreeNode): Record<string, unknown> {
	return {
		id: node.id,
		title: node.title ?? '',
		url: node.url,
		children: node.children === undefined ? undefined : node.children.map(nodeToJson)
	};
}

/** A folder flattened for `bookmarks.folders`. */
interface FlatFolder {
	id: string;
	title: string;
	path: string;
}

/** Walk the tree, collecting folders with a readable path. */
function collectFolders(nodes: Browser.bookmarks.BookmarkTreeNode[], prefix: string, out: FlatFolder[]): void {
	for (const node of nodes) {
		if (node.url !== undefined) continue;
		const title = node.title === '' ? '(untitled folder)' : node.title;
		const path = prefix === '' ? title : `${prefix} / ${title}`;
		out.push({ id: node.id, title, path });
		collectFolders(node.children ?? [], path, out);
	}
}

/** `bookmarks.tree`. */
async function tree(params: Record<string, unknown>): Promise<unknown> {
	const id = typeof params.id === 'string' && params.id !== '' ? params.id : undefined;
	const nodes = id === undefined
		? await browser.bookmarks.getTree()
		: await browser.bookmarks.getSubTree(id);
	return { tree: nodes.map(nodeToJson) };
}

/** `bookmarks.search`. */
async function search(params: Record<string, unknown>): Promise<unknown> {
	const query = typeof params.query === 'string' ? params.query : '';
	const limit = clamp(toInt(params.limit, 50), 1, 500);
	const nodes = await browser.bookmarks.search(query === '' ? {} : { query });
	return { items: nodes.slice(0, limit).map(nodeToJson) };
}

/** `bookmarks.folders`. */
async function folders(params: Record<string, unknown>): Promise<unknown> {
	const limit = clamp(toInt(params.limit, 200), 1, 500);
	const [root] = await browser.bookmarks.getTree();
	const out: FlatFolder[] = [];
	collectFolders(root?.children ?? [], '', out);
	return { items: out.slice(0, limit) };
}

/** `bookmarks.create`. */
async function create(params: Record<string, unknown>): Promise<unknown> {
	const title = typeof params.title === 'string' ? params.title : '';
	const url = typeof params.url === 'string' && params.url !== '' ? normalizeUrl(params.url) : undefined;
	if (title === '' && url === undefined) throw new MethodError('create needs a title or a url', 'bad-params');
	const details: Browser.bookmarks.CreateDetails = { title };
	if (url !== undefined) details.url = url;
	if (typeof params.parentId === 'string' && params.parentId !== '') {
		details.parentId = params.parentId;
	} else {
		// Chrome's "other bookmarks" folder is the polite default for an agent.
		const [root] = await browser.bookmarks.getTree();
		const other = root?.children?.find((child) => child.id === '2') ?? root?.children?.[1] ?? root;
		if (other?.id !== undefined) details.parentId = other.id;
	}
	const node = await browser.bookmarks.create(details);
	return { node: nodeToJson(node) };
}

/** `bookmarks.update`. */
async function update(params: Record<string, unknown>): Promise<unknown> {
	const id = typeof params.id === 'string' ? params.id : '';
	if (id === '') throw new MethodError('update needs the bookmark id', 'bad-params');
	const changes: Browser.bookmarks.UpdateChanges = {};
	if (typeof params.title === 'string') changes.title = params.title;
	if (typeof params.url === 'string' && params.url !== '') changes.url = normalizeUrl(params.url);
	const node = await browser.bookmarks.update(id, changes);
	return { node: nodeToJson(node) };
}

/** `bookmarks.remove`. */
async function remove(params: Record<string, unknown>): Promise<unknown> {
	const id = typeof params.id === 'string' ? params.id : '';
	if (id === '') throw new MethodError('remove needs the bookmark id', 'bad-params');
	const [node] = await browser.bookmarks.get(id);
	const isFolder = node?.url === undefined;
	if (isFolder && params.recursive !== false) {
		await browser.bookmarks.removeTree(id);
	} else {
		await browser.bookmarks.remove(id);
	}
	return { removed: id };
}

/** Every bookmark method, by wire name. */
export const bookmarkMethods = {
	'bookmarks.tree': tree,
	'bookmarks.search': search,
	'bookmarks.folders': folders,
	'bookmarks.create': create,
	'bookmarks.update': update,
	'bookmarks.remove': remove
};
