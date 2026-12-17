/**
 * Durable link table for the master-chat plugin.
 *
 * One JSON file holds one record per chat this plugin created: who its parent
 * is, which folder it works in, how deep it sits, and the last thing it said.
 * The file is the only state the plugin has, so a restart keeps the team
 * together — the chats themselves live in the harness's own session store.
 *
 * Writes are coalesced and atomic: several tool calls in one turn patch the
 * table in memory and one rename lands the result, so a crash never leaves a
 * half-written file behind.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

/** The file format this module writes. */
const VERSION = 1;

/** Statuses a link may carry. */
const STATUSES = new Set(['idle', 'running']);

/** Bound on the stored preview, so the table stays small. */
export const PREVIEW_MAX_CHARS = 1200;

/** Bound on the stored question, so a runaway chat cannot bloat the table. */
export const QUESTION_MAX_CHARS = 2000;

/** Bound on a chat's role, which is a line or two of instruction. */
export const ROLE_MAX_CHARS = 400;

/**
 * Coerce one stored record into the shape the rest of the plugin relies on.
 *
 * A file edited by hand, or written by an older version, must not take the
 * plugin down: every field is checked and a bad one is replaced by its default
 * rather than throwing on load.
 *
 * @param raw - one entry from the file.
 * @returns a normalized record, or undefined when it has no usable id.
 */
function normalizeLink(raw) {
	if (raw === null || typeof raw !== 'object') return undefined;
	if (typeof raw.id !== 'string' || raw.id === '') return undefined;
	if (typeof raw.parentId !== 'string' || raw.parentId === '') return undefined;
	const status = STATUSES.has(raw.status) ? raw.status : 'idle';
	return {
		id: raw.id,
		parentId: raw.parentId,
		title: typeof raw.title === 'string' && raw.title !== '' ? raw.title : undefined,
		// Who the chat is: a free-text role the person or the model wrote.
		role: typeof raw.role === 'string' && raw.role.trim() !== '' ? raw.role.trim().slice(0, ROLE_MAX_CHARS) : undefined,
		// Whether the role has already travelled with a message. A chat created
		// with a role but no task gets it in front of the first message instead.
		roleSent: raw.roleSent === true,
		workspace: typeof raw.workspace === 'string' ? raw.workspace : undefined,
		depth: Number.isInteger(raw.depth) && raw.depth >= 0 ? raw.depth : 1,
		preset: typeof raw.preset === 'string' && raw.preset !== '' ? raw.preset : undefined,
		provider: typeof raw.provider === 'string' ? raw.provider : undefined,
		model: typeof raw.model === 'string' ? raw.model : undefined,
		status,
		preview: typeof raw.preview === 'string' ? raw.preview.slice(0, PREVIEW_MAX_CHARS) : undefined,
		lastError: typeof raw.lastError === 'string' ? raw.lastError : undefined,
		// A question the chat asked its creator and is still waiting on. Kept in
		// the table so the panel and a restarted master both see who is waiting.
		pendingQuestion:
			typeof raw.pendingQuestion === 'string' && raw.pendingQuestion !== ''
				? raw.pendingQuestion.slice(0, QUESTION_MAX_CHARS)
				: undefined,
		askedAt: Number.isFinite(raw.askedAt) ? raw.askedAt : undefined,
		// The sequence number of the last question already forwarded, so one
		// answer cannot wake the creator twice, and so a restart does not repeat it.
		forwardedSeq: Number.isInteger(raw.forwardedSeq) ? raw.forwardedSeq : undefined,
		questionsAsked: Number.isInteger(raw.questionsAsked) && raw.questionsAsked >= 0 ? raw.questionsAsked : undefined,
		origin: raw.origin === 'ui' ? 'ui' : 'tool',
		createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : 0,
		updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0
	};
}

/**
 * Open the link table.
 *
 * @param options.file - absolute path of the JSON file.
 * @param options.now - clock, injectable for tests.
 * @returns the store.
 */
