/**
 * The functions that run *inside* a page.
 *
 * Chrome serialises a function with `Function.prototype.toString` and evaluates
 * it in the tab, so every function here must be self-contained: no imports, no
 * references to module scope, no closures over anything above it. That is why
 * this file repeats small helpers instead of importing them.
 *
 * Two worlds are used:
 * - `isolated` (the default) for reading, snapshotting and acting: the page's
 *   own globals are out of reach, and so is its ability to notice us;
 * - `main` for `browser_eval`, because that is the whole point of it.
 *
 * Refs (`e12`) are kept in a Map on `globalThis` of the tab's isolated world,
 * which survives between `executeScript` calls but dies with the document, so a
 * stale ref fails loudly instead of clicking the wrong thing.
 */

/** The shape every page function returns: a value, or an error to raise. */
export interface PageResult<T> {
	ok?: boolean;
	error?: string;
	value?: T;
}

/* eslint-disable */
// The region below is serialised into pages: keep it dependency-free.

/** Read a page as markdown, text or HTML. */
export async function dshReadPage(args: {
	format: string;
	selector?: string;
	maxChars: number;
	includeLinks: boolean;
}): Promise<Record<string, unknown>> {
	const doc = document;
	const root = args.selector === undefined ? doc.body : doc.querySelector(args.selector);
	if (root === null) return { error: `no element matches the selector ${args.selector}` };

	const maxChars = Math.max(1000, Math.min(args.maxChars || 20000, 200000));

	const collapse = (text: string): string => text.replace(/[ \t\u00a0]+/gu, ' ').replace(/\n{3,}/gu, '\n\n').trim();

	const visible = (element: Element): boolean => {
		const check = (element as unknown as { checkVisibility?: (options: object) => boolean }).checkVisibility;
		if (typeof check === 'function') {
			try {
				return element.checkVisibility({ checkVisibilityCSS: true, visibilityProperty: true, opacityProperty: false, contentVisibilityAuto: true });
			} catch {
				return true;
			}
		}
		return !(element as HTMLElement).hidden;
	};

	const skipTags = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'CANVAS', 'IFRAME', 'OBJECT', 'EMBED', 'HEAD']);

	const absolute = (href: string): string => {
		try {
			return new URL(href, doc.baseURI).href;
		} catch {
			return href;
		}
	};

	const inlineText = (node: Node): string => collapse(node.textContent ?? '');

	const markdown = (node: Node, depth: number): string => {
		if (node.nodeType === 3) {
			const text = (node.nodeValue ?? '').replace(/[ \t\u00a0]+/gu, ' ');
			return text;
		}
		if (node.nodeType !== 1) return '';
		const element = node as Element;
		if (skipTags.has(element.tagName)) return '';
		if (!visible(element)) return '';
		const tag = element.tagName;
		const children = (): string => Array.from(element.childNodes).map((child) => markdown(child, depth)).join('');
		const wrapped = (mark: string): string => {
			const body = inlineText(element);
			return body === '' ? '' : `${mark}${body}${mark}`;
		};
		switch (tag) {
			case 'H1': case 'H2': case 'H3': case 'H4': case 'H5': case 'H6': {
				const level = Number(tag.slice(1));
				const body = inlineText(element);
				return body === '' ? '' : `\n\n${'#'.repeat(level)} ${body}\n\n`;
			}
			case 'P': case 'DIV': case 'SECTION': case 'ARTICLE': case 'MAIN': case 'HEADER': case 'FOOTER': case 'ASIDE': case 'NAV': case 'FIGURE': case 'FIGCAPTION': case 'ADDRESS': case 'DL': case 'DT': case 'DD': case 'FORM': case 'FIELDSET': case 'DETAILS': case 'SUMMARY': {
				const body = children();
				return body.trim() === '' ? '' : `\n\n${body.trim()}\n\n`;
			}
			case 'BR': return '\n';
			case 'HR': return '\n\n---\n\n';
			case 'STRONG': case 'B': return wrapped('**');
			case 'EM': case 'I': return wrapped('*');
			case 'DEL': case 'S': return wrapped('~~');
			case 'CODE': return wrapped('`');
			case 'PRE': {
				const body = (element.textContent ?? '').replace(/\n+$/u, '');
				return body.trim() === '' ? '' : `\n\n\`\`\`\n${body}\n\`\`\`\n\n`;
			}
			case 'BLOCKQUOTE': {
				const body = collapse(children());
				if (body === '') return '';
				return `\n\n${body.split('\n').map((line) => `> ${line}`).join('\n')}\n\n`;
			}
			case 'UL': case 'OL': {
				const ordered = tag === 'OL';
				const items = Array.from(element.children).filter((child) => child.tagName === 'LI' && visible(child));
				const lines: string[] = [];
				items.forEach((item, index) => {
					const body = collapse(Array.from(item.childNodes)
						.filter((child) => !(child.nodeType === 1 && (child as Element).tagName === 'UL' || child.nodeType === 1 && (child as Element).tagName === 'OL'))
						.map((child) => markdown(child, depth + 1))
						.join(''));
					lines.push(`${'  '.repeat(depth)}${ordered ? `${index + 1}.` : '-'} ${body}`);
					for (const nested of Array.from(item.children)) {
						if (nested.tagName === 'UL' || nested.tagName === 'OL') {
							lines.push(markdown(nested, depth + 1).trim());
						}
					}
				});
				return lines.length === 0 ? '' : `\n\n${lines.join('\n')}\n\n`;
			}
			case 'LI': return `\n- ${collapse(children())}`;
			case 'A': {
				const href = element.getAttribute('href') ?? '';
				const body = inlineText(element) || element.getAttribute('title') || '';
				if (href === '' || href.startsWith('javascript:')) return body;
				return `[${body === '' ? absolute(href) : body}](${absolute(href)})`;
			}
			case 'IMG': {
				const alt = element.getAttribute('alt') ?? '';
				const src = element.getAttribute('src') ?? '';
				return src === '' ? '' : `![${alt}](${absolute(src)})`;
			}
			case 'TABLE': {
				const rows = Array.from(element.querySelectorAll('tr'));
				const lines: string[] = [];
				for (const row of rows) {
					const cells = Array.from(row.querySelectorAll('th,td')).map((cell) => collapse(cell.textContent ?? '').replace(/\|/gu, '\\|'));
					if (cells.length > 0) lines.push(`| ${cells.join(' | ')} |`);
				}
				return lines.length === 0 ? '' : `\n\n${lines.join('\n')}\n\n`;
			}
			case 'INPUT': case 'TEXTAREA': case 'SELECT': {
				const name = element.getAttribute('aria-label') ?? element.getAttribute('name') ?? element.getAttribute('placeholder') ?? '';
				const value = (element as HTMLInputElement).value ?? '';
				if (value === '' || value === undefined) return '';
				return `\n- ${name === '' ? tag.toLowerCase() : name}: ${String(value)}\n`;
			}
			default:
				return children();
		}
	};

	let text: string;
	if (args.format === 'html') {
		text = (root as Element).outerHTML ?? '';
	} else if (args.format === 'text') {
		const inner = (root as HTMLElement).innerText ?? root.textContent ?? '';
		text = collapse(inner);
	} else {
		text = collapse(markdown(root, 0));
	}

	const chars = text.length;
	const truncated = chars > maxChars;
	if (truncated) text = `${text.slice(0, maxChars)}\n…`;

	let links: { text: string; href: string }[] | undefined;
	if (args.includeLinks) {
		const seen = new Set<string>();
		links = [];
		for (const anchor of Array.from((root as Element).querySelectorAll('a[href]'))) {
			const href = absolute(anchor.getAttribute('href') ?? '');
			if (href === '' || seen.has(href) || href.startsWith('javascript:')) continue;
			seen.add(href);
			links.push({ text: collapse(anchor.textContent ?? '').slice(0, 120), href });
			if (links.length >= 300) break;
		}
	}

	return { title: doc.title, url: location.href, text, chars, truncated, links };
}

