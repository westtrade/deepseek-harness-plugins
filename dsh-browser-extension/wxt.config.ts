import { defineConfig } from 'wxt';

/**
 * The extension's manifest.
 *
 * `tabGroups` and `debugger` exist only in Chromium, so they are added per
 * target: a Firefox build that declares them is rejected at install time.
 */
export default defineConfig({
	manifest: ({ browser }) => {
		const chromium = browser !== 'firefox';
		return {
			name: 'DSH Browser Bridge',
			short_name: 'DSH Bridge',
			description: 'Lets a DSH agent use this browser: history, bookmarks, tabs, page content, forms, code and screenshots.',
			version: '0.1.0',
			minimum_chrome_version: chromium ? '116' : undefined,
			permissions: [
				'tabs',
				'history',
				'bookmarks',
				'scripting',
				'storage',
				'alarms',
				'sessions',
				'activeTab',
				...(chromium ? ['debugger', 'tabGroups'] : [])
			],
			host_permissions: ['<all_urls>'],
			action: {
				default_title: 'DSH Browser Bridge'
			},
			options_ui: {
				page: 'options.html',
				open_in_tab: true
			},
			...(chromium
				? {}
				: {
						browser_specific_settings: {
							gecko: {
								id: 'browser-bridge@deepseek-harness.invalid',
								strict_min_version: '128.0'
							}
						}
					})
		};
	}
});