export async function openChatStore({ file, now = () => Date.now() }) {
	/** @type {Map<string, ReturnType<typeof normalizeLink>>} */
	const links = new Map();
	let loadError;

	try {
		const parsed = JSON.parse(await readFile(file, 'utf8'));
		const entries = Array.isArray(parsed?.links) ? parsed.links : [];
		for (const entry of entries) {
			const link = normalizeLink(entry);
			if (link !== undefined) links.set(link.id, link);
		}
	} catch (error) {
		// A missing file is the first run, not a failure. Anything else (corrupt
		// JSON, unreadable directory) is reported once and then ignored: losing the
		// table must not stop the plugin from creating new chats.
		if (error?.code !== 'ENOENT') loadError = error;
	}

	/** The in-flight write, if any. */
	let writing;
	/** Whether a change arrived while a write was in flight. */
	let dirty = false;
	/** The last write that failed, when one did. */
	let writeError;

	/** Land the current snapshot atomically. */
	async function writeSnapshot() {
		await mkdir(dirname(file), { recursive: true });
		const body = `${JSON.stringify({ version: VERSION, links: [...links.values()] }, undefined, 2)}\n`;
		const temporary = `${file}.${process.pid}.${now().toString(36)}.tmp`;
		await writeFile(temporary, body, 'utf8');
		await rename(temporary, file);
	}

	/**
	 * Ask for a write, coalescing every change made in the same tick.
	 *
	 * A change that arrives while the file is being written marks the table
	 * dirty, and the loop writes again — otherwise the last patch of a turn could
	 * be lost to a slower disk.
	 *
	 * @returns the promise of the write that covers this change.
	 */
	function save() {
		if (writing !== undefined) {
			dirty = true;
			return writing;
		}
		writing = (async () => {
			try {
				do {
					dirty = false;
					// One turn's worth of patches should land as one file.
					await new Promise((resolve) => setImmediate(resolve));
					await writeSnapshot();
				} while (dirty);
			} finally {
				writing = undefined;
			}
		})();
		return writing;
	}

	/**
	 * Ask for a write without waiting for it.
	 *
	 * A tool call must not block on the disk, and a failed write must not turn
	 * into an unhandled rejection that kills the harness — it is remembered on
	 * the store instead, where `flush()` callers and the plugin can see it.
	 */
	function schedule() {
		save().catch((error) => {
			writeError = error;
		});
	}

	return {
		/** Where the table lives. */
		file,
		/** The load failure, when the existing file could not be read. */
		loadError,
		/** The last failed write, when one happened. */
		get writeError() {
			return writeError;
		},

		/** Every record, newest change first. */
		list() {
			return [...links.values()].sort((left, right) => right.updatedAt - left.updatedAt);
		},

		/** One record by chat id. */
		get(id) {
			return typeof id === 'string' ? links.get(id) : undefined;
		},

		/** The chats one chat created, oldest first. */
		childrenOf(parentId) {
			return [...links.values()]
				.filter((link) => link.parentId === parentId)
				.sort((left, right) => left.createdAt - right.createdAt);
		},

		/**
		 * Every chat below one chat, depth-first.
		 *
		 * @param parentId - the root of the walk.
		 * @returns records in creation order, each carrying its own depth.
		 */
		descendantsOf(parentId) {
			const out = [];
			const seen = new Set([parentId]);
			const walk = (id) => {
				for (const link of this.childrenOf(id)) {
					// A hand-edited file could contain a cycle; never loop forever.
					if (seen.has(link.id)) continue;
					seen.add(link.id);
					out.push(link);
					walk(link.id);
				}
			};
			walk(parentId);
			return out;
		},

		/** The chat a record hangs under, when that chat is itself ours. */
		parentOf(id) {
			const link = links.get(id);
			return link === undefined ? undefined : links.get(link.parentId);
		},

		/**
		 * Insert or replace one record.
		 *
		 * @param record - the full record.
		 * @returns the stored record.
		 */
		upsert(record) {
			const link = normalizeLink(record);
			if (link === undefined) throw new Error('a chat link needs an id and a parent id');
			if (link.createdAt === 0) link.createdAt = now();
			link.updatedAt = now();
			links.set(link.id, link);
			schedule();
			return link;
		},

		/**
		 * Change some fields of an existing record.
		 *
		 * @param id - chat id.
		 * @param fields - the fields to replace.
		 * @returns the updated record, or undefined when it is not ours.
		 */
		patch(id, fields) {
			const current = links.get(id);
			if (current === undefined) return undefined;
			const next = normalizeLink({ ...current, ...fields, id: current.id, parentId: current.parentId, createdAt: current.createdAt });
			next.updatedAt = now();
			links.set(id, next);
			schedule();
			return next;
		},

		/** Drop one record. */
		remove(id) {
			if (!links.delete(id)) return false;
			schedule();
			return true;
		},

		/** Wait for every pending write to land. */
		async flush() {
			await save();
		}
	};
}