/** List the interactive elements of a page with stable refs. */
export async function dshSnapshotPage(args: {
	maxElements: number;
	filter?: string;
	includeText: boolean;
}): Promise<Record<string, unknown>> {
	const doc = document;
	const state = ((globalThis as unknown as Record<string, unknown>).__dshBridge as
		| { refs: Map<string, Element>; byElement: WeakMap<Element, string>; seq: number }
		| undefined) ?? {
		refs: new Map<string, Element>(),
		byElement: new WeakMap<Element, string>(),
		seq: 0
	};
	(globalThis as unknown as Record<string, unknown>).__dshBridge = state;

	const collapse = (text: string): string => text.replace(/\s+/gu, ' ').trim();

	const visible = (element: Element): boolean => {
		const check = (element as unknown as { checkVisibility?: (options: object) => boolean }).checkVisibility;
		if (typeof check === 'function') {
			try {
				return element.checkVisibility({ checkVisibilityCSS: true, visibilityProperty: true, opacityProperty: false, contentVisibilityAuto: true });
			} catch {
				return true;
			}
		}
		return !(element as HTMLElement).hidden;
	};

	const refFor = (element: Element): string => {
		const existing = state.byElement.get(element);
		if (existing !== undefined) return existing;
		state.seq += 1;
		const ref = `e${state.seq}`;
		state.byElement.set(element, ref);
		state.refs.set(ref, element);
		return ref;
	};

	const roleOf = (element: Element): string => {
		const explicit = element.getAttribute('role');
		if (explicit !== null && explicit !== '') return explicit;
		const tag = element.tagName.toLowerCase();
		if (tag === 'input') {
			const type = (element as HTMLInputElement).type;
			if (type === 'submit' || type === 'button' || type === 'reset' || type === 'image') return 'button';
			if (type === 'checkbox') return 'checkbox';
			if (type === 'radio') return 'radio';
			if (type === 'range') return 'slider';
			if (type === 'search') return 'searchbox';
			return 'textbox';
		}
		if (tag === 'a') return element.hasAttribute('href') ? 'link' : 'generic';
		if (tag === 'button') return 'button';
		if (tag === 'select') return (element as HTMLSelectElement).multiple ? 'listbox' : 'combobox';
		if (tag === 'textarea') return 'textbox';
		if (tag === 'summary') return 'button';
		return tag;
	};

	const nameOf = (element: Element): string => {
		const aria = element.getAttribute('aria-label');
		if (aria !== null && aria !== '') return collapse(aria);
		const labelledBy = element.getAttribute('aria-labelledby');
		if (labelledBy !== null && labelledBy !== '') {
			const parts = labelledBy.split(/\s+/u)
				.map((id) => doc.getElementById(id)?.textContent ?? '')
				.filter((part) => part.trim() !== '');
			if (parts.length > 0) return collapse(parts.join(' '));
		}
		const labels = (element as HTMLInputElement).labels;
		if (labels !== undefined && labels !== null && labels.length > 0) {
			const text = collapse(labels[0]?.textContent ?? '');
			if (text !== '') return text;
		}
		const title = element.getAttribute('title');
		if (title !== null && title !== '') return collapse(title);
		const alt = element.getAttribute('alt');
		if (alt !== null && alt !== '') return collapse(alt);
		const placeholder = element.getAttribute('placeholder');
		if (placeholder !== null && placeholder !== '') return collapse(placeholder);
		const value = (element as HTMLInputElement).value;
		if (typeof value === 'string' && value !== '' && (element as HTMLInputElement).type !== 'password') return collapse(value);
		return collapse(element.textContent ?? '').slice(0, 90);
	};

	const selector = [
		'a[href]', 'button', 'input:not([type=hidden])', 'select', 'textarea', 'summary',
		'[contenteditable=""]', '[contenteditable="true"]', '[role=button]', '[role=link]',
		'[role=tab]', '[role=menuitem]', '[role=menuitemcheckbox]', '[role=checkbox]',
		'[role=radio]', '[role=switch]', '[role=combobox]', '[role=textbox]',
		'[role=searchbox]', '[role=option]', '[onclick]', '[tabindex]:not([tabindex="-1"])'
	].join(',');

	const filter = args.filter === undefined || args.filter === '' ? undefined : args.filter.toLowerCase();
	const maxElements = Math.max(1, Math.min(args.maxElements || 120, 400));
	const elements: Record<string, unknown>[] = [];
	let matched = 0;

	for (const element of Array.from(doc.querySelectorAll(selector))) {
		if (!visible(element)) continue;
		const disabled = (element as HTMLButtonElement).disabled === true || element.getAttribute('aria-disabled') === 'true';
		const role = roleOf(element);
		const name = nameOf(element);
		const text = args.includeText ? collapse(element.textContent ?? '').slice(0, 160) : '';
		if (filter !== undefined) {
			const haystack = `${role} ${name} ${text} ${element.tagName}`.toLowerCase();
			if (!haystack.includes(filter)) continue;
		}
		matched += 1;
		if (elements.length >= maxElements) continue;

		const entry: Record<string, unknown> = { ref: refFor(element), role, tag: element.tagName.toLowerCase(), name };
		if (name === '') delete entry.name;
		const type = element.getAttribute('type');
		if (type !== null && type !== '') entry.type = type;
		if (disabled) entry.disabled = true;
		if ((element as HTMLInputElement).required === true) entry.required = true;
		if (text !== '' && text !== name) entry.text = text;
		const placeholder = element.getAttribute('placeholder');
		if (placeholder !== null && placeholder !== '') entry.placeholder = placeholder;
		if (element.tagName === 'A') {
			const href = element.getAttribute('href') ?? '';
			if (href !== '') entry.href = href;
		}
		if (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA' || element.tagName === 'SELECT') {
			const control = element as HTMLInputElement;
			if (control.type === 'checkbox' || control.type === 'radio') {
				entry.checked = control.checked === true;
			} else if (control.type !== 'password' && typeof control.value === 'string' && control.value !== '') {
				entry.value = control.value.slice(0, 200);
			}
		}
		if (element.tagName === 'SELECT') {
			entry.options = Array.from((element as HTMLSelectElement).options).slice(0, 40).map((option) => ({
				label: collapse(option.label || option.text || option.value).slice(0, 80),
				value: option.value,
				selected: option.selected
			}));
		}
		elements.push(entry);
	}

	const forms: Record<string, unknown>[] = [];
	for (const form of Array.from(doc.querySelectorAll('form'))) {
		if (!visible(form)) continue;
		forms.push({
			ref: refFor(form),
			name: form.getAttribute('name') ?? form.getAttribute('id') ?? undefined,
			action: form.getAttribute('action') ?? undefined,
			method: (form.getAttribute('method') ?? 'get').toUpperCase(),
			fields: form.querySelectorAll('input:not([type=hidden]), select, textarea').length
		});
		if (forms.length >= 20) break;
	}

	const docElement = doc.documentElement;
	return {
		title: doc.title,
		url: location.href,
		elements,
		forms,
		truncated: matched > elements.length,
		matched,
		scroll: {
			y: Math.round(window.scrollY),
			height: Math.round(Math.max(docElement.scrollHeight, doc.body?.scrollHeight ?? 0)),
			viewport: Math.round(window.innerHeight)
		}
	};
}

