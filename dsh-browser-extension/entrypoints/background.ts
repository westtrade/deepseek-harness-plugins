/**
 * The service worker: one socket, one method table, and the small message API
 * the options page talks to.
 */
import { defineBackground } from 'wxt/utils/define-background';
import { browser } from 'wxt/browser';
import { detachAll } from '@/lib/cdp';
import { bridge, methodNames, parsePairing, startBridge } from '@/lib/connection';

export default defineBackground(() => {
	startBridge();

	// Clicking the toolbar icon opens the only UI this extension has.
	browser.action?.onClicked?.addListener(() => {
		void browser.runtime.openOptionsPage();
	});

	browser.runtime.onMessage.addListener((message: unknown, _sender, sendResponse: (value: unknown) => void) => {
		const request = (message ?? {}) as { type?: string; payload?: unknown };
		const type = request.type ?? '';

		const reply = async (): Promise<unknown> => {
			switch (type) {
				case 'dsh-bridge:status':
					return { ok: true, status: bridge.status(), methods: methodNames() };
				case 'dsh-bridge:save': {
					const payload = (request.payload ?? {}) as { url?: string; key?: string; autoConnect?: boolean; pairingUrl?: string };
					const parsed = payload.pairingUrl === undefined ? undefined : parsePairing(payload.pairingUrl);
					const settings = await bridge.save({
						...(parsed === undefined ? {} : { url: parsed.url, key: parsed.key }),
						...(payload.url === undefined ? {} : { url: payload.url }),
						...(payload.key === undefined ? {} : { key: payload.key }),
						...(payload.autoConnect === undefined ? {} : { autoConnect: payload.autoConnect })
					});
					return { ok: true, settings: { ...settings, key: settings.key === '' ? '' : '••••' } };
				}
				case 'dsh-bridge:connect':
					await bridge.connect();
					return { ok: true, status: bridge.status() };
				case 'dsh-bridge:disconnect':
					await bridge.disconnect();
					return { ok: true, status: bridge.status() };
				case 'dsh-bridge:detach':
					await detachAll();
					return { ok: true };
				default:
					return { ok: false, error: `unknown message "${type}"` };
			}
		};

		reply().then(sendResponse, (error: unknown) => {
			sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) });
		});
		// Chrome needs this to keep the channel open for the async answer.
		return true;
	});

	browser.runtime.onSuspend?.addListener(() => {
		void detachAll();
	});
});
