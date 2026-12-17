/**
 * Client smoke test: the browser half, loaded the way the harness loads it.
 *
 * The bundle is a prebuilt `window.__ModuleLoader__.load(...)` factory, so the
 * test evaluates it against a fake loader and renders the panel with
 * `react-dom/server`. That catches the failures that matter for a shipped
 * client bundle — a syntax error, a bad registration, a panel that throws on its
 * first render — without a browser.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { assert, assertEqual, run, test } from './assert.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

/** A minimal `document` for the style-tag helper. */
function fakeDocument() {
	const appended = [];
	return {
		appended,
		visibilityState: 'visible',
		querySelector: () => null,
		head: { appendChild: (tag) => appended.push(tag) },
		createElement: (tagName) => ({ tagName, dataset: {}, textContent: '' })
	};
}

/** Load the bundle through a fake module loader. */
async function loadBundle() {
	const source = await readFile(path.join(here, '..', 'lib', 'client.js'), 'utf8');
	const loaded = [];
	const window = { __ModuleLoader__: { load: (entry) => loaded.push(entry) } };
	const document = fakeDocument();
	// The bundle is a browser script: it reads `window` and `document` from scope.
	const run = new Function('window', 'document', 'fetch', source);
	run(window, document, async () => {
		throw new Error('no network in this test');
	});
	assertEqual(loaded.length, 1, 'the bundle registers exactly one module');
	const entry = loaded[0];
	const module = entry.factory((id) => {
		if (id === 'react') return react;
		throw new Error(`unexpected require("${id}")`);
	});
	return { id: entry.id, module, document };
}

/** A client context that records what the plugin registers. */
function fakeClientContext() {
	const registrations = { slots: [], tabs: [], dictionaries: null, languages: [], effects: [], opened: [] };
	const ctx = {
		locale: {
			bind: (ns) => (key) => {
				// Resolve lazily: apply() binds the translator before it registers
				// the dictionaries, exactly as the shell does.
				const dictionary = registrations.dictionaries?.[ns]?.en ?? {};
				return dictionary[key] ?? key;
			},
			register: (ns, dictionaries) => {
				registrations.dictionaries = { ...(registrations.dictionaries ?? {}), [ns]: dictionaries };
				return () => {};
			},
			addLanguage: (language) => {
				registrations.languages.push(language);
				return () => {};
			}
		},
		slots: {
			inject: (name, callback) => {
				const disposer = callback();
				return disposer ?? (() => {});
			},
			register: (definition, component) => {
				registrations.slots.push({ definition, component });
				return () => {};
			}
		},
		sidebarRightTabs: {
			register: (definition) => {
				registrations.tabs.push(definition);
				return () => {};
			}
		},
		sidebarRight: {
			openTab: (kind) => registrations.opened.push(kind)
		},
		uiWorkspace: {
			pickDirectory: async () => '/tmp/picked',
			openSession: () => {}
		},
		effect: (fn, label) => {
			registrations.effects.push({ label, disposer: fn() });
			return () => {};
		}
	};
	return { ctx, registrations };
}

/** Find one registered slot by its slot name. */
function slotOf(registrations, name) {
	const entry = registrations.slots.find((item) => item.definition.name === name);
	assert(entry !== undefined, `slot "${name}" is registered`);
	return entry;
}

test('the bundle registers a module with apply and inject', async () => {
	const { id, module } = await loadBundle();
	assertEqual(id, 'dsh-master-chat', 'module id');
	assertEqual(typeof module.apply, 'function', 'apply');
	assert(Array.isArray(module.inject), 'inject is an array');
	for (const service of ['slots', 'locale', 'sidebarRightTabs', 'sidebarRight', 'uiWorkspace']) {
		assert(module.inject.includes(service), `needs ${service}`);
	}
});

test('apply registers the tab, its body, its title and the trigger', async () => {
	const { module, document } = await loadBundle();
	const { ctx, registrations } = fakeClientContext();
	module.apply(ctx);

	assertEqual(registrations.tabs.length, 1, 'one right-panel tab');
	const tab = registrations.tabs[0];
	assertEqual(tab.id, 'master-chat-team', 'tab id');
	assertEqual(tab.kind, 'master-chat-team', 'tab kind');
	assertEqual(tab.priority, 'extension', 'tab priority');
	assertEqual(tab.guide, [], 'no guide entry, so the files tab stays the default page');
	assertEqual(tab.title(), 'Team', 'tab title');

	assertEqual(slotOf(registrations, 'sidebar.right.pane.tab').definition.key, 'master-chat-team', 'body is keyed by the tab');
	assertEqual(slotOf(registrations, 'sidebar.right.pane.tab.title').definition.key, 'master-chat-team', 'title is keyed by the tab');
	assertEqual(slotOf(registrations, 'conversation.input.left').definition.id, 'master-chat', 'composer trigger id');

	assertEqual(registrations.languages, [{ id: 'ru', label: 'Русский', fallback: 'en' }], 'the Russian pack is added');
	assert(registrations.dictionaries.masterChat.ru['tab.title'] === 'Команда', 'the Russian dictionary is complete');
	assert(registrations.dictionaries.masterChat.zh['tab.title'] !== undefined, 'the Chinese dictionary is complete');
	assertEqual(document.appended.length, 1, 'the composer styles are installed once');
	assert(document.appended[0].dataset.pluginCss === 'dsh-master-chat/composer.css', 'style identity');
});