/** Extract structured data for one CSS selector. */
export async function dshQueryPage(args: {
	selector: string;
	all: boolean;
	limit: number;
	attrs?: string[];
	text: boolean;
	html: boolean;
}): Promise<Record<string, unknown>> {
	const doc = document;
	const limit = Math.max(1, Math.min(args.limit || 50, 500));
	let nodes: Element[];
	try {
		nodes = args.all
			? Array.from(doc.querySelectorAll(args.selector))
			: [doc.querySelector(args.selector)].filter((node): node is Element => node !== null);
	} catch {
		return { error: `"${args.selector}" is not a valid CSS selector` };
	}
	const collapse = (value: string): string => value.replace(/\s+/gu, ' ').trim();
	const items: Record<string, unknown>[] = [];
	for (const node of nodes.slice(0, limit)) {
		const item: Record<string, unknown> = { tag: node.tagName.toLowerCase() };
		if (args.text) {
			const text = collapse((node as HTMLElement).innerText ?? node.textContent ?? '');
			if (text !== '') item.text = text.slice(0, 2000);
		}
		if (Array.isArray(args.attrs) && args.attrs.length > 0) {
			const attrs: Record<string, string> = {};
			for (const name of args.attrs) {
				const value = node.getAttribute(name);
				if (value !== null) attrs[name] = value;
			}
			if (Object.keys(attrs).length > 0) item.attrs = attrs;
		}
		const href = node.getAttribute('href');
		if (href !== null && href !== '') {
			try {
				item.href = new URL(href, doc.baseURI).href;
			} catch {
				item.href = href;
			}
		}
		const rect = node.getBoundingClientRect();
		item.rect = {
			x: Math.round(rect.left + window.scrollX),
			y: Math.round(rect.top + window.scrollY),
			width: Math.round(rect.width),
			height: Math.round(rect.height)
		};
		if (args.html) item.html = node.outerHTML.slice(0, 4000);
		items.push(item);
	}
	return { title: doc.title, url: location.href, items, truncated: nodes.length > items.length, total: nodes.length };
}

