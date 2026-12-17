/**
 * Turning a screenshot the extension captured into something a model can see.
 *
 * The extension hands back a `data:` URL. That is written to a file first (so
 * the person can find it afterwards, and so a failed attachment never loses the
 * picture), then — only when the route of the calling chat accepts images — the
 * same bytes are registered with the attachment store and rendered as a real
 * image block beside the text envelope.
 *
 * `read_image` in `@deepseek-ai/dsh-tool-fs` is the reference for both halves:
 * the envelope text, the image-block shape, and the capability gate.
 */
import { access, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** Where `$DSH_HOME` is, following the same rule as the rest of the harness. */
export function dshHome() {
	const configured = process.env.DSH_HOME;
	if (typeof configured === 'string' && configured !== '') return configured;
	const home = process.env.HOME ?? process.env.USERPROFILE ?? '';
	return home === '' ? '.dsh' : path.join(home, '.dsh');
}

/** The directory screenshots are written to. */
export function shotsDirectory(config) {
	const configured = config?.shotsDir;
	if (typeof configured === 'string' && configured !== '') return path.resolve(configured);
	return defaultShotsDirectory();
}

/** The folder used when nothing is configured or saved. */
export function defaultShotsDirectory() {
	return path.join(dshHome(), 'browser-shots');
}

/** Where the panel's saved preferences live. */
export function settingsFile() {
	return path.join(dshHome(), 'browser-bridge-settings.json');
}

/** Read the saved preferences; a missing or broken file reads as empty. */
export async function readSettings(file) {
	try {
		const parsed = JSON.parse(await readFile(file, 'utf8'));
		return parsed !== null && typeof parsed === 'object' ? parsed : {};
	} catch {
		return {};
	}
}

/** Merge one patch into the saved preferences and return the merged object. */
export async function writeSettings(file, patch) {
	const next = { ...(await readSettings(file)), ...patch };
	await mkdir(path.dirname(file), { recursive: true });
	await writeFile(file, `${JSON.stringify(next, null, 2)}\n`);
	return next;
}

/**
 * Prove a directory can hold screenshots before it is saved.
 *
 * A path that only looks writable is worse than no setting at all: the failure
 * would surface later, in the middle of a capture. So create it and write one
 * scratch file, then remove it.
 *
 * @param dir - the absolute directory to check.
 * @returns the resolved directory.
 * @throws when the directory cannot be created or written.
 */
export async function checkDirectory(dir) {
	const resolved = path.resolve(dir);
	await mkdir(resolved, { recursive: true });
	const probe = path.join(resolved, `.write-check-${process.pid}`);
	try {
		await writeFile(probe, 'ok');
		await access(probe);
	} finally {
		await unlink(probe).catch(() => {});
	}
	return resolved;
}

/** A file name that sorts by time and names the tab it came from. */
export function shotName(tabId) {
	const now = new Date();
	const pad = (value) => String(value).padStart(2, '0');
	const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
	return `shot-${stamp}${tabId === undefined ? '' : `-tab${tabId}`}`;
}

/** The extension's `data:` URL split into media type and bytes. */
export function decodeDataUrl(dataUrl) {
	if (typeof dataUrl !== 'string') throw new Error('the browser returned no image data');
	const match = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl);
	if (match === null) throw new Error('the browser returned image data that is not a base64 data URL');
	const mediaType = match[1].toLowerCase();
	const data = Buffer.from(match[2], 'base64');
	if (data.length === 0) throw new Error('the browser returned an empty screenshot');
	return { mediaType, data };
}

/** The file extension for a media type. */
function extensionFor(mediaType) {
	if (mediaType === 'image/jpeg') return 'jpg';
	if (mediaType === 'image/webp') return 'webp';
	return 'png';
}

/**
 * Write one screenshot to disk.
 *
 * @param options.dir - the directory to write into.
 * @param options.dataUrl - the extension's `data:` URL.
 * @param options.name - the file stem, without extension.
 * @returns the path, bytes and media type.
 */
export async function writeScreenshot(options) {
	const { mediaType, data } = decodeDataUrl(options.dataUrl);
	await mkdir(options.dir, { recursive: true });
	const file = path.join(options.dir, `${options.name}.${extensionFor(mediaType)}`);
	await writeFile(file, data);
	return { path: file, data, mediaType, bytes: data.length };
}

/** Resolve one optional harness service, from an injected capture or the context. */
function service(ctx, injected, name) {
	if (injected !== undefined) return injected;
	try {
		return ctx.get?.(name);
	} catch {
		return undefined;
	}
}

/**
 * Whether the chat that called a tool can actually receive an image.
 *
 * Returns `capable: null` when the route cannot be resolved at all — the caller
 * then keeps the file path and says nothing about capability, rather than
 * claiming the model cannot see images.
 *
 * @param ctx - the plugin context.
 * @param services.injected - `{ llm }` captured through `ctx.inject`.
 * @param exec - the tool execution context.
 * @returns `{ capable, provider, model, reason }`.
 */
