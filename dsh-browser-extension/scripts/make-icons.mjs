/**
 * Draw the extension icons as PNG files, with no image library.
 *
 * A tiny rasteriser is enough here: the icon is a rounded square with a browser
 * window drawn on it, so every pixel is decided by a few distance tests.
 *
 * Usage: node scripts/make-icons.mjs
 */
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(here, '..', 'public', 'icon');
const sizes = [16, 32, 48, 96, 128];

/** CRC-32, as PNG requires. */
const crcTable = (() => {
	const table = new Uint32Array(256);
	for (let n = 0; n < 256; n += 1) {
		let c = n;
		for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		table[n] = c >>> 0;
	}
	return table;
})();

function crc32(buffer) {
	let c = 0xffffffff;
	for (const byte of buffer) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}

/** One PNG chunk: length, type, payload, CRC. */
function chunk(type, payload) {
	const length = Buffer.alloc(4);
	length.writeUInt32BE(payload.length, 0);
	const body = Buffer.concat([Buffer.from(type, 'ascii'), payload]);
	const crc = Buffer.alloc(4);
	crc.writeUInt32BE(crc32(body), 0);
	return Buffer.concat([length, body, crc]);
}

/** Encode RGBA pixels as a PNG buffer. */
function encodePng(width, height, rgba) {
	const header = Buffer.alloc(13);
	header.writeUInt32BE(width, 0);
	header.writeUInt32BE(height, 4);
	header[8] = 8; // bit depth
	header[9] = 6; // colour type: RGBA
	const raw = Buffer.alloc((width * 4 + 1) * height);
	for (let y = 0; y < height; y += 1) {
		raw[y * (width * 4 + 1)] = 0; // filter: none
		rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
	}
	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		chunk('IHDR', header),
		chunk('IDAT', deflateSync(raw, { level: 9 })),
		chunk('IEND', Buffer.alloc(0))
	]);
}

/** Signed distance to a rounded rectangle, in pixels (negative inside). */
function roundedRect(x, y, left, top, right, bottom, radius) {
	const cx = Math.max(left + radius, Math.min(x, right - radius));
	const cy = Math.max(top + radius, Math.min(y, bottom - radius));
	const dx = x - cx;
	const dy = y - cy;
	return Math.hypot(dx, dy) - radius;
}

/** Antialiased coverage for a distance in pixels. */
function coverage(distance) {
	return Math.max(0, Math.min(1, 0.5 - distance));
}

/** Mix `top` over `bottom` with an alpha. */
function over(bottom, top, alpha) {
	return bottom + (top - bottom) * alpha;
}

/** One icon, size by size. */
function render(size) {
	const pixels = Buffer.alloc(size * size * 4);
	const scale = size / 128;
	// The plate, the window frame, and the two dots scale with the icon.
	const plateDistance = (px, py) => roundedRect(px, py, 4 * scale, 4 * scale, size - 4 * scale, size - 4 * scale, 28 * scale);
	for (let y = 0; y < size; y += 1) {
		for (let x = 0; x < size; x += 1) {
			const px = x + 0.5;
			const py = y + 0.5;
			const plateAlpha = coverage(plateDistance(px, py));
			if (plateAlpha <= 0) continue;

			// Blue plate, lighter at the top so it reads as a surface.
			const mix = Math.max(0, Math.min(1, (py / size) * 0.75 + 0.15));
			let r = over(56, 26, mix);
			let g = over(112, 64, mix);
			let b = over(255, 176, mix);

			// The window: a white rounded frame with a title bar.
			const left = 26 * scale;
			const top = 30 * scale;
			const right = size - 26 * scale;
			const bottom = size - 28 * scale;
			const frameDistance = Math.abs(roundedRect(px, py, left, top, right, bottom, 10 * scale)) - 4.2 * scale;
			const frameAlpha = coverage(frameDistance) * 0.96;
			if (frameAlpha > 0) {
				r = over(r, 255, frameAlpha);
				g = over(g, 255, frameAlpha);
				b = over(b, 255, frameAlpha);
			}

			// The title bar divider.
			const barY = top + (bottom - top) * 0.3;
			const dividerAlpha = coverage(Math.abs(py - barY) - Math.max(0.7, 1.6 * scale)) * 0.9 * coverage(Math.abs(roundedRect(px, py, left, top, right, bottom, 10 * scale)) + 1);
			if (dividerAlpha > 0) {
				r = over(r, 255, dividerAlpha);
				g = over(g, 255, dividerAlpha);
				b = over(b, 255, dividerAlpha);
			}

			// Two dots in the title bar.
			const dotR = Math.max(1, 2.4 * scale);
			for (const cx of [left + 10 * scale, left + 18 * scale]) {
				const dotAlpha = coverage(Math.hypot(px - cx, py - (top + (barY - top) / 2)) - dotR);
				if (dotAlpha > 0) {
					r = over(r, 255, dotAlpha);
					g = over(g, 255, dotAlpha);
					b = over(b, 255, dotAlpha);
				}
			}

			const offset = (y * size + x) * 4;
			pixels[offset] = Math.round(r);
			pixels[offset + 1] = Math.round(g);
			pixels[offset + 2] = Math.round(b);
			pixels[offset + 3] = Math.round(plateAlpha * 255);
		}
	}
	return encodePng(size, size, pixels);
}

mkdirSync(outDir, { recursive: true });
for (const size of sizes) {
	const file = path.join(outDir, `${size}.png`);
	writeFileSync(file, render(size));
	console.log(`wrote ${path.relative(path.join(here, '..'), file)}`);
}