/** Click, type, fill, select and submit. */
export async function dshActPage(args: {
	action: string;
	ref?: string;
	selector?: string;
	text?: string;
	value?: string;
	key?: string;
	fields?: Record<string, string | null>;
	form?: string;
	submit: boolean;
	waitMs: number;
	waitFor?: string;
}): Promise<Record<string, unknown>> {
	const doc = document;
	const state = ((globalThis as unknown as Record<string, unknown>).__dshBridge as
		| { refs: Map<string, Element> }
		| undefined);
	const collapse = (value: string): string => value.replace(/\s+/gu, ' ').trim();

	const errors: string[] = [];
	const onError = (event: ErrorEvent): void => {
		errors.push(`${event.message} (${event.filename ?? ''}:${event.lineno ?? 0})`);
	};
	const onRejection = (event: PromiseRejectionEvent): void => {
		const reason = event.reason as { message?: string } | string;
		errors.push(`unhandled rejection: ${typeof reason === 'string' ? reason : reason?.message ?? String(reason)}`);
	};

	let mutations = 0;
	const observer = new MutationObserver((records) => {
		mutations += records.length;
	});

	const describe = (element: Element | null): Record<string, unknown> | undefined => {
		if (element === null) return undefined;
		const role = element.getAttribute('role') ?? element.tagName.toLowerCase();
		const name = collapse(element.getAttribute('aria-label') ?? element.textContent ?? '').slice(0, 80);
		const result: Record<string, unknown> = { role, tag: element.tagName.toLowerCase() };
		if (name !== '') result.name = name;
		return result;
	};

	const find = (): Element | null => {
		if (args.ref !== undefined && args.ref !== '') {
			const element = state?.refs.get(args.ref) ?? null;
			if (element === null || !element.isConnected) {
				throw new Error(`ref ${args.ref} is not valid any more; take a fresh browser_snapshot`);
			}
			return element;
		}
		if (args.selector !== undefined && args.selector !== '') {
			try {
				return doc.querySelector(args.selector);
			} catch {
				throw new Error(`"${args.selector}" is not a valid CSS selector`);
			}
		}
		if (args.text !== undefined && args.text !== '') {
			const wanted = collapse(args.text).toLowerCase();
			const candidates = Array.from(doc.querySelectorAll('a,button,input,select,textarea,summary,[role],[onclick],[tabindex]'));
			const exact = candidates.find((element) => {
				const label = collapse(element.getAttribute('aria-label') ?? '') || collapse(element.textContent ?? '');
				return label.toLowerCase() === wanted;
			});
			if (exact !== undefined) return exact;
			const partial = candidates.find((element) => collapse(element.textContent ?? '').toLowerCase().includes(wanted));
			if (partial !== undefined) return partial;
			throw new Error(`no element has the text "${args.text}"`);
		}
		return null;
	};

	const setValue = (element: Element, value: string): void => {
		const control = element as HTMLInputElement | HTMLTextAreaElement;
		const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
		const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
		control.focus();
		if (setter !== undefined) setter.call(control, value);
		else control.value = value;
		control.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
		control.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
	};

	const fireKey = (element: Element, key: string, type: 'keydown' | 'keypress' | 'keyup'): void => {
		const code = key.length === 1 ? `Key${key.toUpperCase()}` : key;
		element.dispatchEvent(new KeyboardEvent(type, { key, code, bubbles: true, cancelable: true }));
	};

	const submitForm = (form: HTMLFormElement): boolean => {
		if (typeof form.requestSubmit === 'function') {
			form.requestSubmit();
			return true;
		}
		form.submit();
		return true;
	};

	const resolveForm = (target: Element | null): HTMLFormElement | null => {
		if (args.form !== undefined && args.form !== '') {
			if (state?.refs.has(args.form)) {
				const element = state.refs.get(args.form);
				if (element instanceof HTMLFormElement) return element;
				const nested = element?.closest('form');
				if (nested !== null && nested !== undefined) return nested;
			}
			try {
				const found = doc.querySelector(args.form);
				if (found instanceof HTMLFormElement) return found;
				const nested = found?.closest('form');
				if (nested !== null && nested !== undefined) return nested;
			} catch {
				// Not a selector; fall through.
			}
		}
		if (target !== null) {
			if (target instanceof HTMLFormElement) return target;
			const nested = target.closest('form');
			if (nested !== null) return nested;
		}
		const forms = doc.querySelectorAll('form');
		return forms.length === 1 ? (forms[0] as HTMLFormElement) : null;
	};

	const findField = (form: HTMLFormElement | null, name: string): Element | null => {
		const scope: ParentNode = form ?? doc;
		const escaped = name.replace(/["\\]/gu, '\\$&');
		const direct = scope.querySelector(`[name="${escaped}"], #${CSS.escape(name)}, [aria-label="${escaped}"], [placeholder="${escaped}"]`);
		if (direct !== null) return direct;
		const lowered = name.toLowerCase();
		for (const candidate of Array.from(scope.querySelectorAll('input, select, textarea'))) {
			const labels = (candidate as HTMLInputElement).labels;
			const labelText = labels !== null && labels !== undefined && labels.length > 0 ? collapse(labels[0]?.textContent ?? '') : '';
			const haystack = [
				candidate.getAttribute('name') ?? '',
				candidate.getAttribute('id') ?? '',
				candidate.getAttribute('placeholder') ?? '',
				candidate.getAttribute('aria-label') ?? '',
				labelText
			].join(' ').toLowerCase();
			if (haystack.includes(lowered)) return candidate;
		}
		return null;
	};

	const urlBefore = location.href;
	const titleBefore = doc.title;
	const bodyBefore = doc.body?.innerText.length ?? 0;

	window.addEventListener('error', onError);
	window.addEventListener('unhandledrejection', onRejection);
	observer.observe(doc.documentElement, { childList: true, subtree: true, attributes: true, characterData: true });

	let target: Element | null = null;
	let value: string | undefined;
	let filled: number | undefined;
	let missing: string[] | undefined;
	let submitted: boolean | undefined;
	let mayNavigate = false;
	const action = args.action;

	try {
		switch (action) {
			case 'fillForm':
			case 'submitForm': {
				const form = resolveForm(target);
				if (form === null) throw new Error('no form found: pass form as a selector or ref, or open the page with exactly one form');
				target = form;
				if (action === 'submitForm') {
					submitted = submitForm(form);
					mayNavigate = submitted;
				} else {
					const fields = args.fields ?? {};
					filled = 0;
					missing = [];
					for (const [name, wanted] of Object.entries(fields)) {
						const field = findField(form, name);
						if (field === null) {
							missing.push(name);
							continue;
						}
						if (field instanceof HTMLSelectElement) {
							const option = Array.from(field.options).find((candidate) => candidate.value === wanted || candidate.label === wanted || candidate.text === wanted);
							if (option === undefined) {
								missing.push(name);
								continue;
							}
							field.value = option.value;
							field.dispatchEvent(new Event('input', { bubbles: true }));
							field.dispatchEvent(new Event('change', { bubbles: true }));
							filled += 1;
							continue;
						}
						if (field instanceof HTMLInputElement && (field.type === 'checkbox' || field.type === 'radio')) {
							const desired = wanted !== null && wanted !== '' && wanted !== 'false';
							if (field.checked !== desired) field.click();
							filled += 1;
							continue;
						}
						setValue(field, wanted ?? '');
						filled += 1;
					}
					if (args.submit) {
						submitted = submitForm(form);
						mayNavigate = submitted;
					}
				}
				break;
			}
			default: {
				target = find();
				if (target === null) throw new Error('no target element: pass ref, selector or text');
				const element = target;
				(element as HTMLElement).scrollIntoView?.({ block: 'center', inline: 'nearest' });
				switch (action) {
					case 'click': {
						const control = element as HTMLInputElement;
						const submitControl = element.tagName === 'BUTTON' && control.type === 'submit';
						const submitInput = element.tagName === 'INPUT' && (control.type === 'submit' || control.type === 'image');
						const link = element.tagName === 'A' && (element as HTMLAnchorElement).getAttribute('href') !== null && (element as HTMLAnchorElement).getAttribute('href') !== '';
						if (submitControl || submitInput || link) mayNavigate = true;
						if (typeof (element as HTMLElement).click === 'function') (element as HTMLElement).click();
						else element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
						break;
					}
					case 'dblclick': {
						(element as HTMLElement).click?.();
						element.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, detail: 2 }));
						break;
					}
					case 'rightclick':
						element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
						break;
					case 'hover':
						element.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
						element.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
						element.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
						element.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
						break;
					case 'focus':
						(element as HTMLElement).focus();
						break;
					case 'blur':
						(element as HTMLElement).blur();
						break;
					case 'fill':
						setValue(element, args.value ?? '');
						value = (element as HTMLInputElement).value;
						break;
					case 'type': {
						(element as HTMLElement).focus();
						setValue(element, '');
						const text = args.value ?? '';
						for (const character of text) {
							fireKey(element, character, 'keydown');
							fireKey(element, character, 'keypress');
							const control = element as HTMLInputElement;
							const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
							const next = `${control.value ?? ''}${character}`;
							if (setter !== undefined) setter.call(control, next);
							else control.value = next;
							control.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
							fireKey(element, character, 'keyup');
						}
						element.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
						value = (element as HTMLInputElement).value;
						break;
					}
					case 'clear':
						setValue(element, '');
						value = '';
						break;
					case 'press': {
						const key = args.key ?? 'Enter';
						if (key === 'Enter' && element.closest('form') !== null) mayNavigate = true;
						(element as HTMLElement).focus?.();
						fireKey(element, key, 'keydown');
						fireKey(element, key, 'keypress');
						fireKey(element, key, 'keyup');
						break;
					}
					case 'select': {
						const select = element as HTMLSelectElement;
						const wanted = args.value ?? '';
						const option = Array.from(select.options ?? []).find((candidate) => candidate.value === wanted || candidate.label === wanted || candidate.text === wanted);
						if (option === undefined) throw new Error(`the select has no option "${wanted}"`);
						select.value = option.value;
						select.dispatchEvent(new Event('input', { bubbles: true }));
						select.dispatchEvent(new Event('change', { bubbles: true }));
						value = select.value;
						break;
					}
					case 'check':
					case 'uncheck': {
						const control = element as HTMLInputElement;
						const desired = action === 'check';
						if (control.checked !== desired) {
							if (typeof control.click === 'function') control.click();
							else control.checked = desired;
						}
						if (control.checked !== desired) {
							control.checked = desired;
							control.dispatchEvent(new Event('input', { bubbles: true }));
							control.dispatchEvent(new Event('change', { bubbles: true }));
						}
						value = String(control.checked);
						break;
					}
					case 'submit': {
						const form = resolveForm(element);
						if (form === null) throw new Error('the element is not inside a form');
						submitted = submitForm(form);
						mayNavigate = submitted;
						break;
					}
					case 'scroll':
						(element as HTMLElement).scrollIntoView({ block: 'center', behavior: 'instant' as ScrollBehavior });
						break;
					default:
						throw new Error(`unknown action "${action}"`);
				}
			}
		}

		const waitMs = Math.max(0, Math.min(args.waitMs ?? 350, 30_000));
		if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));

		// A submit or link click navigates a little after the click handler returns.
		// Give the navigation a quiet moment so the result names the new URL instead
		// of reporting "nothing changed" on a page that is about to be replaced.
		if (mayNavigate && location.href === urlBefore) {
			const grace = Date.now() + 3000;
			while (Date.now() < grace && location.href === urlBefore) {
				await new Promise((resolve) => setTimeout(resolve, 50));
			}
		}

		let waited: number | undefined;
		let waitedFound: boolean | undefined;
		if (args.waitFor !== undefined && args.waitFor !== '') {
			const started = Date.now();
			const deadline = started + 10_000;
			waitedFound = false;
			while (Date.now() < deadline) {
				if (doc.querySelector(args.waitFor) !== null) {
					waitedFound = true;
					break;
				}
				await new Promise((resolve) => setTimeout(resolve, 120));
			}
			waited = Math.round((Date.now() - started) / 100) / 10;
		}

		const urlAfter = location.href;
		const navigated = urlAfter !== urlBefore;
		const changed = !navigated && (mutations > 0 || doc.title !== titleBefore || (doc.body?.innerText.length ?? 0) !== bodyBefore);

		const result: Record<string, unknown> = {
			ok: true,
			target: describe(target),
			url: urlAfter,
			title: doc.title,
			navigated,
			changed
		};
		if (value !== undefined) result.value = value;
		if (filled !== undefined) result.filled = filled;
		if (missing !== undefined) result.missing = missing;
		if (submitted !== undefined) result.submitted = submitted;
		if (waited !== undefined) {
			result.waited = waited;
			result.waitedFound = waitedFound;
		}
		if (errors.length > 0) result.errors = errors.slice(0, 5);
		return result;
	} catch (error) {
		return {
			ok: false,
			error: String((error as Error)?.message ?? error),
			target: describe(target),
			url: location.href,
			title: doc.title,
			...(errors.length > 0 ? { errors: errors.slice(0, 5) } : {})
		};
	} finally {
		observer.disconnect();
		window.removeEventListener('error', onError);
		window.removeEventListener('unhandledrejection', onRejection);
	}
}

