window.__ModuleLoader__.load({
	id: "dsh-browser-bridge",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");

		//#region lib/types/client/index.js
		/** This package's copy namespace. */
		const NS = "browserBridge";

		/** Browser services: the slot registry and copy. */
		const inject = ["slots", "locale"];

		/** Sidebar entry and main-page key. */
		const PANEL_ID = "browser-bridge";

		/** Host route: pairing key, endpoint and connected browsers. */
		const STATUS_URL = "/api/browser-bridge/status";

		/** Host route: rotate the pairing key. */
		const KEY_URL = "/api/browser-bridge/key";

		/** Host route: move the screenshot folder. */
		const SETTINGS_URL = "/api/browser-bridge/settings";

		/** How often the panel refreshes while it is open. */
		const POLL_MS = 3000;

		const el = react.createElement;

		const zh = {
			"panel.title": "浏览器桥接",
			"panel.lead": "让聊天驱动你正在使用的浏览器：历史、书签、标签页、页面内容、表单、脚本与截图。",
			"state.connected": "已连接：{count} 个浏览器",
			"state.none": "没有浏览器连接",
			"state.loading": "正在检查…",
			"state.error": "无法读取桥接状态：{message}",
			"browsers.title": "已连接的浏览器",
			"browsers.empty": "安装扩展并在其设置里粘贴配对密钥，浏览器会自行连接。",
			"browsers.ready": "就绪",
			"browsers.waiting": "等待握手",
			"browsers.since": "连接于 {when}",
			"browsers.pending": "{count} 个请求进行中",
			"pair.title": "配对密钥",
			"pair.hint": "扩展用它证明自己是你的浏览器。它等同于浏览器控制权，请勿分享。",
			"pair.copy": "复制",
			"pair.copied": "已复制",
			"pair.rotate": "重新生成",
			"pair.rotateConfirm": "重新生成密钥会断开所有已连接的浏览器，之后需要在扩展里粘贴新密钥。继续？",
			"pair.rotated": "密钥已重新生成，请在各扩展中更新。",
			"pair.rotateFailed": "无法重新生成：{message}",
			"endpoint.title": "连接地址",
			"endpoint.hint": "扩展连接到此 WebSocket 地址；密钥已包含在内。",
			"shots.title": "截图目录",
			"shots.hint": "截图保存在这里。可填写任意可写目录；留空则回到默认目录。",
			"shots.save": "保存",
			"shots.reset": "默认",
			"shots.saved": "截图目录已设为 {path}",
			"shots.failed": "无法更改目录：{message}",
			"shots.pinned": "目录由插件配置固定（config.shotsDir），此处不可更改。",
			"shots.defaultHint": "默认：{path}",
			"install.title": "安装扩展",
			"install.step1": "构建扩展：在 dsh-browser-extension 里运行 npm install 和 npm run build。",
			"install.step2": "Chromium（Chrome、Edge、Brave、Arc）：打开 chrome://extensions，启用开发者模式，选择“加载已解压的扩展程序”，指向 .output/chrome-mv3。",
			"install.step3": "Firefox：运行 npm run build:firefox，打开 about:debugging#/runtime/this-firefox，选择“临时载入附加组件”，指向 .output/firefox-mv2/manifest.json。",
			"install.step4": "打开扩展选项页，粘贴上面的密钥，保存。状态行变绿即表示已连接。",
			"install.path": "扩展源码位于 DSH 插件仓库的 dsh-browser-extension 目录。",
			"tools.title": "模型可以做什么",
			"tools.hint": "每次调用都作用于扩展所在的浏览器；没有参数时使用当前活动标签页。",
			"tool.status": "browser_status — 检查连接与活动标签页",
			"tool.tabs": "browser_tabs — 列出、打开、关闭、切换、导航、恢复已关闭标签页",
			"tool.history": "browser_history — 搜索历史记录与访问记录",
			"tool.bookmarks": "browser_bookmarks — 读取和修改书签",
			"tool.read": "browser_read — 把页面读成文本、Markdown 或 HTML",
			"tool.snapshot": "browser_snapshot — 列出可交互元素及其引用",
			"tool.query": "browser_query — 用选择器精确提取数据",
			"tool.act": "browser_act — 点击、输入、选择、填表、提交",
			"tool.wait": "browser_wait — 等待元素、文本或地址",
			"tool.eval": "browser_eval — 在页面里执行 JavaScript",
			"tool.cdp": "browser_cdp — 发送 DevTools 协议命令",
			"tool.console": "browser_console — 读取控制台与网络记录",
			"tool.shot": "browser_screenshot — 视口、整页或单个元素截图",
			"notice.copied": "密钥已复制到剪贴板。"
		};

		const en = {
			"panel.title": "Browser bridge",
			"panel.lead": "Let a chat drive the browser you actually use: history, bookmarks, tabs, page content, forms, scripts and screenshots.",
			"state.connected": "Connected: {count} browser(s)",
			"state.none": "No browser is connected",
			"state.loading": "Checking…",
			"state.error": "The bridge status could not be read: {message}",
			"browsers.title": "Connected browsers",
			"browsers.empty": "Install the extension and paste the pairing key into its options; it connects by itself.",
			"browsers.ready": "ready",
			"browsers.waiting": "waiting for handshake",
			"browsers.since": "connected {when}",
			"browsers.pending": "{count} request(s) in flight",
			"pair.title": "Pairing key",
			"pair.hint": "The extension proves it is your browser with this key. It is browser control — do not share it.",
			"pair.copy": "Copy",
			"pair.copied": "Copied",
			"pair.rotate": "New key",
			"pair.rotateConfirm": "A new key disconnects every connected browser; you then paste the new key into each extension. Continue?",
			"pair.rotated": "Key rotated. Update it in each extension.",
			"pair.rotateFailed": "The key could not be rotated: {message}",
			"endpoint.title": "Endpoint",
			"endpoint.hint": "The extension connects to this WebSocket address; the key is already in it.",
			"shots.title": "Screenshot folder",
			"shots.hint": "Screenshots are saved here. Type any writable folder; an empty value goes back to the default.",
			"shots.save": "Save",
			"shots.reset": "Default",
			"shots.saved": "Screenshots now go to {path}",
			"shots.failed": "The folder could not be changed: {message}",
			"shots.pinned": "The folder is fixed by the plugin config (config.shotsDir), so it cannot be changed here.",
			"shots.defaultHint": "default: {path}",
			"install.title": "Install the extension",
			"install.step1": "Build it: run npm install and npm run build inside dsh-browser-extension.",
			"install.step2": "Chromium (Chrome, Edge, Brave, Arc): open chrome://extensions, enable Developer mode, choose “Load unpacked” and pick .output/chrome-mv3.",
			"install.step3": "Firefox: run npm run build:firefox, open about:debugging#/runtime/this-firefox, choose “Load Temporary Add-on” and pick .output/firefox-mv2/manifest.json.",
			"install.step4": "Open the extension options, paste the key above and save. The status line turns green when it is connected.",
			"install.path": "The extension source lives in the dsh-browser-extension folder of this DSH plugin repository.",
			"tools.title": "What the model can do",
			"tools.hint": "Every call acts on the browser that holds the extension; with no arguments it uses the active tab.",
			"tool.status": "browser_status — check the link and the active tab",
			"tool.tabs": "browser_tabs — list, open, close, activate, navigate, restore closed tabs",
			"tool.history": "browser_history — search history and visits",
			"tool.bookmarks": "browser_bookmarks — read and change bookmarks",
			"tool.read": "browser_read — a page as text, markdown or HTML",
			"tool.snapshot": "browser_snapshot — interactive elements with refs",
			"tool.query": "browser_query — precise extraction with a selector",
			"tool.act": "browser_act — click, type, select, fill and submit forms",
			"tool.wait": "browser_wait — wait for an element, text or URL",
			"tool.eval": "browser_eval — run JavaScript in the page",
			"tool.cdp": "browser_cdp — send DevTools protocol commands",
			"tool.console": "browser_console — console and network records",
			"tool.shot": "browser_screenshot — viewport, full page or one element",
			"notice.copied": "The key is on your clipboard."
		};

		const ru = {
			"panel.title": "Мост к браузеру",
			"panel.lead": "Чат управляет браузером, которым вы пользуетесь: история, закладки, вкладки, содержимое страниц, формы, скрипты и скриншоты.",
			"state.connected": "Подключено браузеров: {count}",
			"state.none": "Браузер не подключён",
			"state.loading": "Проверяю…",
			"state.error": "Не удалось прочитать состояние моста: {message}",
			"browsers.title": "Подключённые браузеры",
			"browsers.empty": "Установите расширение и вставьте ключ в его настройки — браузер подключится сам.",
			"browsers.ready": "готов",
			"browsers.waiting": "ждёт рукопожатия",
			"browsers.since": "подключён {when}",
			"browsers.pending": "запросов в работе: {count}",
			"pair.title": "Ключ сопряжения",
			"pair.hint": "Этим ключом расширение доказывает, что оно — ваш браузер. Это доступ к браузеру: никому его не передавайте.",
			"pair.copy": "Скопировать",
			"pair.copied": "Скопировано",
			"pair.rotate": "Новый ключ",
			"pair.rotateConfirm": "Новый ключ отключит все подключённые браузеры; после этого вставьте новый ключ в каждое расширение. Продолжить?",
			"pair.rotated": "Ключ обновлён. Вставьте его в расширения.",
			"pair.rotateFailed": "Не удалось обновить ключ: {message}",
			"endpoint.title": "Адрес",
			"endpoint.hint": "Расширение подключается к этому WebSocket-адресу; ключ уже в нём.",
			"shots.title": "Папка скриншотов",
			"shots.hint": "Сюда сохраняются скриншоты. Можно указать любую доступную для записи папку; пустое значение вернёт папку по умолчанию.",
			"shots.save": "Сохранить",
			"shots.reset": "По умолчанию",
			"shots.saved": "Скриншоты сохраняются в {path}",
			"shots.failed": "Не удалось изменить папку: {message}",
			"shots.pinned": "Папка задана конфигурацией плагина (config.shotsDir), здесь её не изменить.",
			"shots.defaultHint": "по умолчанию: {path}",
			"install.title": "Установка расширения",
			"install.step1": "Соберите расширение: в папке dsh-browser-extension выполните npm install и npm run build.",
			"install.step2": "Chromium (Chrome, Edge, Brave, Arc): откройте chrome://extensions, включите режим разработчика, выберите «Загрузить распакованное расширение» и укажите .output/chrome-mv3.",
			"install.step3": "Firefox: выполните npm run build:firefox, откройте about:debugging#/runtime/this-firefox, выберите «Загрузить временное дополнение» и укажите .output/firefox-mv2/manifest.json.",
			"install.step4": "Откройте настройки расширения, вставьте ключ выше и сохраните. Строка состояния станет зелёной, когда соединение установится.",
			"install.path": "Исходники расширения лежат в папке dsh-browser-extension этого репозитория плагинов DSH.",
			"tools.title": "Что умеет модель",
			"tools.hint": "Каждый вызов действует на браузер с расширением; без аргументов — на активную вкладку.",
			"tool.status": "browser_status — проверить связь и активную вкладку",
			"tool.tabs": "browser_tabs — список, открытие, закрытие, переходы, восстановление закрытых",
			"tool.history": "browser_history — поиск по истории и посещениям",
			"tool.bookmarks": "browser_bookmarks — чтение и правка закладок",
			"tool.read": "browser_read — страница как текст, markdown или HTML",
			"tool.snapshot": "browser_snapshot — интерактивные элементы со ссылками-рефами",
			"tool.query": "browser_query — точная выборка по селектору",
			"tool.act": "browser_act — клики, ввод, выбор, заполнение и отправка форм",
			"tool.wait": "browser_wait — ждать элемент, текст или адрес",
			"tool.eval": "browser_eval — выполнить JavaScript на странице",
			"tool.cdp": "browser_cdp — команды протокола DevTools",
			"tool.console": "browser_console — консоль и сетевые записи",
			"tool.shot": "browser_screenshot — скриншот окна, всей страницы или элемента",
			"notice.copied": "Ключ скопирован."
		};

		/** Fill `{name}` placeholders. */
		function fill(template, values) {
			return String(template).replace(/\{(\w+)\}/g, (match, key) => (values[key] === undefined ? match : String(values[key])));
		}

		/** A local timestamp a person can read. */
		function formatWhen(value) {
			if (typeof value !== "number" || value <= 0) return "";
			const date = new Date(value);
			const pad = (part) => String(part).padStart(2, "0");
			return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
		}

		/** One host call; throws the server's message on a non-2xx answer. */
		async function callHost(method, url, body) {
			const response = await fetch(url, {
				method,
				cache: "no-store",
				...(body === undefined ? {} : {
					headers: { "content-type": "application/json" },
					body: JSON.stringify(body)
				})
			});
			let payload;
			try {
				payload = await response.json();
			} catch {
				payload = undefined;
			}
			if (!response.ok) throw new Error(payload?.error ?? `HTTP ${response.status}`);
			return payload;
		}

		/** A notice that clears itself. */
		function useNotice() {
			const [notice, setNotice] = react.useState(null);
			react.useEffect(() => {
				if (notice === null) return undefined;
				const timer = setTimeout(() => setNotice(null), 6000);
				return () => clearTimeout(timer);
			}, [notice]);
			return [notice, setNotice];
		}

		/** Copy text, falling back to a hidden textarea when the clipboard is denied. */
		async function copyText(text) {
			try {
				await navigator.clipboard.writeText(text);
				return true;
			} catch {
				const area = document.createElement("textarea");
				area.value = text;
				area.style.position = "fixed";
				area.style.opacity = "0";
				document.body.appendChild(area);
				area.select();
				const ok = document.execCommand("copy");
				area.remove();
				return ok;
			}
		}

		/** Sidebar icon: a browser window. */
		function BridgeGlyph({ size = 16 }) {
			return el("svg", {
				width: size,
				height: size,
				viewBox: "0 0 16 16",
				fill: "none",
				"aria-hidden": true
			},
				el("rect", { x: 1.5, y: 2.5, width: 13, height: 11, rx: 2, stroke: "currentColor", strokeWidth: 1.4 }),
				el("path", { d: "M1.5 6h13", stroke: "currentColor", strokeWidth: 1.4 }),
				el("circle", { cx: 4, cy: 4.25, r: 0.75, fill: "currentColor" }),
				el("circle", { cx: 6.2, cy: 4.25, r: 0.75, fill: "currentColor" })
			);
		}

		/** A small coloured status dot. */
		function Dot({ tone }) {
			return el("span", {
				style: {
					width: "8px",
					height: "8px",
					borderRadius: "999px",
					flex: "none",
					background: tone === "ok"
						? "var(--dsw-alias-state-success, #2e9e5b)"
						: tone === "warn"
							? "var(--dsw-alias-state-warning, #c98212)"
							: "var(--dsw-alias-label-caption, #8a8a8a)"
				}
			});
		}

		/** One labelled block. */
		function Section({ title, hint, children }) {
			return el("section", { style: { display: "flex", flexDirection: "column", gap: "8px" } },
				el("div", { style: { fontSize: "12px", fontWeight: 600, color: "var(--dsw-alias-label-secondary, inherit)" } }, title),
				hint === undefined ? null : el("div", { style: { fontSize: "11.5px", lineHeight: "16px", color: "var(--dsw-alias-label-tertiary, inherit)" } }, hint),
				children);
		}

		/** A monospace, selectable line. */
		function Mono({ children }) {
			return el("code", {
				style: {
					display: "block",
					fontSize: "11.5px",
					lineHeight: "18px",
					padding: "6px 8px",
					borderRadius: "6px",
					background: "var(--dsw-alias-bg-sunken, rgba(127,127,127,.1))",
					wordBreak: "break-all",
					userSelect: "all"
				}
			}, children);
		}

		/** One button. */
		function Button({ children, onClick, disabled, tone }) {
			return el("button", {
				type: "button",
				onClick,
				disabled,
				style: {
					height: "26px",
					padding: "0 10px",
					fontSize: "12px",
					fontWeight: 500,
					borderRadius: "6px",
					cursor: disabled ? "default" : "pointer",
					opacity: disabled ? 0.55 : 1,
					color: tone === "primary" ? "#fff" : "var(--dsw-alias-label-primary, inherit)",
					background: tone === "primary" ? "var(--dsw-alias-brand-primary, #2f6bff)" : "transparent",
					border: tone === "primary" ? "none" : "1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.35))"
				}
			}, children);
		}

		/**
		 * The panel page: pairing key, connection state, install steps.
		 * @param props.t the bound translator.
		 */
		function BridgePanel({ t }) {
			const [state, setState] = react.useState({ loading: true, error: null, data: null });
			const [notice, setNotice] = useNotice();
			const [busy, setBusy] = react.useState(false);
			const [copied, setCopied] = react.useState(false);

			const load = react.useCallback(async () => {
				try {
					const data = await callHost("GET", STATUS_URL);
					setState({ loading: false, error: null, data });
				} catch (error) {
					setState({ loading: false, error: String(error?.message ?? error), data: null });
				}
			}, []);

			react.useEffect(() => {
				let live = true;
				const tick = () => {
					if (live) load();
				};
				tick();
				const timer = setInterval(tick, POLL_MS);
				return () => {
					live = false;
					clearInterval(timer);
				};
			}, [load]);

			const data = state.data;
			const sessions = Array.isArray(data?.sessions) ? data.sessions : [];
			const connected = sessions.length > 0;
			// The folder is edited in a draft: the panel polls every few seconds,
			// and a refresh must not erase what the person is typing.
			const [shotsDraft, setShotsDraft] = react.useState(null);
			react.useEffect(() => {
				if (data?.shotsDir === undefined) return;
				setShotsDraft((current) => (current === null ? data.shotsDir : current));
			}, [data?.shotsDir]);

			const onCopy = async () => {
				if (data?.key === undefined) return;
				if (await copyText(data.key)) {
					setCopied(true);
					setNotice(t("notice.copied"));
					setTimeout(() => setCopied(false), 2500);
				}
			};

			const onRotate = async () => {
				if (!window.confirm(t("pair.rotateConfirm"))) return;
				setBusy(true);
				try {
					const next = await callHost("POST", KEY_URL, {});
					setState({ loading: false, error: null, data: next });
					setNotice(t("pair.rotated"));
				} catch (error) {
					setNotice(fill(t("pair.rotateFailed"), { message: String(error?.message ?? error) }));
				} finally {
					setBusy(false);
				}
			};

			const onSaveShots = async () => {
				if (typeof shotsDraft !== "string") return;
				setBusy(true);
				try {
					const next = await callHost("POST", SETTINGS_URL, { shotsDir: shotsDraft });
					setState({ loading: false, error: null, data: next });
					setShotsDraft(next?.shotsDir ?? shotsDraft);
					setNotice(fill(t("shots.saved"), { path: next?.shotsDir ?? shotsDraft }));
				} catch (error) {
					setNotice(fill(t("shots.failed"), { message: String(error?.message ?? error) }));
				} finally {
					setBusy(false);
				}
			};

			const onResetShots = async () => {
				setBusy(true);
				try {
					const next = await callHost("POST", SETTINGS_URL, { shotsDir: "" });
					setState({ loading: false, error: null, data: next });
					setShotsDraft(next?.shotsDir ?? "");
					setNotice(fill(t("shots.saved"), { path: next?.shotsDir ?? "" }));
				} catch (error) {
					setNotice(fill(t("shots.failed"), { message: String(error?.message ?? error) }));
				} finally {
					setBusy(false);
				}
			};

			const statusLine = state.loading
				? t("state.loading")
				: state.error !== null
					? fill(t("state.error"), { message: state.error })
					: connected
						? fill(t("state.connected"), { count: sessions.length })
						: t("state.none");

			return el("div", {
				style: {
					display: "flex",
					flexDirection: "column",
					gap: "20px",
					padding: "20px 24px 40px",
					maxWidth: "760px",
					fontSize: "13px",
					color: "var(--dsw-alias-label-primary, inherit)"
				}
			},
				el("header", { style: { display: "flex", flexDirection: "column", gap: "6px" } },
					el("h1", { style: { margin: 0, fontSize: "18px", fontWeight: 600 } }, t("panel.title")),
					el("p", { style: { margin: 0, fontSize: "12.5px", lineHeight: "18px", color: "var(--dsw-alias-label-secondary, inherit)" } }, t("panel.lead"))),

				el("div", {
					style: {
						display: "flex",
						alignItems: "center",
						gap: "8px",
						padding: "10px 12px",
						borderRadius: "8px",
						border: "1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.3))",
						background: "var(--dsw-alias-bg-sunken, rgba(127,127,127,.06))"
					}
				},
					el(Dot, { tone: state.error !== null ? "warn" : connected ? "ok" : "idle" }),
					el("span", { style: { fontSize: "12.5px" } }, statusLine),
					notice === null ? null : el("span", { style: { marginLeft: "auto", fontSize: "11.5px", color: "var(--dsw-alias-label-tertiary, inherit)" } }, notice)),

				el(Section, { title: t("browsers.title") },
					sessions.length === 0
						? el("div", { style: { fontSize: "12px", color: "var(--dsw-alias-label-tertiary, inherit)" } }, t("browsers.empty"))
						: el("div", { style: { display: "flex", flexDirection: "column", gap: "6px" } },
							...sessions.map((session) => el("div", {
								key: session.id,
								style: {
									display: "flex",
									flexDirection: "column",
									gap: "2px",
									padding: "8px 10px",
									borderRadius: "8px",
									border: "1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.25))"
								}
							},
								el("div", { style: { display: "flex", alignItems: "center", gap: "8px" } },
									el(Dot, { tone: session.ready === true ? "ok" : "warn" }),
									el("span", { style: { fontWeight: 500 } }, `${session.browser || "browser"} ${session.version || ""}`.trim()),
									el("span", { style: { fontSize: "11px", color: "var(--dsw-alias-label-tertiary, inherit)" } }, session.ready === true ? t("browsers.ready") : t("browsers.waiting")),
									el("span", { style: { marginLeft: "auto", fontSize: "11px", color: "var(--dsw-alias-label-caption, inherit)" } }, fill(t("browsers.since"), { when: formatWhen(session.connectedAt) }))),
								el("div", { style: { fontSize: "11px", color: "var(--dsw-alias-label-caption, inherit)" } },
									[
										session.platform === undefined || session.platform === "" ? "" : session.platform,
										session.extensionVersion === undefined || session.extensionVersion === "" ? "" : `extension ${session.extensionVersion}`,
										session.pending > 0 ? fill(t("browsers.pending"), { count: session.pending }) : ""
									].filter((part) => part !== "").join(" · ")))))),

				el(Section, { title: t("pair.title"), hint: t("pair.hint") },
					el("div", { style: { display: "flex", gap: "8px", alignItems: "stretch" } },
						el("input", {
							readOnly: true,
							value: data?.key ?? "",
							onFocus: (event) => event.target.select(),
							style: {
								flex: "1",
								height: "28px",
								padding: "0 8px",
								fontSize: "12px",
								fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
								borderRadius: "6px",
								border: "1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.35))",
								background: "transparent",
								color: "inherit"
							}
						}),
						el(Button, { onClick: onCopy, disabled: data?.key === undefined }, copied ? t("pair.copied") : t("pair.copy")),
						el(Button, { onClick: onRotate, disabled: busy }, t("pair.rotate")))),

				el(Section, { title: t("endpoint.title"), hint: t("endpoint.hint") },
					el(Mono, null, data?.pairingUrl ?? data?.endpoint ?? "—")),

				el(Section, {
					title: t("shots.title"),
					hint: data?.shotsDirPinned === true ? t("shots.pinned") : t("shots.hint")
				},
					el("div", { style: { display: "flex", gap: "8px", alignItems: "stretch" } },
						el("input", {
							value: shotsDraft ?? "",
							disabled: busy || data?.shotsDirPinned === true,
							onChange: (event) => setShotsDraft(event.target.value),
							onKeyDown: (event) => {
								if (event.key === "Enter") onSaveShots();
							},
							placeholder: data?.shotsDirDefault ?? "",
							spellCheck: false,
							style: {
								flex: "1",
								height: "28px",
								padding: "0 8px",
								fontSize: "12px",
								fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
								borderRadius: "6px",
								border: "1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.35))",
								background: "transparent",
								color: "inherit"
							}
						}),
						el(Button, {
							onClick: onSaveShots,
							disabled: busy || data?.shotsDirPinned === true || typeof shotsDraft !== "string"
						}, t("shots.save")),
						el(Button, {
							onClick: onResetShots,
							disabled: busy || data?.shotsDirPinned === true || data?.shotsDirDefault === undefined
						}, t("shots.reset"))),
					el("div", { style: { fontSize: "11.5px", color: "var(--dsw-alias-label-tertiary, inherit)" } },
						fill(t("shots.defaultHint"), { path: data?.shotsDirDefault ?? "—" }))),

				el(Section, { title: t("install.title"), hint: t("install.path") },
					el("ol", { style: { margin: 0, paddingLeft: "20px", display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px", lineHeight: "18px", color: "var(--dsw-alias-label-secondary, inherit)" } },
						el("li", null, t("install.step1")),
						el("li", null, t("install.step2")),
						el("li", null, t("install.step3")),
						el("li", null, t("install.step4")))),

				el(Section, { title: t("tools.title"), hint: t("tools.hint") },
					el("div", { style: { display: "flex", flexDirection: "column", gap: "3px", fontSize: "12px", lineHeight: "18px", color: "var(--dsw-alias-label-secondary, inherit)" } },
						...["status", "tabs", "history", "bookmarks", "read", "snapshot", "query", "act", "wait", "eval", "cdp", "console", "shot"]
							.map((name) => el("div", { key: name }, t(`tool.${name}`)))))
			);
		}

		/**
		 * The client half: a sidebar row and its page.
		 * @param ctx client context with slots and dictionaries.
		 */
		function apply(ctx) {
			const t = ctx.locale.bind(NS);
			ctx.effect(() => ctx.locale.register(NS, { zh, en, ru }), "browser-bridge: dictionaries");
			// The shell ships zh and en; Russian arrives as a language pack.
			ctx.effect(() => {
				try {
					return ctx.locale.addLanguage({ id: "ru", label: "Русский", fallback: "en" });
				} catch {
					return () => {};
				}
			}, "browser-bridge: russian language pack");
			ctx.effect(() => ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({
				name: "sidebar.panellist",
				id: PANEL_ID,
				order: 76,
				label: () => t("panel.title")
			}, BridgeGlyph)), "browser-bridge: sidebar row");
			ctx.effect(() => ctx.slots.inject("main", () => ctx.slots.register({
				name: "main",
				key: PANEL_ID,
				locale: NS
			}, BridgePanel)), "browser-bridge: panel page");
		}
		//#endregion

		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});