test('the trigger opens the team tab', async () => {
	const { module } = await loadBundle();
	const { ctx, registrations } = fakeClientContext();
	module.apply(ctx);
	const trigger = slotOf(registrations, 'conversation.input.left');
	const injected = trigger.definition.inject();
	injected.openTeam();
	assertEqual(registrations.opened, ['master-chat-team'], 'the tab was opened by kind');
});

test('the panel renders while loading, then its empty state', async () => {
	const { module } = await loadBundle();
	const { ctx, registrations } = fakeClientContext();
	module.apply(ctx);
	const TeamBody = slotOf(registrations, 'sidebar.right.pane.tab').component;
	const t = (key) => ({ 'tab.title': 'Team', 'tab.noSession': 'Open a chat to see the chats it created.', 'panel.loading': 'Loading…', 'panel.empty': 'No chats yet.', 'panel.emptyHint': 'Create one.', 'panel.create': 'New chat', 'panel.refresh': 'Refresh' }[key] ?? key);

	const loading = renderToStaticMarkup(react.createElement(TeamBody, { sessionId: 'session-master', t, openChat: () => {}, pickDirectory: () => {} }));
	assert(loading.includes('Team'), 'the header names the panel');
	assert(loading.includes('Loading…'), 'the first paint says it is loading');
	assert(loading.includes('New chat'), 'the create control is there');

	const noSession = renderToStaticMarkup(react.createElement(TeamBody, { sessionId: '', t, openChat: () => {}, pickDirectory: () => {} }));
	assert(noSession.includes('Open a chat'), 'a panel with no chat explains itself');
});

test('the tab title and the trigger render', async () => {
	const { module } = await loadBundle();
	const { ctx, registrations } = fakeClientContext();
	module.apply(ctx);
	const t = (key) => (key === 'tab.title' ? 'Team' : key);

	const TeamTitle = slotOf(registrations, 'sidebar.right.pane.tab.title').component;
	assertEqual(renderToStaticMarkup(react.createElement(TeamTitle, { t })), '<span>Team</span>', 'title markup');

	const TeamTrigger = slotOf(registrations, 'conversation.input.left').component;
	const markup = renderToStaticMarkup(react.createElement(TeamTrigger, { t, openTeam: () => {} }));
	assert(markup.includes('dsmc_trigger'), 'the trigger uses its class');
	assert(markup.includes('Team'), 'the trigger is labelled');
	assert(markup.includes('<svg'), 'the trigger has an icon');
});

test('a chat that asks something shows the question and offers to answer', async () => {
	const { module } = await loadBundle();
	const ChatRow = module.__test.ChatRow;
	const t = (key) => ({
		'row.question': 'Asks you',
		'row.answer': 'Answer',
		'row.write': 'Message',
		'row.open': 'Open',
		'row.stop': 'Stop',
		'row.answerPlaceholder': 'Your answer…',
		'status.running': 'Working',
		'status.idle': 'Idle'
	}[key] ?? key);
	const handlers = { onOpen: () => {}, onSend: () => {}, onStop: () => {}, onError: () => {}, onNotice: () => {} };
	const chat = {
		id: 'session-chat-1',
		status: 'running',
		depth: 1,
		title: 'Worker',
		preview: 'I can do it two ways.',
		question: 'Which folder should I use?',
		updatedAt: Date.now()
	};
	const markup = renderToStaticMarkup(react.createElement(ChatRow, { chat, t, disabled: false, ...handlers }));
	assert(markup.includes('Asks you'), 'the row says the chat is asking');
	assert(markup.includes('Which folder should I use?'), 'the question itself is shown');
	assert(markup.includes('Answer'), 'the button offers to answer');

	const idle = renderToStaticMarkup(react.createElement(ChatRow, { chat: { ...chat, question: undefined }, t, disabled: false, ...handlers }));
	assert(!idle.includes('Asks you'), 'a chat with no question shows no question box');
	assert(idle.includes('Message'), 'and keeps the ordinary message button');
});

test('a chat shows the role it was given, and the form can take one', async () => {
	const { module } = await loadBundle();
	const ChatRow = module.__test.ChatRow;
	const t = (key) => ({
		'row.open': 'Open',
		'row.write': 'Message',
		'row.stop': 'Stop',
		'row.empty': 'Nothing said yet',
		'status.idle': 'Idle'
	}[key] ?? key);
	const handlers = { onOpen: () => {}, onSend: () => {}, onStop: () => {}, onError: () => {}, onNotice: () => {} };
	const chat = { id: 'session-chat-1', status: 'idle', depth: 1, title: 'Reviewer', role: 'reviewer who only reads diffs', updatedAt: Date.now() };
	const markup = renderToStaticMarkup(react.createElement(ChatRow, { chat, t, disabled: false, ...handlers }));
	assert(markup.includes('reviewer who only reads diffs'), 'the role is shown on the row');

	const plain = renderToStaticMarkup(react.createElement(ChatRow, { chat: { ...chat, role: undefined }, t, disabled: false, ...handlers }));
	assert(!plain.includes('reviewer who only reads diffs'), 'a chat without a role shows no role line');

	const CreateForm = module.__test.CreateForm;
	const form = renderToStaticMarkup(react.createElement(CreateForm, {
		t: (key) => ({ 'form.role': 'Role', 'form.rolePlaceholder': 'Who this chat is' }[key] ?? key),
		parent: {},
		onCreated: () => {},
		onCancel: () => {},
		onError: () => {},
		onNotice: () => {}
	}));
	assert(form.includes('Role'), 'the form labels a role field');
	assert(form.includes('Who this chat is'), 'the role field is a text box with a hint');
});

await run('client');