/** Wait for a selector, some text, or a URL fragment. */
export async function dshWaitPage(args: {
	selector?: string;
	text?: string;
	urlContains?: string;
	gone: boolean;
	timeoutMs: number;
}): Promise<Record<string, unknown>> {
	const doc = document;
	const started = Date.now();
	const deadline = started + Math.max(500, Math.min(args.timeoutMs || 10_000, 60_000));
	const collapse = (value: string): string => value.replace(/\s+/gu, ' ').trim();

	const matches = (): boolean => {
		const checks: boolean[] = [];
		if (args.selector !== undefined && args.selector !== '') {
			try {
				checks.push(doc.querySelector(args.selector) !== null);
			} catch {
				checks.push(false);
			}
		}
		if (args.text !== undefined && args.text !== '') {
			const haystack = collapse(doc.body?.innerText ?? '').toLowerCase();
			checks.push(haystack.includes(collapse(args.text).toLowerCase()));
		}
		if (args.urlContains !== undefined && args.urlContains !== '') {
			checks.push(location.href.includes(args.urlContains));
		}
		if (checks.length === 0) return false;
		const present = checks.every(Boolean);
		return args.gone ? !present : present;
	};

	let ok = matches();
	while (!ok && Date.now() < deadline) {
		await new Promise((resolve) => setTimeout(resolve, 150));
		ok = matches();
	}
	return { ok, elapsedMs: Date.now() - started, url: location.href, title: doc.title };
}

