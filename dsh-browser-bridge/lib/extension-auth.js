/**
 * Companion entry: admits the browser extension's WebSocket handshake.
 *
 * The main plugin (`./index.js`) registers the same `webserver/authorize`
 * decision itself. This entry exists because a running DSH reloads a changed
 * profile patch by re-applying entries, not by re-importing an entry whose
 * module URL only differs in its `?rev=` query: an already started entry keeps
 * its old code until DSH restarts. With this row in the profile the extension
 * can pair immediately; after a DSH restart either row works, so the row may
 * be removed if the main plugin is the only one wanted.
 *
 * Security: the hook only admits an upgrade request that carries an extension
 * Origin, targets the bridge endpoint on a loopback (or bound) authority, and
 * presents the pairing key currently on disk. The bridge socket handler
 * verifies the key again before trusting the extension.
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_ENDPOINT, isExtensionHandshake } from './index.js';

export const name = 'browser-bridge-extension-auth';
export const inject = ['webServer'];

/** The key file the main plugin uses unless its config names another one. */
function defaultKeyFile() {
	const home = process.env.DSH_HOME;
	return join(home === undefined || home === '' ? join(homedir(), '.dsh') : home, 'browser-bridge.json');
}

export function apply(ctx, config = {}) {
	const endpoint = config.endpoint ?? DEFAULT_ENDPOINT;
	const keyFile = config.keyFile ?? defaultKeyFile();
	ctx.on('webserver/authorize', (request, policy) => {
		if (policy !== 'anonymous') return undefined;
		let key;
		try {
			key = JSON.parse(readFileSync(keyFile, 'utf8'))?.key;
		} catch {
			return undefined;
		}
		if (typeof key !== 'string' || key.length < 16) return undefined;
		const webServer = ctx.webServer;
		const admitted = isExtensionHandshake(
			request,
			endpoint,
			key,
			webServer?.host,
			webServer?.protocol ?? 'http:'
		);
		return admitted ? { kind: 'allow' } : undefined;
	}, { prepend: true });
}