export async function imageCapability(ctx, services, exec) {
	let provider;
	let model;
	try {
		const routed = exec?.agent?.session?.requestHeader?.()?.config;
		provider = routed?.provider ?? exec?.agent?.options?.provider;
		model = routed?.model ?? exec?.agent?.options?.model;
	} catch {
		provider = exec?.agent?.options?.provider;
		model = exec?.agent?.options?.model;
	}
	const llm = service(ctx, services?.llm, 'llm');
	if (provider === undefined || model === undefined || llm === undefined) {
		return { capable: null, provider: provider ?? null, model: model ?? null, reason: 'the model route could not be resolved' };
	}
	try {
		const info = await llm.resolveModelInfo(provider, model, exec?.signal);
		const modalities = info?.inputModalities;
		if (!Array.isArray(modalities)) {
			return { capable: null, provider, model, reason: 'the provider declares no input modalities' };
		}
		return {
			capable: modalities.includes('image'),
			provider,
			model,
			reason: modalities.includes('image') ? undefined : `model "${model}" does not declare image input`
		};
	} catch (error) {
		return { capable: null, provider, model, reason: `the model route could not be inspected: ${String(error?.message ?? error)}` };
	}
}

/**
 * Register a screenshot with the attachment store, when the route accepts it.
 *
 * A refusal is not an error: the screenshot is on disk either way, and the tool
 * result says so. Only a store that exists and then throws is worth reporting.
 *
 * @param options.ctx - the plugin context.
 * @param options.services - injected `{ llm, attachments }`.
 * @param options.exec - the tool execution context.
 * @param options.shot - `{ path, data, mediaType, bytes, width, height }`.
 * @param options.name - the attachment name.
 * @returns `{ image, reason }` — `image` is the value `read_image` returns.
 */
export async function attachScreenshot(options) {
	const attachments = service(options.ctx, options.services?.attachments, 'attachments');
	if (attachments === undefined || typeof attachments.saveImage !== 'function') {
		return { image: undefined, reason: 'no attachment store is mounted, so the image is on disk only' };
	}
	const capability = await imageCapability(options.ctx, options.services, options.exec);
	if (capability.capable === false) {
		return { image: undefined, reason: `${capability.reason}, so the image is on disk only` };
	}
	const limits = attachments.imageLimits;
	if (Array.isArray(limits?.mediaTypes) && !limits.mediaTypes.includes(options.shot.mediaType)) {
		return { image: undefined, reason: `${options.shot.mediaType} is not accepted by this deployment, so the image is on disk only` };
	}
	if (Number.isInteger(limits?.maxImageBytes) && options.shot.bytes > limits.maxImageBytes) {
		return { image: undefined, reason: `the image is ${options.shot.bytes} bytes, over this deployment's ${limits.maxImageBytes}-byte limit, so it is on disk only` };
	}
	let ref;
	try {
		ref = await attachments.saveImage({
			data: options.shot.data,
			mediaType: options.shot.mediaType,
			name: path.basename(options.shot.path)
		});
	} catch (error) {
		return { image: undefined, reason: `the image could not be attached (${String(error?.message ?? error)}), so it is on disk only` };
	}
	return {
		image: {
			attachmentId: ref.attachmentId,
			mediaType: ref.mediaType ?? options.shot.mediaType,
			bytes: ref.bytes ?? options.shot.bytes,
			width: ref.width ?? options.shot.width,
			height: ref.height ?? options.shot.height,
			...(ref.name === undefined ? {} : { name: ref.name }),
			...(ref.originalDimensions === undefined ? {} : { originalDimensions: { ...ref.originalDimensions } })
		}
	};
}

/** The text envelope that rides beside an image block, in `read_image`'s shape. */
export function imageEnvelope(displayPath, image, note) {
	const scaled = image.originalDimensions === undefined
		? ''
		: ` (downscaled from ${image.originalDimensions.width}x${image.originalDimensions.height} px; multiply coordinates by ${(image.originalDimensions.width / image.width).toFixed(2)} to locate features in the original file)`;
	return [
		`<path>${displayPath}</path>`,
		'<type>image</type>',
		'<content>',
		`${image.mediaType} image, ${image.width}x${image.height} px, ${image.bytes} bytes${scaled}`,
		...(note === undefined ? [] : [note]),
		'</content>'
	].join('\n');
}

/** The attachment reference an image block carries. */
export function imageRef(image) {
	return {
		attachmentId: image.attachmentId,
		mediaType: image.mediaType,
		bytes: image.bytes,
		width: image.width,
		height: image.height,
		...(image.name === undefined ? {} : { name: image.name }),
		...(image.originalDimensions === undefined ? {} : { originalDimensions: { ...image.originalDimensions } })
	};
}