/** Run code in the page and bring back its value and console output. */
export async function dshEvalPage(args: {
	code: string;
	awaitPromise: boolean;
	timeoutMs: number;
}): Promise<Record<string, unknown>> {
	const logs: string[] = [];
	const errors: string[] = [];
	const original: Record<string, unknown> = {};

	const format = (value: unknown): string => {
		if (value === null) return 'null';
		if (value === undefined) return 'undefined';
		const type = typeof value;
		if (type === 'string') return value as string;
		if (type === 'number' || type === 'boolean' || type === 'bigint') return String(value);
		if (type === 'function') return `[function ${(value as { name?: string }).name || 'anonymous'}]`;
		if (type === 'symbol') return (value as symbol).toString();
		if (value instanceof Error) return `${value.name}: ${value.message}`;
		if (typeof Node !== 'undefined' && value instanceof Node) {
			const element = value as Element;
			if (element.nodeType === 1) return `<${element.tagName.toLowerCase()}${element.id === '' ? '' : `#${element.id}`}>`;
			return `[node ${element.nodeName}]`;
		}
		try {
			const text = JSON.stringify(value);
			return text === undefined ? String(value) : text.length > 500 ? `${text.slice(0, 500)}…` : text;
		} catch {
			return String(value);
		}
	};

	const toJson = (value: unknown, depth = 0): unknown => {
		if (value === undefined) return { __type: 'undefined' };
		if (value === null) return null;
		const type = typeof value;
		if (type === 'string' || type === 'number' || type === 'boolean') return value;
		if (type === 'bigint') return String(value);
		if (type === 'function') return `[function ${(value as { name?: string }).name || 'anonymous'}]`;
		if (type === 'symbol') return (value as symbol).toString();
		if (value instanceof Error) return { name: value.name, message: value.message, stack: (value.stack ?? '').split('\n').slice(0, 4) };
		if (typeof Node !== 'undefined' && value instanceof Node) return format(value);
		if (depth > 6) return '[deep]';
		if (Array.isArray(value)) return value.slice(0, 500).map((entry) => toJson(entry, depth + 1));
		if (value instanceof Map) return Array.from(value.entries()).slice(0, 200).map(([k, v]) => [toJson(k, depth + 1), toJson(v, depth + 1)]);
		if (value instanceof Set) return Array.from(value.values()).slice(0, 200).map((entry) => toJson(entry, depth + 1));
		const out: Record<string, unknown> = {};
		for (const [key, entry] of Object.entries(value as Record<string, unknown>).slice(0, 200)) {
			out[key] = toJson(entry, depth + 1);
		}
		return out;
	};

	for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
		original[level] = (console as unknown as Record<string, unknown>)[level];
		(console as unknown as Record<string, unknown>)[level] = (...parts: unknown[]): void => {
			logs.push(`${level.toUpperCase()} ${parts.map(format).join(' ')}`);
			if (logs.length > 300) logs.shift();
		};
	}
	const onError = (event: ErrorEvent): void => {
		errors.push(`${event.message} (${event.filename ?? ''}:${event.lineno ?? 0})`);
	};
	window.addEventListener('error', onError);

	try {
		const AsyncFunction = (async () => undefined).constructor as new (...parts: string[]) => (...parts: unknown[]) => Promise<unknown>;
		/**
		 * Code is either one expression or a statement list. `return (code)` covers
		 * the first; an indirect `eval` covers the second, because eval hands back
		 * the completion value of the last statement exactly like the devtools
		 * console does. A body with an explicit `return` needs the third form.
		 */
		const run = async (): Promise<unknown> => {
			try {
				return await new AsyncFunction(`return (${args.code}\n)`).call(window);
			} catch (error) {
				if (!(error instanceof SyntaxError)) throw error;
			}
			try {
				return await new AsyncFunction(`return (0, eval)(${JSON.stringify(args.code)});`).call(window);
			} catch (error) {
				if (!(error instanceof SyntaxError) || !/\breturn\b/u.test(args.code)) throw error;
			}
			return await new AsyncFunction(args.code).call(window);
		};
		let value = await run();
		if (!args.awaitPromise && value !== null && typeof value === 'object' && typeof (value as { then?: unknown }).then === 'function') {
			// The caller asked not to wait; report the promise rather than hang.
			return {
				ok: true,
				type: 'promise',
				value: '[promise not awaited]',
				logs,
				title: document.title,
				url: location.href
			};
		}
		const type = value === null ? 'null' : typeof value;
		return {
			ok: true,
			type,
			value: toJson(value),
			logs,
			...(errors.length > 0 ? { pageErrors: errors.slice(0, 5) } : {}),
			title: document.title,
			url: location.href
		};
	} catch (error) {
		const failure = error as Error;
		return {
			ok: false,
			errorName: failure?.name ?? 'Error',
			error: String(failure?.message ?? failure),
			logs,
			title: document.title,
			url: location.href
		};
	} finally {
		for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
			(console as unknown as Record<string, unknown>)[level] = original[level];
		}
		window.removeEventListener('error', onError);
	}
}

