/**
 * Screenshots.
 *
 * Three shapes are supported: the viewport, the whole scrollable page, and one
 * element. Chromium goes through CDP, which can capture a background tab and a
 * region larger than the window; Firefox only offers `captureVisibleTab`, so it
 * gets the viewport and a note saying so.
 *
 * Every image is re-encoded to stay well under the 1 MB websocket frame budget:
 * first the requested format, then JPEG, then progressively smaller, so a huge
 * page still comes back as a usable picture instead of a dropped connection.
 */
import { browser } from 'wxt/browser';
import { captureScreenshot, pageMetrics } from './cdp';
import { pageRect } from './page';
import { MethodError } from './protocol';
import { clamp, optionalString, resolveTab, resolveScriptableTab, toInt } from './util';

/** Hard ceiling for one image, chosen to stay below the 1 MB frame limit. */
const BYTE_BUDGET = 480_000;
/** Longest side we ever send, so the model's image budget is respected. */
const MAX_DIMENSION = 2048;
/** Pixel ceiling: beyond this, downscaling costs nothing the model can see. */
const MAX_PIXELS = 3_600_000;

interface Encoded {
	dataUrl: string;
	bytes: number;
	mediaType: string;
	width: number;
	height: number;
}

function hasChromiumDebugger(): boolean {
	return (browser as unknown as { debugger?: unknown }).debugger !== undefined;
}

function toBase64(bytes: Uint8Array): string {
	let binary = '';
	const step = 0x8000;
	for (let index = 0; index < bytes.length; index += step) {
		binary += String.fromCharCode(...bytes.subarray(index, index + step));
	}
	return btoa(binary);
}

function dataUrlBytes(dataUrl: string): number {
	const comma = dataUrl.indexOf(',');
	const base64 = comma === -1 ? dataUrl : dataUrl.slice(comma + 1);
	const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
	return Math.floor((base64.length * 3) / 4) - padding;
}

function mediaTypeOf(dataUrl: string): string {
	const match = /^data:([^;,]+)[;,]/.exec(dataUrl);
	return match?.[1] ?? 'image/png';
}

async function toBitmap(dataUrl: string): Promise<ImageBitmap> {
	const response = await fetch(dataUrl);
	const blob = await response.blob();
	return createImageBitmap(blob);
}

async function encode(bitmap: ImageBitmap, width: number, height: number, mediaType: string, quality: number): Promise<Encoded> {
	const canvas = new OffscreenCanvas(width, height);
	const context = canvas.getContext('2d');
	if (context === null) throw new MethodError('this browser cannot draw the screenshot: no 2d canvas in the background context', 'shot-failed');
	context.imageSmoothingEnabled = true;
	context.imageSmoothingQuality = 'high';
	context.drawImage(bitmap, 0, 0, width, height);
	const blob = await canvas.convertToBlob({
		type: mediaType,
		...(mediaType === 'image/jpeg' ? { quality: clamp(quality, 1, 100) / 100 } : {})
	});
	const bytes = new Uint8Array(await blob.arrayBuffer());
	return {
		dataUrl: `data:${blob.type};base64,${toBase64(bytes)}`,
		bytes: bytes.byteLength,
		mediaType: blob.type,
		width,
		height
	};
}

/** Shrink until the encoded image fits the budget. */
async function fitToBudget(
	bitmap: ImageBitmap,
	startWidth: number,
	startHeight: number,
	preferred: string,
	quality: number
): Promise<Encoded & { downscaled: boolean }> {
	const candidates: string[] = preferred === 'image/jpeg' ? ['image/jpeg', 'image/png'] : ['image/png', 'image/jpeg'];
	let width = startWidth;
	let height = startHeight;
	let downscaled = false;
	let last: Encoded | undefined;

	for (let attempt = 0; attempt < 7; attempt += 1) {
		for (const mediaType of candidates) {
			const encoded = await encode(bitmap, width, height, mediaType, mediaType === 'image/jpeg' ? quality : 100);
			last = encoded;
			if (encoded.bytes <= BYTE_BUDGET) return { ...encoded, downscaled };
		}
		// Shrink in proportion to how far past the budget the last attempt was.
		const factor = Math.max(0.4, Math.sqrt(BYTE_BUDGET / Math.max(1, last?.bytes ?? BYTE_BUDGET * 4)));
		const nextWidth = Math.max(240, Math.round(width * factor));
		const nextHeight = Math.max(160, Math.round(height * factor));
		if (nextWidth === width && nextHeight === height) break;
		width = nextWidth;
		height = nextHeight;
		downscaled = true;
	}

	if (last === undefined) throw new MethodError('could not encode the screenshot', 'shot-failed');
	// Best effort: still return the picture, flagged as downscaled.
	return { ...last, downscaled: true };
}

