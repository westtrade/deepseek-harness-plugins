window.__ModuleLoader__.load({
	id: "dsh-master-chat",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		//#region lib/types/client/index.js
		/** This package's copy namespace. */
		const NS = "masterChat";
		/** Right-panel tab id, also the slot key of its body and title. */
		const TAB_ID = "master-chat-team";
		/** The tab kind the sidebar controller opens by name. */
		const TAB_KIND = "master-chat-team";
		/** Host route answering the team of one chat. */
		const TEAM_URL = "/api/master-chat/team";
		/** How often the panel re-reads the team while it is on screen. */
		const REFRESH_MS = 5000;
		/** Composer trigger class names. */
		const TRIGGER_CLASS = { trigger: "dsmc_trigger", icon: "dsmc_icon" };
		/**
		 * Composer trigger CSS, copied from the shipped `PermissionSelect` metrics so
		 * the control sits in the tool row like the other ones.
		 */
		const TRIGGER_CSS = ".dsmc_trigger{min-width:0;max-width:220px;height:28px;color:var(--dsw-alias-label-secondary);cursor:pointer;background:0 0;border:none;border-radius:24px;outline:none;align-items:center;gap:6px;padding:0 8px;font-size:13px;font-weight:500;line-height:20px;display:inline-flex}.dsmc_trigger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}.dsmc_trigger:focus-visible{box-shadow:0 0 0 2px var(--dsw-alias-border-l3)}.dsmc_icon{color:var(--dsw-alias-label-caption);flex:none;display:inline-flex}";
		/** Style-tag identity, mirroring the loader's `data-plugin-css` convention. */
		const STYLE_TAG = "dsh-master-chat/composer.css";
		/** Browser services: slot registry, copy, the right-panel tab registry. */
		const inject = ["slots", "locale", "sidebarRightTabs", "sidebarRight", "uiWorkspace"];

		const en = {
			"tab.title": "Team",
			"tab.noSession": "Open a chat to see the chats it created.",
			"panel.empty": "No chats yet. Create one and it works alongside this chat, in its own window of context.",
			"panel.emptyHint": "Ask this chat to split the work, or create a chat here.",
			"panel.create": "New chat",
			"panel.refresh": "Refresh",
			"panel.loading": "Loading…",
			"form.title": "Title",
			"form.role": "Role",
			"form.rolePlaceholder": "Who this chat is, e.g. reviewer who only reads diffs",
			"form.titlePlaceholder": "Collect the prices",
			"form.task": "Task",
			"form.taskPlaceholder": "What should this chat do? Write it as a complete instruction — it does not see this conversation.",
			"form.folder": "Folder",
			"form.folderPlaceholder": "Same folder as this chat",
			"form.pick": "Choose",
			"form.submit": "Create chat",
			"form.creating": "Creating…",
			"form.cancel": "Cancel",
			"form.required": "Write a task, or a title for a chat you will start later.",
			"form.hint": "The chat gets its own transcript, tools and folder. It appears in the chat list.",
			"row.open": "Open",
			"row.write": "Message",
			"row.stop": "Stop",
			"row.send": "Send",
			"row.sending": "Sending…",
			"row.placeholder": "A follow-up instruction for this chat…",
			"row.question": "Asks you",
			"row.answer": "Answer",
			"row.answerPlaceholder": "Your answer — the chat continues as soon as you send it…",
			"row.archived": "Archived",
			"row.empty": "Nothing said yet.",
			"status.running": "Working",
			"status.idle": "Idle",
			"status.depth": "Level {depth}",
			"notice.created": "Chat created.",
			"notice.sent": "Message sent.",
			"notice.stopped": "Chat stopped.",
			"error.load": "Could not read the team: {message}",
			"error.create": "Could not create the chat: {message}",
			"error.send": "Could not send the message: {message}",
			"error.stop": "Could not stop the chat: {message}",
			"error.open": "The chat was created but could not be opened yet.",
			"ago.now": "just now",
			"ago.minutes": "{count} min ago",
			"ago.hours": "{count} h ago",
			"ago.days": "{count} d ago"
		};
		const zh = {
			"tab.title": "团队",
			"tab.noSession": "打开一个会话以查看它创建的会话。",
			"panel.empty": "还没有会话。创建一个，它会在自己的上下文中与当前会话并行工作。",
			"panel.emptyHint": "让当前会话拆分工作，或在此创建。",
			"panel.create": "新建会话",
			"panel.refresh": "刷新",
			"panel.loading": "加载中…",
			"form.title": "标题",
			"form.role": "角色",
			"form.rolePlaceholder": "这个会话是谁，例如只看 diff 的评审",
			"form.titlePlaceholder": "收集价格",
			"form.task": "任务",
			"form.taskPlaceholder": "这个会话要做什么？请写成完整指令——它看不到当前对话。",
			"form.folder": "目录",
			"form.folderPlaceholder": "与当前会话相同",
			"form.pick": "选择",
			"form.submit": "创建会话",
			"form.creating": "创建中…",
			"form.cancel": "取消",
			"form.required": "请写一个任务，或为新会话写一个标题。",
			"form.hint": "新会话有自己的记录、工具和目录，并会出现在会话列表中。",
			"row.open": "打开",
			"row.write": "发消息",
			"row.stop": "停止",
			"row.send": "发送",
			"row.sending": "发送中…",
			"row.placeholder": "给这个会话的后续指令…",
			"row.question": "在问你",
			"row.answer": "回答",
			"row.answerPlaceholder": "你的回答——发送后该会话立即继续…",
			"row.archived": "已归档",
			"row.empty": "还没有输出。",
			"status.running": "工作中",
			"status.idle": "空闲",
			"status.depth": "第 {depth} 层",
			"notice.created": "会话已创建。",
			"notice.sent": "消息已发送。",
			"notice.stopped": "会话已停止。",
			"error.load": "无法读取团队：{message}",
			"error.create": "无法创建会话：{message}",
			"error.send": "无法发送消息：{message}",
			"error.stop": "无法停止会话：{message}",
			"error.open": "会话已创建，但暂时无法打开。",
			"ago.now": "刚刚",
			"ago.minutes": "{count} 分钟前",
			"ago.hours": "{count} 小时前",
			"ago.days": "{count} 天前"
		};
		const ru = {
			"tab.title": "Команда",
			"tab.noSession": "Откройте чат, чтобы увидеть созданные им чаты.",
			"panel.empty": "Чатов пока нет. Создайте один — он будет работать рядом с этим чатом, в своём контексте.",
			"panel.emptyHint": "Попросите этот чат разделить работу или создайте чат здесь.",
			"panel.create": "Новый чат",
			"panel.refresh": "Обновить",
			"panel.loading": "Загрузка…",
			"form.title": "Название",
			"form.role": "Роль",
			"form.rolePlaceholder": "Кто этот чат, например: ревьюер, который только читает диффы",
			"form.titlePlaceholder": "Собрать цены",
			"form.task": "Задача",
			"form.taskPlaceholder": "Что должен сделать этот чат? Напишите законченную инструкцию — этот разговор ему не виден.",
			"form.folder": "Папка",
			"form.folderPlaceholder": "Та же папка, что у этого чата",
			"form.pick": "Выбрать",
			"form.submit": "Создать чат",
			"form.creating": "Создаю…",
			"form.cancel": "Отмена",
			"form.required": "Напишите задачу или название чата, который запустите позже.",
			"form.hint": "У чата будет своя переписка, свои инструменты и своя папка. Он появится в списке чатов.",
			"row.open": "Открыть",
			"row.write": "Написать",
			"row.stop": "Стоп",
			"row.send": "Отправить",
			"row.sending": "Отправляю…",
			"row.placeholder": "Что ещё поручить этому чату…",
			"row.question": "Спрашивает",
			"row.answer": "Ответить",
			"row.answerPlaceholder": "Ваш ответ — чат продолжит сразу после отправки…",
			"row.archived": "В архиве",
			"row.empty": "Пока ничего не сказал.",
			"status.running": "Работает",
			"status.idle": "Свободен",
			"status.depth": "Уровень {depth}",
			"notice.created": "Чат создан.",
			"notice.sent": "Сообщение отправлено.",
			"notice.stopped": "Чат остановлен.",
			"error.load": "Не удалось прочитать команду: {message}",
			"error.create": "Не удалось создать чат: {message}",
			"error.send": "Не удалось отправить сообщение: {message}",
			"error.stop": "Не удалось остановить чат: {message}",
			"error.open": "Чат создан, но открыть его пока не получилось.",
			"ago.now": "только что",
			"ago.minutes": "{count} мин назад",
			"ago.hours": "{count} ч назад",
			"ago.days": "{count} дн назад"
		};

		/** Small inline-styled element helper. */
		function el(tag, props, ...children) {
			return react.createElement(tag, props, ...children);
		}

		/** Fill `{name}` placeholders. */
		function fill(template, params) {
			let text = template;
			for (const [key, value] of Object.entries(params ?? {})) text = text.split(`{${key}}`).join(String(value));
			return text;
		}

		/** Inject the composer stylesheet once per document. */
		function ensureComposerStyle() {
			if (typeof document === "undefined") return;
			const selector = `style[data-plugin-css=${JSON.stringify(STYLE_TAG)}]`;
			if (document.querySelector(selector) !== null) return;
			const tag = document.createElement("style");
			tag.dataset.plugin = "dsh-master-chat";
			tag.dataset.pluginCss = STYLE_TAG;
			tag.textContent = TRIGGER_CSS;
			document.head.appendChild(tag);
		}

		/**
		 * Call one host route and answer its JSON payload.
		 *
		 * @param method - HTTP method.
		 * @param url - absolute path on this deployment.
		 * @param body - JSON body, when the method takes one.
		 * @returns the parsed payload; throws the host's own sentence on refusal.
		 */
		async function callHost(method, url, body) {
			const response = await fetch(url, {
				method,
				cache: "no-store",
				...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
			});
			const text = await response.text();
			let payload = null;
			if (text !== "") {
				try {
					payload = JSON.parse(text);
				} catch {
					payload = null;
				}
			}
			if (!response.ok) {
				const error = new Error(payload?.error ?? `HTTP ${String(response.status)}`);
				error.field = payload?.field;
				throw error;
			}
			return payload ?? {};
		}

		/**
		 * Follow a chat into the conversation it names.
		 *
		 * The browser learns about a chat the host created through its own session
		 * list, normally before this call and not guaranteed; the navigation is
		 * retried until the list catches up instead of leaving the person with no
		 * explanation.
		 *
		 * @param ctx - client root context (carries `uiWorkspace`).
		 * @param sessionId - the chat to open.
		 * @returns true when the chat was opened.
		 */
		async function openChat(ctx, sessionId) {
			const workspace = ctx.uiWorkspace;
			if (workspace === undefined || workspace === null || typeof workspace.openSession !== "function") return false;
			for (let attempt = 0; attempt < 25; attempt += 1) {
				try {
					workspace.openSession(sessionId);
					return true;
				} catch {
					await new Promise((resolve) => setTimeout(resolve, 200));
				}
			}
			return false;
		}

		/** A notice line that clears itself. */
		function useNotice() {
			const [notice, setNotice] = react.useState(null);
			react.useEffect(() => {
				if (notice === null) return undefined;
				const timer = setTimeout(() => setNotice(null), 6000);
				return () => clearTimeout(timer);
			}, [notice]);
			return [notice, setNotice];
		}

		/** "just now" / "3 min ago", from a timestamp. */
		function formatAgo(at, t) {
			if (typeof at !== "number" || !Number.isFinite(at)) return "";
			const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
			if (seconds < 60) return t("ago.now");
			const minutes = Math.round(seconds / 60);
			if (minutes < 60) return fill(t("ago.minutes"), { count: minutes });
			const hours = Math.round(minutes / 60);
			if (hours < 24) return fill(t("ago.hours"), { count: hours });
			return fill(t("ago.days"), { count: Math.round(hours / 24) });
		}

		/** Shared text input. */
		const inputStyle = {
			boxSizing: "border-box",
			width: "100%",
			padding: "6px 10px",
			borderRadius: "8px",
			border: "1px solid var(--dsw-alias-border-l4)",
			background: "var(--dsw-alias-bg-base, transparent)",
			color: "var(--dsw-alias-label-primary)",
			fontSize: "13px",
			lineHeight: "20px",
			fontFamily: "inherit"
		};

		/** Shared button. */
		function button(text, onClick, options) {
			const opts = options ?? {};
			return el("button", {
				type: "button",
				onClick,
				disabled: opts.disabled === true,
				title: opts.title,
				style: {
					padding: opts.compact === true ? "3px 10px" : "6px 14px",
					borderRadius: "12px",
					border: "1px solid var(--dsw-alias-border-l4)",
					background: opts.primary === true ? "var(--dsw-alias-interactive-bg-primary, var(--dsw-alias-border-l4))" : "transparent",
					color: opts.primary === true ? "var(--dsw-alias-label-inverse, var(--dsw-alias-label-primary))" : "var(--dsw-alias-label-secondary)",
					cursor: opts.disabled === true ? "default" : "pointer",
					opacity: opts.disabled === true ? 0.5 : 1,
					fontSize: "13px",
					lineHeight: "20px",
					fontFamily: "inherit",
					whiteSpace: "nowrap"
				}
			}, text);
		}

		/** A field label above its control. */
		function field(text, control) {
			return el("label", { style: { display: "flex", flexDirection: "column", gap: "4px" } },
				el("span", { style: { fontSize: "12px", color: "var(--dsw-alias-label-tertiary)" } }, text),
				control);
		}

		/** A small hollow/filled dot: filled while the chat is working. */
		function StatusDot({ status }) {
			const running = status === "running";
			return el("span", {
				"aria-hidden": true,
				style: {
					width: "7px",
					height: "7px",
					borderRadius: "50%",
					flex: "none",
					marginTop: "6px",
					background: running ? "var(--dsw-alias-interactive-bg-primary, var(--dsw-alias-label-secondary))" : "transparent",
					border: running ? "none" : "1.5px solid var(--dsw-alias-border-l3)"
				}
			});
		}

		/** One chat in the team list. */
		function ChatRow({ chat, t, onOpen, onSend, onStop, onError, onNotice, disabled }) {
			const [writing, setWriting] = react.useState(false);
			const [draft, setDraft] = react.useState("");
			const [busy, setBusy] = react.useState(null);
			const running = chat.status === "running";
			const send = async () => {
				const text = draft.trim();
				if (text === "") return;
				setBusy("send");
				try {
					await onSend(chat.id, text);
					setDraft("");
					setWriting(false);
					onNotice(t("notice.sent"));
				} catch (error) {
					onError(fill(t("error.send"), { message: error.message }));
				} finally {
					setBusy(null);
				}
			};
			const stop = async () => {
				setBusy("stop");
				try {
					await onStop(chat.id);
					onNotice(t("notice.stopped"));
				} catch (error) {
					onError(fill(t("error.stop"), { message: error.message }));
				} finally {
					setBusy(null);
				}
			};
			const open = async () => {
				setBusy("open");
				try {
					const opened = await onOpen(chat.id);
					if (!opened) onError(t("error.open"));
				} finally {
					setBusy(null);
				}
			};
			const title = chat.title === undefined || chat.title === "" ? chat.id : chat.title;
			const header = el("div", { style: { display: "flex", alignItems: "flex-start", gap: "8px" } },
				el(StatusDot, { status: chat.status }),
				el("div", { style: { minWidth: 0, flex: 1, display: "flex", flexDirection: "column", gap: "2px" } },
					el("button", {
						type: "button",
						onClick: open,
						title: chat.id,
						style: {
							appearance: "none",
							border: "none",
							background: "transparent",
							padding: 0,
							margin: 0,
							textAlign: "left",
							cursor: "pointer",
							font: "inherit",
							fontSize: "13px",
							fontWeight: 500,
							lineHeight: "20px",
							color: "var(--dsw-alias-label-primary)",
							overflow: "hidden",
							textOverflow: "ellipsis",
							whiteSpace: "nowrap"
						}
					}, title),
					el("span", {
						style: { fontSize: "12px", color: "var(--dsw-alias-label-tertiary)", display: "flex", gap: "6px", flexWrap: "wrap" }
					},
						el("span", null, running ? t("status.running") : t("status.idle")),
						chat.archived === true ? el("span", null, `\u00b7 ${t("row.archived")}`) : null,
						chat.updatedAt === undefined ? null : el("span", null, `\u00b7 ${formatAgo(chat.updatedAt, t)}`))));
			const preview = el("p", {
				style: {
					margin: 0,
					fontSize: "12px",
					lineHeight: "18px",
					color: "var(--dsw-alias-label-secondary)",
					whiteSpace: "pre-wrap",
					display: "-webkit-box",
					WebkitLineClamp: 4,
					WebkitBoxOrient: "vertical",
					overflow: "hidden"
				}
			}, chat.preview === undefined || chat.preview === "" ? t("row.empty") : chat.preview);
			// The role the chat was given: a line above the last answer, so a team of
			// several chats is readable at a glance.
			const role = chat.role === undefined || chat.role === "" ? null : el("p", {
				style: { margin: 0, fontSize: "12px", lineHeight: "18px", color: "var(--dsw-alias-label-tertiary)", fontStyle: "italic" }
			}, chat.role);
			const failure = chat.lastError === undefined ? null : el("p", {
				style: { margin: 0, fontSize: "12px", color: "var(--dsw-alias-state-error-primary)" }
			}, chat.lastError);
			// A chat that stopped to ask something is blocked until it is answered:
			// the question goes above the buttons so the person can answer here.
			const waiting = chat.question === undefined ? null : el("div", {
				style: {
					margin: 0,
					padding: "6px 8px",
					borderRadius: "6px",
					background: "var(--dsw-alias-interactive-bg-hover)",
					borderLeft: "2px solid var(--dsw-alias-interactive-primary)",
					display: "flex",
					flexDirection: "column",
					gap: "2px"
				}
			},
				el("span", { style: { fontSize: "11px", fontWeight: 600, color: "var(--dsw-alias-label-secondary)" } }, t("row.question")),
				el("span", { style: { fontSize: "12px", lineHeight: "18px", color: "var(--dsw-alias-label-primary)", whiteSpace: "pre-wrap" } }, chat.question));
			const actions = writing
				? el("div", { style: { display: "flex", flexDirection: "column", gap: "6px" } },
					el("textarea", {
						value: draft,
						rows: 3,
						placeholder: chat.question === undefined ? t("row.placeholder") : t("row.answerPlaceholder"),
						style: { ...inputStyle, resize: "vertical", minHeight: "56px" },
						onChange: (event) => setDraft(event.target.value)
					}),
					el("div", { style: { display: "flex", gap: "6px" } },
						button(busy === "send" ? t("row.sending") : t("row.send"), send, { compact: true, primary: true, disabled: busy !== null || draft.trim() === "" }),
						button(t("form.cancel"), () => { setWriting(false); setDraft(""); }, { compact: true, disabled: busy !== null })))
				: el("div", { style: { display: "flex", gap: "6px", flexWrap: "wrap" } },
					button(t("row.open"), open, { compact: true, disabled: disabled || busy !== null }),
					button(chat.question === undefined ? t("row.write") : t("row.answer"), () => setWriting(true), { compact: true, disabled: disabled || busy !== null, primary: chat.question !== undefined }),
					running ? button(t("row.stop"), stop, { compact: true, disabled: disabled || busy !== null }) : null);
			return el("div", {
				style: {
					display: "flex",
					flexDirection: "column",
					gap: "6px",
					padding: "10px 0",
					borderTop: "1px solid var(--dsw-alias-border-l4)"
				}
			}, header, role, preview, waiting, failure, actions);
		}

		/** The create form: one task, one title, one folder. */
		function CreateForm({ t, parent, onCreated, onCancel, pickDirectory, onError, onNotice }) {
			const [draft, setDraft] = react.useState({ title: "", role: "", task: "", workspace: "" });
			const [busy, setBusy] = react.useState(false);
			const [invalid, setInvalid] = react.useState(false);
			const set = (patch) => setDraft((previous) => ({ ...previous, ...patch }));
			const pick = async () => {
				if (pickDirectory === undefined) return;
				try {
					const chosen = await pickDirectory();
					if (typeof chosen === "string" && chosen !== "") set({ workspace: chosen });
				} catch {
					// A cancelled picker is not an error.
				}
			};
			const submit = async () => {
				if (draft.task.trim() === "" && draft.title.trim() === "" && draft.role.trim() === "") {
					setInvalid(true);
					return;
				}
				setInvalid(false);
				setBusy(true);
				try {
					const created = await onCreated({
						title: draft.title.trim() === "" ? undefined : draft.title.trim(),
						role: draft.role.trim() === "" ? undefined : draft.role.trim(),
						task: draft.task.trim() === "" ? undefined : draft.task.trim(),
						workspace: draft.workspace.trim() === "" ? undefined : draft.workspace.trim()
					});
					setDraft({ title: "", role: "", task: "", workspace: "" });
					onNotice(t("notice.created"));
					onCancel();
					return created;
				} catch (error) {
					onError(fill(t("error.create"), { message: error.message }));
				} finally {
					setBusy(false);
				}
			};
			return el("div", {
				style: {
					display: "flex",
					flexDirection: "column",
					gap: "10px",
					padding: "12px 0",
					borderTop: "1px solid var(--dsw-alias-border-l4)"
				}
			},
				field(t("form.title"), el("input", {
					value: draft.title,
					placeholder: t("form.titlePlaceholder"),
					style: inputStyle,
					onChange: (event) => set({ title: event.target.value })
				})),
				field(t("form.role"), el("input", {
					value: draft.role,
					placeholder: t("form.rolePlaceholder"),
					style: inputStyle,
					onChange: (event) => set({ role: event.target.value })
				})),
				field(t("form.task"), el("textarea", {
					value: draft.task,
					rows: 4,
					placeholder: t("form.taskPlaceholder"),
					style: { ...inputStyle, resize: "vertical", minHeight: "72px" },
					onChange: (event) => set({ task: event.target.value })
				})),
				field(t("form.folder"), el("div", { style: { display: "flex", gap: "6px" } },
					el("input", {
						value: draft.workspace,
						placeholder: parent?.cwd === undefined ? t("form.folderPlaceholder") : parent.cwd,
						style: inputStyle,
						onChange: (event) => set({ workspace: event.target.value })
					}),
					button(t("form.pick"), pick, { compact: true, disabled: busy || pickDirectory === undefined }))),
				el("p", { style: { margin: 0, fontSize: "12px", color: "var(--dsw-alias-label-tertiary)" } }, t("form.hint")),
				invalid ? el("p", { role: "alert", style: { margin: 0, fontSize: "12px", color: "var(--dsw-alias-state-error-primary)" } }, t("form.required")) : null,
				el("div", { style: { display: "flex", gap: "6px" } },
					button(busy ? t("form.creating") : t("form.submit"), submit, { primary: true, disabled: busy }),
					button(t("form.cancel"), onCancel, { disabled: busy })));
		}

		/** The right-panel tab body: the team of the chat in front. */
		function TeamBody({ sessionId, t, openChat: openChatProp, pickDirectory }) {
			const [state, setState] = react.useState({ loading: true, error: null, parent: {}, children: [] });
			const [creating, setCreating] = react.useState(false);
			const [busy, setBusy] = react.useState(false);
			const [notice, setNotice] = useNotice();
			const load = react.useCallback(async () => {
				if (typeof sessionId !== "string" || sessionId === "") return;
				try {
					const payload = await callHost("GET", `${TEAM_URL}?sessionId=${encodeURIComponent(sessionId)}`);
					setState({
						loading: false,
						error: null,
						parent: payload?.parent ?? {},
						children: Array.isArray(payload?.children) ? payload.children : []
					});
				} catch (error) {
					setState((previous) => ({ ...previous, loading: false, error: fill(t("error.load"), { message: error.message }) }));
				}
			}, [sessionId, t]);
			react.useEffect(() => {
				void load();
			}, [load]);
			// The chats move on their own, so the panel re-reads while it is visible;
			// a hidden tab costs nothing.
			react.useEffect(() => {
				const timer = setInterval(() => {
					if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
					void load();
				}, REFRESH_MS);
				return () => clearInterval(timer);
			}, [load]);
			const create = react.useCallback(async (request) => {
				const payload = await callHost("POST", TEAM_URL, { sessionId, ...request });
				await load();
				return payload;
			}, [sessionId, load]);
			const send = react.useCallback(async (id, message) => {
				await callHost("POST", `${TEAM_URL}/${encodeURIComponent(id)}/message`, { sessionId, message });
				await load();
			}, [sessionId, load]);
			const stop = react.useCallback(async (id) => {
				await callHost("POST", `${TEAM_URL}/${encodeURIComponent(id)}/stop`, { sessionId });
				await load();
			}, [sessionId, load]);
			const open = react.useCallback(async (id) => openChatProp(id), [openChatProp]);
			const refresh = async () => {
				setBusy(true);
				try {
					await load();
				} finally {
					setBusy(false);
				}
			};
			if (typeof sessionId !== "string" || sessionId === "") {
				return el("div", { style: { padding: "16px", fontSize: "13px", color: "var(--dsw-alias-label-tertiary)" } }, t("tab.noSession"));
			}
			const rows = state.children.map((chat) => el(ChatRow, {
				key: chat.id,
				chat,
				t,
				onOpen: open,
				onSend: send,
				onStop: stop,
				onError: (message) => setState((previous) => ({ ...previous, error: message })),
				onNotice: setNotice,
				disabled: busy
			}));
			return el("div", {
				style: {
					boxSizing: "border-box",
					height: "100%",
					overflowY: "auto",
					padding: "0 14px 16px",
					display: "flex",
					flexDirection: "column",
					fontSize: "13px",
					color: "var(--dsw-alias-label-primary)"
				}
			},
				el("div", {
					style: { display: "flex", alignItems: "center", gap: "8px", padding: "10px 0 0", position: "sticky", top: 0, background: "var(--dsw-alias-bg-layer-1, transparent)" }
				},
					el("span", { style: { fontSize: "13px", fontWeight: 500, flex: 1 } }, t("tab.title")),
					button(t("panel.refresh"), refresh, { compact: true, disabled: busy }),
					button(creating ? t("form.cancel") : t("panel.create"), () => setCreating((value) => !value), { compact: true, primary: !creating })),
				creating
					? el(CreateForm, {
						t,
						parent: state.parent,
						onCreated: create,
						onCancel: () => setCreating(false),
						pickDirectory,
						onError: (message) => setState((previous) => ({ ...previous, error: message })),
						onNotice: setNotice
					})
					: null,
				state.error === null ? null : el("p", {
					role: "alert",
					style: { margin: "10px 0 0", fontSize: "12px", color: "var(--dsw-alias-state-error-primary)" }
				}, state.error),
				state.loading
					? el("p", { style: { margin: "12px 0 0", fontSize: "12px", color: "var(--dsw-alias-label-tertiary)" } }, t("panel.loading"))
					: rows.length === 0
						? el("div", { style: { display: "flex", flexDirection: "column", gap: "6px", margin: "14px 0 0" } },
							el("p", { style: { margin: 0, fontSize: "13px", lineHeight: "19px", color: "var(--dsw-alias-label-secondary)" } }, t("panel.empty")),
							el("p", { style: { margin: 0, fontSize: "12px", lineHeight: "18px", color: "var(--dsw-alias-label-tertiary)" } }, t("panel.emptyHint")))
						: el("div", { style: { display: "flex", flexDirection: "column", margin: "10px 0 0" } }, rows),
				notice === null ? null : el("p", {
					style: { margin: "10px 0 0", fontSize: "12px", color: "var(--dsw-alias-label-tertiary)" }
				}, notice));
		}

		/** The tab chip title. */
		function TeamTitle({ t }) {
			return el("span", null, t("tab.title"));
		}

		/** The composer trigger: opens the team tab. */
		function TeamTrigger({ t, openTeam }) {
			const icon = el("svg", {
				width: 16,
				height: 16,
				viewBox: "0 0 16 16",
				fill: "none",
				style: { display: "block" }
			},
				el("circle", { cx: 5.5, cy: 5, r: 2.25, stroke: "currentColor", strokeWidth: 1.4 }),
				el("path", { d: "M1.8 13.2c0-2 1.7-3.4 3.7-3.4s3.7 1.4 3.7 3.4", stroke: "currentColor", strokeWidth: 1.4, strokeLinecap: "round" }),
				el("circle", { cx: 11.5, cy: 4.6, r: 1.8, stroke: "currentColor", strokeWidth: 1.4 }),
				el("path", { d: "M9.6 9.2c.5-.3 1.2-.4 1.9-.4 1.8 0 3.2 1.2 3.2 3", stroke: "currentColor", strokeWidth: 1.4, strokeLinecap: "round" }));
			return el("button", {
				type: "button",
				className: TRIGGER_CLASS.trigger,
				title: t("tab.title"),
				"aria-label": t("tab.title"),
				onClick: openTeam
			},
				el("span", { className: TRIGGER_CLASS.icon, "aria-hidden": true }, icon),
				el("span", null, t("tab.title")));
		}

		/**
		 * Client plugin body: the dictionaries, the right-panel tab and the
		 * composer trigger that opens it.
		 * @param ctx - client root context carrying slots, locale and the sidebar.
		 */
		function apply(ctx) {
			const t = ctx.locale.bind(NS);
			ctx.effect(() => {
				ensureComposerStyle();
				return () => {
					document.querySelector(`style[data-plugin-css=${JSON.stringify(STYLE_TAG)}]`)?.remove();
				};
			}, "master-chat: composer styles");
			// Russian arrives as a language pack: the shell ships only zh and en, so
			// adding it here also makes it selectable in Settings → Language. Another
			// plugin may have registered it first, and one plugin failing to apply
			// must not take the whole browser half down.
			ctx.effect(() => {
				try {
					return ctx.locale.addLanguage({ id: "ru", label: "Русский", fallback: "en" });
				} catch {
					return () => {};
				}
			}, "master-chat: russian language pack");
			ctx.effect(() => ctx.locale.register(NS, { zh, en, ru }), "master-chat: dictionaries");
			ctx.effect(() => ctx.sidebarRightTabs.register({
				id: TAB_ID,
				kind: TAB_KIND,
				priority: "extension",
				title: () => t("tab.title"),
				// No guide entry on purpose: with two entries the sidebar would seed
				// its compass page instead of opening on the files tab.
				guide: []
			}), "master-chat: tab type");
			ctx.effect(() => ctx.slots.inject("sidebar.right.pane.tab", () => ctx.slots.register({
				name: "sidebar.right.pane.tab",
				key: TAB_ID,
				locale: NS,
				inject: () => ({
					openChat: (sessionId) => openChat(ctx, sessionId),
					pickDirectory: () => ctx.uiWorkspace?.pickDirectory?.()
				})
			}, TeamBody)), "master-chat: tab body");
			ctx.effect(() => ctx.slots.inject("sidebar.right.pane.tab.title", () => ctx.slots.register({
				name: "sidebar.right.pane.tab.title",
				key: TAB_ID,
				locale: NS
			}, TeamTitle)), "master-chat: tab title");
			ctx.effect(() => ctx.slots.inject("conversation.input.left", () => ctx.slots.register({
				name: "conversation.input.left",
				id: "master-chat",
				order: 20,
				locale: NS,
				inject: () => ({
					openTeam: () => {
						try {
							ctx.sidebarRight?.openTab(TAB_KIND);
						} catch {
							// A deployment without the right panel: the tools still work.
						}
					}
				})
			}, TeamTrigger)), "master-chat: composer trigger");
		}
		//#endregion
		exports.apply = apply;
		exports.inject = inject;
		// Exposed so the offline smoke test can render the row without a browser;
		// the shell only reads apply and inject.
		exports.__test = { ChatRow, CreateForm, TeamBody };
		return module.exports;
	}
});
