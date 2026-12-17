/**
 * The options page: pair the extension with DSH and show what the agent sees.
 * Plain DOM, no framework — it is one screen with one job.
 */
import { browser } from 'wxt/browser';

interface Settings {
	url: string;
	key: string;
	autoConnect: boolean;
}

interface Status {
	state: 'idle' | 'connecting' | 'connected' | 'error';
	lastError?: string;
	connectedAt?: number;
	server?: string;
	attempts: number;
	settings: Settings;
}

interface StatusReply {
	ok: boolean;
	status?: Status;
	methods?: string[];
	error?: string;
}

const STATE_LABEL: Record<Status['state'], string> = {
	idle: 'Не подключено',
	connecting: 'Подключаюсь…',
	connected: 'Подключено',
	error: 'Ошибка'
};

function el<T extends HTMLElement>(id: string): T {
	const found = document.getElementById(id);
	if (found === null) throw new Error(`the options page is missing #${id}`);
	return found as T;
}

const statusBox = el<HTMLDivElement>('status');
const statusText = el<HTMLSpanElement>('status-text');
const pairing = el<HTMLInputElement>('pairing');
const connectButton = el<HTMLButtonElement>('connect');
const disconnectButton = el<HTMLButtonElement>('disconnect');
const autoconnect = el<HTMLInputElement>('autoconnect');
const notice = el<HTMLParagraphElement>('notice');
const factServer = el<HTMLElement>('fact-server');
const factSince = el<HTMLElement>('fact-since');
const factMethods = el<HTMLElement>('fact-methods');
const version = el<HTMLElement>('version');

let noticeTimer: ReturnType<typeof setTimeout> | null = null;

function showNotice(text: string, tone: 'info' | 'bad' = 'info'): void {
	notice.textContent = text;
	notice.dataset.tone = tone;
	notice.hidden = false;
	if (noticeTimer !== null) clearTimeout(noticeTimer);
	noticeTimer = setTimeout(() => {
		notice.hidden = true;
	}, 6000);
}

async function ask<T>(type: string, payload?: unknown): Promise<T> {
	const reply = (await browser.runtime.sendMessage({ type, payload })) as { ok?: boolean; error?: string } & T;
	if (reply !== undefined && reply !== null && reply.ok === false) {
		throw new Error(reply.error ?? 'the background page did not answer');
	}
	return reply;
}

function formatSince(at: number | undefined): string {
	if (at === undefined) return '—';
	const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
	if (seconds < 60) return `${seconds} с назад`;
	const minutes = Math.round(seconds / 60);
	return `${minutes} мин назад`;
}

function render(reply: StatusReply): void {
	const status = reply.status;
	if (status === undefined) return;
	statusBox.dataset.state = status.state;
	statusText.textContent = STATE_LABEL[status.state];
	factServer.textContent = status.server === undefined ? (status.settings.url === '' ? '—' : status.settings.url) : `${status.settings.url} · ${status.server}`;
	factSince.textContent = formatSince(status.connectedAt);
	factMethods.textContent = reply.methods === undefined ? '—' : String(reply.methods.length);
	autoconnect.checked = status.settings.autoConnect;
	if (status.settings.url !== '' && pairing.value === '' && !pairing.matches(':focus')) {
		pairing.value = status.settings.url;
	}
	if (status.state === 'error' && status.lastError !== undefined) {
		showNotice(status.lastError, 'bad');
	}
	connectButton.disabled = status.state === 'connecting';
	disconnectButton.disabled = status.state === 'idle';
}

async function refresh(): Promise<void> {
	try {
		const reply = await ask<StatusReply>('dsh-bridge:status');
		render(reply);
	} catch (error) {
		showNotice(error instanceof Error ? error.message : String(error), 'bad');
	}
}

connectButton.addEventListener('click', () => {
	void (async () => {
		try {
			const value = pairing.value.trim();
			if (value === '') {
				showNotice('Вставьте ссылку сопряжения из панели DSH.', 'bad');
				return;
			}
			await ask('dsh-bridge:save', { pairingUrl: value });
			await ask('dsh-bridge:connect');
			showNotice('Пробую подключиться к DSH…');
			await refresh();
		} catch (error) {
			showNotice(error instanceof Error ? error.message : String(error), 'bad');
		}
	})();
});

disconnectButton.addEventListener('click', () => {
	void (async () => {
		try {
			await ask('dsh-bridge:disconnect');
			showNotice('Отключено. Агент больше не видит браузер.');
			await refresh();
		} catch (error) {
			showNotice(error instanceof Error ? error.message : String(error), 'bad');
		}
	})();
});

autoconnect.addEventListener('change', () => {
	void ask('dsh-bridge:save', { autoConnect: autoconnect.checked }).catch((error: unknown) => {
		showNotice(error instanceof Error ? error.message : String(error), 'bad');
	});
});

pairing.addEventListener('keydown', (event) => {
	if (event.key === 'Enter') connectButton.click();
});

version.textContent = `v${browser.runtime.getManifest().version}`;
void refresh();
setInterval(() => {
	void refresh();
}, 2000);