interface Clip {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** Fit a clip into the document and keep its aspect ratio sane. */
function normalizeClip(clip: Clip, documentWidth: number, documentHeight: number): Clip {
	const x = Math.max(0, Math.min(clip.x, Math.max(0, documentWidth - 1)));
	const y = Math.max(0, Math.min(clip.y, Math.max(0, documentHeight - 1)));
	const width = Math.max(1, Math.min(clip.width, documentWidth - x));
	const height = Math.max(1, Math.min(clip.height, documentHeight - y));
	return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

/** Capture a screenshot of the tab, an element or the whole page. */
export async function shotCapture(params: Record<string, unknown>): Promise<unknown> {
	const tab = await resolveTab(toInt(params.tabId, Number.NaN));
	const tabId = tab.id;
	if (tabId === undefined) throw new MethodError('this tab has no id yet; wait for it to load and retry', 'no-tab');

	const fullPage = params.fullPage === true;
	const ref = optionalString(params, 'ref');
	const selector = optionalString(params, 'selector');
	const hasElement = ref !== undefined || selector !== undefined;
	const preferred = params.format === 'jpeg' ? 'image/jpeg' : 'image/png';
	const quality = clamp(toInt(params.quality, 80), 1, 100);
	const maxWidth = clamp(toInt(params.maxWidth, 0), 0, 4096);

	const notes: string[] = [];
	let croppedText: string | undefined;
	let captured: string;
	let segments = 1;

	if (hasChromiumDebugger()) {
		let metrics = { width: 1, height: 1, viewportWidth: 1, viewportHeight: 1, scrollX: 0, scrollY: 0 };
		try {
			metrics = await pageMetrics(tabId);
		} catch (error) {
			notes.push(`could not read the page size (${error instanceof Error ? error.message : String(error)}); capturing the viewport instead`);
		}

		let clip: Clip;
		if (hasElement) {
			const measured = await pageRect({ tabId, ...(ref === undefined ? {} : { ref }), ...(selector === undefined ? {} : { selector }) }) as {
				rect?: { x: number; y: number; width: number; height: number };
			};
			const box = measured.rect;
			if (box === undefined) throw new MethodError('the element was not found, so there is nothing to crop to', 'no-element');
			const pad = 8;
			clip = normalizeClip(
				{ x: box.x - pad, y: box.y - pad, width: box.width + pad * 2, height: box.height + pad * 2 },
				Math.max(metrics.width, box.x + box.width + pad),
				Math.max(metrics.height, box.y + box.height + pad)
			);
			croppedText = `${ref ?? selector} (${clip.width}x${clip.height})`;
		} else if (fullPage) {
			clip = { x: 0, y: 0, width: metrics.width, height: metrics.height };
		} else {
			clip = normalizeClip(
				{ x: metrics.scrollX, y: metrics.scrollY, width: metrics.viewportWidth, height: metrics.viewportHeight },
				metrics.width,
				metrics.height
			);
		}

		const scale = Math.min(1, MAX_DIMENSION / Math.max(clip.width, clip.height), Math.sqrt(MAX_PIXELS / (clip.width * clip.height)));
		captured = await captureScreenshot(tabId, { ...clip, scale: Number(scale.toFixed(3)) });
	} else {
		if (fullPage || hasElement) {
			notes.push('this browser cannot capture more than the visible area, so the screenshot is the viewport');
		}
		const windowId = tab.windowId;
		if (tab.active !== true && windowId !== undefined) {
			await browser.tabs.update(tabId, { active: true }).catch(() => undefined);
			notes.push('the tab was brought to the front, because this browser can only capture the visible tab');
		}
		captured = await browser.tabs.captureVisibleTab(windowId, { format: 'png' });
	}

	const bitmap = await toBitmap(captured);
	let width = bitmap.width;
	let height = bitmap.height;
	if (maxWidth > 0 && width > maxWidth) {
		height = Math.max(1, Math.round((height * maxWidth) / width));
		width = maxWidth;
	}
	if (Math.max(width, height) > MAX_DIMENSION) {
		const factor = MAX_DIMENSION / Math.max(width, height);
		width = Math.max(1, Math.round(width * factor));
		height = Math.max(1, Math.round(height * factor));
	}

	const fitted = await fitToBudget(bitmap, width, height, preferred, quality);
	if (fitted.downscaled) notes.push('the image was shrunk to fit one message');
	const actualFormat = fitted.mediaType === 'image/jpeg' ? 'jpeg' : 'png';
	if (actualFormat !== (preferred === 'image/jpeg' ? 'jpeg' : 'png')) {
		notes.push(`saved as ${actualFormat} instead of ${preferred === 'image/jpeg' ? 'jpeg' : 'png'} to keep the image small`);
	}
	bitmap.close();

	const current = await browser.tabs.get(tabId).catch(() => null);
	return {
		dataUrl: fitted.dataUrl,
		format: actualFormat,
		mediaType: fitted.mediaType,
		bytes: fitted.bytes,
		width: fitted.width,
		height: fitted.height,
		tabId,
		title: current?.title ?? tab.title ?? '',
		url: current?.url ?? tab.url ?? '',
		fullPage,
		segments,
		truncated: false,
		...(croppedText === undefined ? {} : { cropped: croppedText }),
		...(notes.length === 0 ? {} : { note: notes.join('; ') })
	};
}

/** Wire methods for screenshots. */
export const shotMethods = {
	'shot.capture': shotCapture
};