/** Where an element sits on the page, for cropping a screenshot. */
export async function dshElementRect(args: { ref?: string; selector?: string }): Promise<Record<string, unknown>> {
	const state = ((globalThis as unknown as Record<string, unknown>).__dshBridge as { refs: Map<string, Element> } | undefined);
	let element: Element | null = null;
	if (args.ref !== undefined && args.ref !== '') {
		element = state?.refs.get(args.ref) ?? null;
		if (element === null) return { ok: false, error: `ref ${args.ref} is not valid in this page any more; take a fresh browser_snapshot` };
	} else if (args.selector !== undefined && args.selector !== '') {
		try {
			element = document.querySelector(args.selector);
		} catch {
			return { ok: false, error: `"${args.selector}" is not a valid CSS selector` };
		}
	}
	if (element === null) return { ok: false, error: 'no element matched' };
	element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' as ScrollBehavior });
	await new Promise((resolve) => setTimeout(resolve, 120));
	const rect = element.getBoundingClientRect();
	return {
		ok: true,
		rect: {
			x: Math.round(rect.left + window.scrollX),
			y: Math.round(rect.top + window.scrollY),
			width: Math.round(rect.width),
			height: Math.round(rect.height)
		},
		url: location.href,
		title: document.title,
		scrollY: Math.round(window.scrollY)
	};
}
