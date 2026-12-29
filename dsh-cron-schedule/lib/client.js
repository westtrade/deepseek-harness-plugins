window.__ModuleLoader__.load({
	id: "dsh-cron-schedule",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		// Portals: the missed-runs report is rendered INSIDE DSH's own
		// session-recovery card (see CronRecoveryOverlay), so one panel carries
		// both the continued chats and the schedules that still need a run.
		const reactDom = require("react-dom");
		// The harness's own widgets, so this card matches the shipped ones
		// (the Subagent settings card uses exactly these).
		const primitives = require("@deepseek-ai/dsh-client-ui-primitives");
		//#region lib/types/client/index.js
		/** This package's copy namespace. */
		const NS = "cronSchedule";
		/** Sidebar row id and main-panel key: the same string links the two. */
		const PANEL_ID = "cron-schedule";
		/** Browser services: slot registry, the OS directory picker, copy. */
		const inject = ["slots", "locale", "uiWorkspace"];
		/** Host routes (registered by the Host half). */
		const JOBS_URL = "/api/cron-schedule/jobs";
		/** Host route answering the plugin settings and the routable model catalog. */
		const SETTINGS_URL = "/api/cron-schedule/settings";
		/** Host route listing the chats a schedule can post into. */
		const CHATS_URL = "/api/cron-schedule/chats";
		/** Host route answering what the task gate would see, and creating the file. */
		const BOARD_URL = "/api/cron-schedule/board";
		/** Settings namespace the Host registers; also this card's slot key. */
		const SETTINGS_NAMESPACE = "cron-schedule";
		/** Poll interval while the panel is open. */
		const REFRESH_MS = 20000;
		/** Poll interval of the recovery overlay: the Host's timer can add missed runs. */
		const OVERLAY_REFRESH_MS = 20000;
		/**
		 * The module name DSH's session-auto-resume plugin registers its recovery
		 * card under (its slot anchor carries it in `data-plugin`). The overlay
		 * finds that card by name and portals this plugin's section into it.
		 */
		const RECOVERY_MODULE = "session-auto-resume";
		/** Slot entry id of the missed-runs report in `shell.overlay`. */
		const OVERLAY_ID = "cron-schedule.recovery";
		const en = {
			"panel.title": "AI schedules",
			"panel.subtitle": "At each due time a new chat starts in the chosen folder and receives the task",
			"panel.loading": "Loading…",
			"panel.error": "Schedule service unavailable: {message}",
			"panel.empty": "No schedules yet. Add one below.",
			"panel.refresh": "Refresh",
			"settings.allowedModels": "Models the AI may schedule on",
			"settings.allowedModelsHint": "Empty means no restriction: the AI may pick any routed model. Add entries to limit both the panel's picker and the AI's cron_create to this list. Only a person can change it.",
			"settings.allowedModelsEmpty": "No restriction — every routed model is allowed.",
			"settings.addModel": "Add model",
			"settings.addModelPlaceholder": "— pick a model to allow —",
			"settings.remove": "Remove",
			"settings.save": "Save",
			"settings.saving": "Saving…",
			"settings.discard": "Discard",
			"settings.unsaved": "Unsaved",
			"settings.saveFailed": "Could not save the list.",
			"settings.dropped": "Removed, this deployment no longer serves it: {list}",
			"settings.expand": "Expand",
			"settings.collapse": "Collapse",
			"settings.allowedModelsLegend": "Allowed models",
			"form.name": "Name",
			"form.namePlaceholder": "Morning report",
			"form.preset": "When",
			"form.expression": "Cron expression",
			"form.timeZone": "Time zone",
			"form.workspace": "Working folder",
			"form.workspacePlaceholder": "/home/you/project or pick below",
			"form.browse": "Choose folder…",
			"form.pickExisting": "Existing workspace",
			"form.pickExistingPlaceholder": "— pick a saved workspace —",
			"form.initialPrompt": "Setup brief (sent once)",
			"form.initialPromptPlaceholder": "Who this bot is, where the board is, the standing rules…",
			"form.initialPromptHint": "Delivered once, into the chat this schedule creates, before the first task. With \"always start a new chat\" it is sent on every run instead — every chat is new then.",
			"form.prompt": "Task on every run",
			"form.promptPlaceholder": "What should the bot do this time?",
			"form.promptHint": "What the bot reads on each run. Keep it short: standing instructions belong in the setup brief.",
			"form.add": "Add schedule",
			"form.adding": "Adding…",
			"form.save": "Save changes",
			"form.saving": "Saving…",
			"form.cancel": "Cancel",
			"form.preview": "Next runs: {list}",
			"form.invalid": "Check the form: {message}",
			"form.chat": "Chat",
			"form.chatNew": "First run creates a chat, later runs continue it",
			"form.chatPick": "Reuse an existing chat",
			"form.chatPickPlaceholder": "— pick a chat —",
			"form.chatLoading": "Loading chats…",
			"form.chatBound": "Bound chat: {id}",
			"form.chatIgnored": "Ignored while \"always new chat\" is on",
			"form.alwaysNewChat": "Always start a new chat",
			"form.alwaysNewChatHint": "On: every run starts a fresh chat. Off: the first run creates one and every later run continues it, so a recurring task builds one conversation.",
			"column.chat": "Chat",
			"column.chatNew": "new each run",
			"column.chatUnbound": "not yet created",
			"column.chatArchived": "archived — the next run starts a new chat",
			"form.model": "Model",
			"form.modelDefault": "Default",
			"column.modelInherited": "last used",
			"form.modelRestricted": "Only models allowed in Settings can be picked",
			"form.gate": "Run only when the board has tasks",
			"form.gateHint": "Before each run, check one Markdown column for open checkboxes. If it is empty, the run is recorded as skipped and the AI is not started at all.",
			"form.gateFile": "Board file",
			"form.gateFilePlaceholder": "TODO.md",
			"form.gateFileHint": "Relative to the working folder (or an absolute path).",
			"form.gateHeading": "Column heading",
			"form.gateHeadingPlaceholder": "Incoming",
			"form.gateHeadingHint": "A second-level heading in that file, e.g. ## Incoming.",
			"form.gateCheck": "Check board",
			"form.gateCreate": "Create file",
			"form.gateFound": "Column \"{heading}\" found in {file}",
			"form.gateOpen": "Open tasks right now: {open} ({closed} closed) — the next run will start.",
			"form.gateNone": "No open tasks right now ({closed} closed) — the next run will be skipped, the AI will not start.",
			"form.gateMissing": "File not found: {path}",
			"form.gateMissingHint": "Create it with the button below, or fix the path.",
			"form.gateNoSection": "No \"{heading}\" section in {file}",
			"form.gateNoSectionHint": "Sections it does have: {list}",
			"form.gateError": "Cannot read {path}: {message}",
			"form.gateChecked": "Checked {time}",
			"column.gate": "Board gate",
			"column.gateOn": "board",
			"column.gateOff": "always",
			"job.skipped": "Skipped {time}: {note}",
			"form.autoCatchUp": "Catch up missed runs after a restart",
			"form.autoCatchUpHint": "On: runs missed while DSH was off start by themselves at the next launch. Off: they wait for you to press Run. Only a person can change this.",
			"column.model": "Model",
			"column.auto": "Catch-up",
			"column.autoOn": "auto",
			"column.autoAsk": "ask",
			"column.name": "Name",
			"column.when": "When",
			"column.next": "Next run",
			"column.workspace": "Folder",
			"column.actions": "Actions",
			"job.never": "never",
			"job.run": "Run now",
			"job.running": "Starting…",
			"job.edit": "Edit",
			"job.editing": "Editing…",
			"job.updated": "Saved \"{name}\"",
			"job.delete": "Delete",
			"job.enable": "Enable",
			"job.disable": "Disable",
			"job.off": "off",
			"job.last": "Last: {status} {time}",
			"job.lastFailed": "Last run failed: {message}",
			"job.open": "Open chat",
			"job.openFailed": "The chat is not in the list yet — open it from the sidebar.",
			"missed.title": "{count} run(s) were missed while DSH was off",
			"missed.hint": "The time passed, but no chat was started. Run them or dismiss.",
			"missed.run": "Run",
			"missed.dismiss": "Dismiss",
			"overlay.heading": "Missed runs",
			"overlay.hint": "These runs were missed while DSH was off. Run them here — the task starts now.",
			"overlay.resumed": "Continued",
			"overlay.resuming": "Continuing",
			"overlay.skipped": "Skipped",
			"overlay.failed": "Failed",
			"overlay.queued": "Waiting",
			"overlay.run": "Run",
			"overlay.running": "Starting…",
			"overlay.runAll": "Run all",
			"overlay.hide": "Hide",
			"overlay.openChat": "Open the chat: {name}",
			"overlay.missedAt": "Missed at {times}",
			"preset.custom": "Custom expression",
			"preset.hourly": "Every hour",
			"preset.every30": "Every 30 minutes",
			"preset.daily9": "Every day at 09:00",
			"preset.weekdays9": "Weekdays at 09:00",
			"preset.monday9": "Mondays at 09:00",
			"preset.monthly1": "1st of the month at 09:00"
		};
		/**
		* Russian dictionary.
		*
		* Russian is a language PACK here, not a built-in: the shell ships only `zh`
		* and `en`. `apply` registers it with `ctx.locale.addLanguage`, and its
		* declared fallback to `en` keeps every other plugin working — a namespace
		* without `ru` entries falls through to English instead of raw keys.
		*/
		const ru = {
			"panel.title": "Расписания ИИ",
			"panel.subtitle": "В назначенное время в выбранной папке стартует новый чат и получает задачу",
			"panel.loading": "Загрузка…",
			"panel.error": "Сервис расписаний недоступен: {message}",
			"panel.empty": "Расписаний пока нет. Добавьте ниже.",
			"panel.refresh": "Обновить",
			"settings.allowedModels": "Модели, на которых ИИ может запускать задачи",
			"settings.allowedModelsHint": "Пусто — без ограничений: ИИ может выбрать любую маршрутизируемую модель. Добавьте записи, чтобы ограничить этим списком и выпадайку панели, и cron_create у ИИ. Менять его может только человек.",
			"settings.allowedModelsEmpty": "Без ограничений — разрешены все маршрутизируемые модели.",
			"settings.addModel": "Добавить модель",
			"settings.addModelPlaceholder": "— выберите модель, которую разрешить —",
			"settings.remove": "Убрать",
			"settings.save": "Сохранить",
			"settings.saving": "Сохранение…",
			"settings.discard": "Отменить",
			"settings.unsaved": "Не сохранено",
			"settings.saveFailed": "Не удалось сохранить список.",
			"settings.dropped": "Удалено, развёртывание больше не предоставляет: {list}",
			"settings.expand": "Развернуть",
			"settings.collapse": "Свернуть",
			"settings.allowedModelsLegend": "Разрешённые модели",
			"form.name": "Название",
			"form.namePlaceholder": "Утренний отчёт",
			"form.preset": "Когда",
			"form.expression": "Cron-выражение",
			"form.timeZone": "Часовой пояс",
			"form.workspace": "Рабочая папка",
			"form.workspacePlaceholder": "/home/you/project или выберите ниже",
			"form.browse": "Выбрать папку…",
			"form.pickExisting": "Существующий workspace",
			"form.pickExistingPlaceholder": "— выберите сохранённый workspace —",
			"form.initialPrompt": "Бриф: инструктаж (отправится один раз)",
			"form.initialPromptPlaceholder": "Кто этот бот, где доска, постоянные правила…",
			"form.initialPromptHint": "Отправляется один раз, в чат, который создаёт расписание, — перед первой задачей. При включённом «Всегда новый чат» уходит каждый запуск: там каждый чат новый.",
			"form.prompt": "Задача на каждый запуск",
			"form.promptPlaceholder": "Что бот должен сделать на этот раз?",
			"form.promptHint": "Что бот читает при каждом запуске. Пишите коротко: постоянные указания — в брифе.",
			"form.add": "Добавить расписание",
			"form.adding": "Добавление…",
			"form.save": "Сохранить изменения",
			"form.saving": "Сохранение…",
			"form.cancel": "Отмена",
			"form.preview": "Следующие запуски: {list}",
			"form.invalid": "Проверьте форму: {message}",
			"form.chat": "Чат",
			"form.chatNew": "Первый запуск создаст чат, следующие продолжат его",
			"form.chatPick": "Использовать существующий чат",
			"form.chatPickPlaceholder": "— выберите чат —",
			"form.chatLoading": "Загрузка чатов…",
			"form.chatBound": "Привязанный чат: {id}",
			"form.chatIgnored": "Не используется, пока включён «Всегда новый чат»",
			"form.alwaysNewChat": "Всегда новый чат",
			"form.alwaysNewChatHint": "Вкл.: каждый запуск стартует новый чат. Выкл.: первый запуск создаёт чат, а каждый следующий продолжает его, поэтому повторяющаяся задача накапливает одну переписку.",
			"column.chat": "Чат",
			"column.chatNew": "новый каждый раз",
			"column.chatUnbound": "ещё не создан",
			"column.chatArchived": "в архиве — следующий запуск создаст новый чат",
			"form.model": "Модель",
			"form.modelDefault": "По умолчанию",
			"column.modelInherited": "последняя использованная",
			"form.modelRestricted": "Можно выбрать только модели, разрешённые в настройках",
			"form.gate": "Запускать, только если на доске есть задачи",
			"form.gateHint": "Перед каждым запуском проверить один столбец Markdown на наличие открытых галочек. Если он пуст, запуск помечается пропущенным, а ИИ вообще не стартует.",
			"form.gateFile": "Файл доски",
			"form.gateFilePlaceholder": "TODO.md",
			"form.gateFileHint": "Путь относительно рабочей папки (или абсолютный).",
			"form.gateHeading": "Заголовок столбца",
			"form.gateHeadingPlaceholder": "Incoming",
			"form.gateHeadingHint": "Заголовок второго уровня в этом файле, например ## Incoming.",
			"form.gateCheck": "Проверить доску",
			"form.gateCreate": "Создать файл",
			"form.gateFound": "Столбец «{heading}» найден в {file}",
			"form.gateOpen": "Открытых задач сейчас: {open} (закрытых {closed}) — следующий запуск состоится.",
			"form.gateNone": "Открытых задач сейчас нет (закрытых {closed}) — следующий запуск будет пропущен, ИИ не стартует.",
			"form.gateMissing": "Файл не найден: {path}",
			"form.gateMissingHint": "Создайте его кнопкой ниже или исправьте путь.",
			"form.gateNoSection": "В файле {file} нет раздела «{heading}»",
			"form.gateNoSectionHint": "В нём есть разделы: {list}",
			"form.gateError": "Не удалось прочитать {path}: {message}",
			"form.gateChecked": "Проверено {time}",
			"column.gate": "Проверка доски",
			"column.gateOn": "доска",
			"column.gateOff": "всегда",
			"job.skipped": "Пропущен {time}: {note}",
			"form.autoCatchUp": "Догонять пропущенные запуски после перезапуска",
			"form.autoCatchUpHint": "Вкл.: пропущенные, пока DSH был выключен, запуски стартуют сами при следующем запуске. Выкл.: ждут нажатия «Запустить». Менять это может только человек.",
			"column.model": "Модель",
			"column.auto": "Догон",
			"column.autoOn": "авто",
			"column.autoAsk": "спросит",
			"column.name": "Название",
			"column.when": "Когда",
			"column.next": "Следующий запуск",
			"column.workspace": "Папка",
			"column.actions": "Действия",
			"job.never": "никогда",
			"job.run": "Запустить",
			"job.running": "Запуск…",
			"job.edit": "Изменить",
			"job.editing": "Редактирование…",
			"job.updated": "Сохранено «{name}»",
			"job.delete": "Удалить",
			"job.enable": "Включить",
			"job.disable": "Выключить",
			"job.off": "выкл",
			"job.last": "Последний: {status} {time}",
			"job.lastFailed": "Последний запуск не удался: {message}",
			"job.open": "Открыть чат",
			"job.openFailed": "Чата ещё нет в списке — откройте его в сайдбаре.",
			"missed.title": "Пропущено запусков, пока DSH был выключен: {count}",
			"missed.hint": "Время прошло, но чат не был запущен. Запустите их или скройте.",
			"missed.run": "Запустить",
			"missed.dismiss": "Скрыть",
			"overlay.heading": "Пропущенные запуски",
			"overlay.hint": "Эти запуски пропущены, пока DSH был выключен. Запустите их здесь — задача выполнится сейчас.",
			"overlay.resumed": "Продолжен",
			"overlay.resuming": "Продолжается",
			"overlay.skipped": "Пропущен",
			"overlay.failed": "Ошибка",
			"overlay.queued": "Ожидание",
			"overlay.run": "Запустить",
			"overlay.running": "Запуск…",
			"overlay.runAll": "Запустить все",
			"overlay.hide": "Скрыть",
			"overlay.openChat": "Открыть чат: {name}",
			"overlay.missedAt": "Пропущен: {times}",
			"preset.custom": "Своё выражение",
			"preset.hourly": "Каждый час",
			"preset.every30": "Каждые 30 минут",
			"preset.daily9": "Каждый день в 09:00",
			"preset.weekdays9": "По будням в 09:00",
			"preset.monday9": "По понедельникам в 09:00",
			"preset.monthly1": "1-го числа в 09:00"
		};
		const zh = {
			"panel.title": "AI 定时任务",
			"panel.subtitle": "到点后在指定目录新建会话并把任务发给 AI",
			"panel.loading": "加载中…",
			"panel.error": "定时服务不可用：{message}",
			"panel.empty": "还没有任务，请在下方添加。",
			"panel.refresh": "刷新",
			"settings.allowedModels": "允许 AI 使用的模型",
			"settings.allowedModelsHint": "留空表示不限制：AI 可以选择任何可路由的模型。添加条目后，面板的下拉框和 AI 的 cron_create 都只能使用该列表。只有人可以修改。",
			"settings.allowedModelsEmpty": "未限制 — 允许所有可路由模型。",
			"settings.addModel": "添加模型",
			"settings.addModelPlaceholder": "— 选择要允许的模型 —",
			"settings.remove": "移除",
			"settings.save": "保存",
			"settings.saving": "保存中…",
			"settings.discard": "放弃",
			"settings.unsaved": "未保存",
			"settings.saveFailed": "无法保存列表。",
			"settings.dropped": "已移除（本部署不再提供）：{list}",
			"settings.expand": "展开",
			"settings.collapse": "收起",
			"settings.allowedModelsLegend": "允许的模型",
			"form.name": "名称",
			"form.namePlaceholder": "早间报告",
			"form.preset": "时间",
			"form.expression": "Cron 表达式",
			"form.timeZone": "时区",
			"form.workspace": "工作目录",
			"form.workspacePlaceholder": "/home/you/project 或从下方选择",
			"form.browse": "选择目录…",
			"form.pickExisting": "已有工作区",
			"form.pickExistingPlaceholder": "— 选择已保存的工作区 —",
			"form.initialPrompt": "初始化提示（仅发送一次）",
			"form.initialPromptPlaceholder": "这个机器人是谁、看板在哪、长期规则……",
			"form.initialPromptHint": "在创建会话时发送一次（位于第一个任务之前）。勾选“每次新建会话”后则每次运行都发送，因为每次都是新会话。",
			"form.prompt": "每次运行的任务",
			"form.promptPlaceholder": "这次要机器人做什么？",
			"form.promptHint": "机器人每次运行都会读到。请写短一些：长期要求放到初始化提示里。",
			"form.add": "添加任务",
			"form.adding": "添加中…",
			"form.save": "保存修改",
			"form.saving": "保存中…",
			"form.cancel": "取消",
			"form.preview": "接下来：{list}",
			"form.invalid": "请检查表单：{message}",
			"form.chat": "会话",
			"form.chatNew": "首次运行创建会话，之后继续使用",
			"form.chatPick": "复用已有会话",
			"form.chatPickPlaceholder": "— 选择会话 —",
			"form.chatLoading": "正在加载会话…",
			"form.chatBound": "已绑定会话：{id}",
			"form.chatIgnored": "开启「每次新建会话」时忽略此项",
			"form.alwaysNewChat": "每次运行都新建会话",
			"form.alwaysNewChatHint": "开启：每次运行都创建新会话。关闭：首次运行创建会话，之后一直沿用，使重复任务形成一段连续对话。",
			"column.chat": "会话",
			"column.chatNew": "每次新建",
			"column.chatUnbound": "尚未创建",
			"column.chatArchived": "已归档——下次运行会新建会话",
			"form.model": "模型",
			"form.modelDefault": "默认",
			"column.modelInherited": "上次使用",
			"form.modelRestricted": "只能选择在设置中允许的模型",
			"form.gate": "仅当看板有待办任务时运行",
			"form.gateHint": "每次运行前检查 Markdown 中某一列的未完成勾选项。若该列为空，本次运行记为跳过，不会启动 AI。",
			"form.gateFile": "看板文件",
			"form.gateFilePlaceholder": "TODO.md",
			"form.gateFileHint": "相对于工作目录（也可写绝对路径）。",
			"form.gateHeading": "列标题",
			"form.gateHeadingPlaceholder": "Incoming",
			"form.gateHeadingHint": "该文件中的二级标题，例如 ## Incoming。",
			"form.gateCheck": "检查看板",
			"form.gateCreate": "创建文件",
			"form.gateFound": "已找到「{heading}」列：{file}",
			"form.gateOpen": "当前未完成任务：{open}（已完成 {closed}）——下次运行将开始。",
			"form.gateNone": "当前没有未完成任务（已完成 {closed}）——下次运行将被跳过，不会启动 AI。",
			"form.gateMissing": "找不到文件：{path}",
			"form.gateMissingHint": "请用下方按钮创建，或修正路径。",
			"form.gateNoSection": "{file} 中没有「{heading}」小节",
			"form.gateNoSectionHint": "其中已有的小节：{list}",
			"form.gateError": "无法读取 {path}：{message}",
			"form.gateChecked": "检查于 {time}",
			"column.gate": "看板检查",
			"column.gateOn": "看板",
			"column.gateOff": "总是",
			"job.skipped": "已跳过 {time}：{note}",
			"form.autoCatchUp": "重启后自动补跑错过的任务",
			"form.autoCatchUpHint": "开启：DSH 关闭期间错过的运行会在下次启动时自行开始。关闭：等待你点击「补跑」。只有人可以修改此项。",
			"column.model": "模型",
			"column.auto": "补跑",
			"column.autoOn": "自动",
			"column.autoAsk": "询问",
			"column.name": "名称",
			"column.when": "时间",
			"column.next": "下次运行",
			"column.workspace": "目录",
			"column.actions": "操作",
			"job.never": "永不",
			"job.run": "立即运行",
			"job.running": "启动中…",
			"job.edit": "编辑",
			"job.editing": "编辑中…",
			"job.updated": "已保存“{name}”",
			"job.delete": "删除",
			"job.enable": "启用",
			"job.disable": "停用",
			"job.off": "已停用",
			"job.last": "上次：{status} {time}",
			"job.lastFailed": "上次运行失败：{message}",
			"job.open": "打开会话",
			"job.openFailed": "会话尚未出现在列表中——请从侧边栏打开。",
			"missed.title": "DSH 关闭期间错过了 {count} 次运行",
			"missed.hint": "时间已过，但没有启动会话。可以补跑或忽略。",
			"missed.run": "补跑",
			"missed.dismiss": "忽略",
			"overlay.heading": "错过的运行",
			"overlay.hint": "DSH 关闭期间错过了这些运行；在这里补跑会立即执行任务。",
			"overlay.resumed": "已继续",
			"overlay.resuming": "正在继续",
			"overlay.skipped": "已跳过",
			"overlay.failed": "继续失败",
			"overlay.queued": "等待中",
			"overlay.run": "补跑",
			"overlay.running": "启动中…",
			"overlay.runAll": "全部补跑",
			"overlay.hide": "忽略",
			"overlay.openChat": "打开会话：{name}",
			"overlay.missedAt": "错过时间：{times}",
			"preset.custom": "自定义表达式",
			"preset.hourly": "每小时",
			"preset.every30": "每 30 分钟",
			"preset.daily9": "每天 09:00",
			"preset.weekdays9": "工作日 09:00",
			"preset.monday9": "每周一 09:00",
			"preset.monthly1": "每月 1 日 09:00"
		};
		/** Schedule presets offered in the form; the value is a cron expression. */
		const PRESETS = [
			{ id: "hourly", expression: "0 * * * *" },
			{ id: "every30", expression: "*/30 * * * *" },
			{ id: "daily9", expression: "0 9 * * *" },
			{ id: "weekdays9", expression: "0 9 * * 1-5" },
			{ id: "monday9", expression: "0 9 * * 1" },
			{ id: "monthly1", expression: "0 9 1 * *" },
			{ id: "custom", expression: "" }
		];
		/** The viewer's zone, used as the form default and for time labels. */
		function localZone() {
			try {
				return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
			} catch {
				return "UTC";
			}
		}
		/** Render one instant in the job's own zone. */
		function formatAt(value, timeZone, withDate) {
			if (typeof value !== "number" || !Number.isFinite(value)) return null;
			const options = {
				hour: "2-digit",
				minute: "2-digit",
				hour12: false,
				...(withDate === false ? {} : { day: "2-digit", month: "2-digit" })
			};
			try {
				return new Intl.DateTimeFormat("ru-RU", { ...options, timeZone }).format(new Date(value));
			} catch {
				return new Intl.DateTimeFormat("ru-RU", options).format(new Date(value));
			}
		}
		/** `1 234,56` style grouping for counts. */
		function formatCount(value) {
			return new Intl.NumberFormat("ru-RU").format(value);
		}
		/** Interpolate `{name}` placeholders in one copy string. */
		function fill(template, values) {
			let out = template;
			for (const [key, value] of Object.entries(values ?? {})) out = out.split(`{${key}}`).join(String(value));
			return out;
		}
		/** Small inline-styled element helper. */
		function el(tag, props, ...children) {
			return react.createElement(tag, props, ...children);
		}
		/** Shared field label. */
		function label(text, child) {
			return el("label", { style: { display: "flex", flexDirection: "column", gap: "4px", minWidth: 0 } },
				el("span", { style: { color: "var(--dsw-alias-label-tertiary)", fontSize: "12px", lineHeight: "16px" } }, text),
				child);
		}
		/**
		* A small rotating indicator for an in-flight fetch.
		*
		* Drawn as an SVG with its own `animateTransform` so it needs no stylesheet
		* and no global keyframes — the bundle ships no CSS for this panel.
		*
		* @param props - `size` in pixels and an accessible `label`.
		* @returns the spinner element.
		*/
		function Spinner({ size, label }) {
			const dimension = typeof size === "number" ? size : 12;
			return el("svg", {
				width: dimension,
				height: dimension,
				viewBox: "0 0 16 16",
				fill: "none",
				role: "status",
				"aria-label": label,
				style: { display: "block", flex: "none" }
			},
				el("circle", { cx: "8", cy: "8", r: "6", stroke: "currentColor", strokeWidth: "2", opacity: "0.25" }),
				el("path", { d: "M8 2a6 6 0 0 1 6 6", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round" },
					el("animateTransform", {
						attributeName: "transform",
						type: "rotate",
						from: "0 8 8",
						to: "360 8 8",
						dur: "0.8s",
						repeatCount: "indefinite"
					})));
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
		/** Shared status line that clears itself. */
		function useNotice() {
			const [notice, setNotice] = react.useState(null);
			react.useEffect(() => {
				if (notice === null) return undefined;
				const timer = setTimeout(() => setNotice(null), 6000);
				return () => clearTimeout(timer);
			}, [notice]);
			return [notice, setNotice];
		}
		/** The Host's own sentence for a refused write, or null when it said nothing. */
		function messageOf(error) {
			return typeof error?.message === "string" && error.message.length > 0 ? error.message : null;
		}
		/**
		 * Follow a run into the chat it just started.
		 *
		 * The run creates the session on the Host, and the browser learns about it
		 * through its own session list — normally before this call, but not
		 * guaranteed. `openSession` refuses an id that list has not seen yet, so the
		 * navigation is retried until the list catches up (or ~5 s pass) instead of
		 * leaving the person on the panel with no explanation.
		 *
		 * @param ctx - client root context (carries `uiWorkspace`).
		 * @param sessionId - the chat the run started or wrote into.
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
		/**
		 * Listeners told that the job list changed (a run started, a notice was
		 * dismissed, a job was saved). The recovery overlay and the open panel
		 * poll on a timer; this makes them refresh at once after their own
		 * actions, so "Запустить" updates the list and the badge without waiting.
		 */
		let jobsChangedListeners = [];
		function onJobsChanged(listener) {
			jobsChangedListeners.push(listener);
			return () => {
				jobsChangedListeners = jobsChangedListeners.filter((entry) => entry !== listener);
			};
		}
		function announceJobsChanged() {
			for (const listener of jobsChangedListeners.slice()) {
				try {
					listener();
				} catch {
					// One component failing to refresh must not stop the others.
				}
			}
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
			if (!response.ok) {
				const message = payload?.error ?? `HTTP ${response.status}`;
				const error = new Error(message);
				error.field = payload?.field;
				throw error;
			}
			if (method !== "GET" && method !== "HEAD") announceJobsChanged();
			return payload;
		}
		/**
		 * Turn a board-check answer into the two lines the form shows.
		 *
		 * The first line states what the check FOUND (the column is there, the
		 * file is not), the second what that means for the next run. They are kept
		 * apart on purpose: "Column Incoming found in TODO.md" + "no open tasks
		 * right now" is a report, while "the run will be skipped" alone is a
		 * prediction the person cannot verify — and it reads as if the project
		 * were misconfigured when it is merely empty.
		 *
		 * @param payload - the Host answer (see the board route).
		 * @param t - copy lookup.
		 * @returns `{ tone, text, note, creatable }`.
		 */
		function describeBoard(payload, t) {
			const heading = payload.heading ?? "Incoming";
			// The configured value reads better than the absolute path: it is what
			// the field above shows, so the sentence points at the person's own text.
			const file = payload.file ?? payload.resolvedPath ?? "";
			if (payload.verdict === "ready") {
				return {
					tone: "ok",
					text: fill(t("form.gateFound"), { heading, file }),
					note: fill(t("form.gateOpen"), { open: payload.open, closed: payload.closed ?? 0 }),
					creatable: false
				};
			}
			if (payload.verdict === "empty") {
				return {
					tone: "warn",
					text: fill(t("form.gateFound"), { heading, file }),
					note: fill(t("form.gateNone"), { closed: payload.closed ?? 0 }),
					creatable: false
				};
			}
			if (payload.verdict === "missing") {
				return {
					tone: "error",
					text: fill(t("form.gateMissing"), { path: payload.resolvedPath ?? file }),
					note: t("form.gateMissingHint"),
					creatable: true
				};
			}
			if (payload.verdict === "no-section") {
				const known = Array.isArray(payload.headings) && payload.headings.length > 0 ? payload.headings.join(", ") : "—";
				return {
					tone: "error",
					text: fill(t("form.gateNoSection"), { heading, file }),
					note: fill(t("form.gateNoSectionHint"), { list: known }),
					creatable: true
				};
			}
			return { tone: "error", text: fill(t("form.gateError"), { path: payload.resolvedPath ?? file, message: payload.error ?? "" }), note: null, creatable: false };
		}
		/**
		 * Start a run and follow it into the chat it wrote into.
		 *
		 * `POST …/run` answers with the stored job once the run has settled, so
		 * `lastSessionId` names the chat the prompt actually reached — a fresh one
		 * for a job that starts a new chat every run, the bound one otherwise. A
		 * failed run records no such chat, and the person stays on the panel with
		 * the failure text in the row.
		 *
		 * @returns `{ job, chat, opened }` — the stored job, the chat this run
		 *   reached (null when it failed), and whether that chat was opened.
		 */
		async function startRun(jobId, openChat) {
			const payload = await callHost("POST", `${JOBS_URL}/${encodeURIComponent(jobId)}/run`);
			const job = payload?.job;
			const chat = job?.lastStatus === "succeeded" && typeof job.lastSessionId === "string" ? job.lastSessionId : null;
			return { job, chat, opened: chat === null ? false : await openChat(chat) };
		}
		/** One row in the schedules table. */
		function JobRow({ job, t, editing, chats, archivedIds, defaultModel, onEdit, onChanged, onError, openChat }) {
			const [busy, setBusy] = react.useState(null);
			const next = formatAt(job.nextRunAt, job.timeZone);
			const last = formatAt(job.lastRunAt, job.timeZone);
			const run = async () => {
				setBusy("run");
				try {
					const { chat, opened } = await startRun(job.id, openChat);
					if (chat !== null && !opened) onError(t("job.openFailed"));
				} catch (error) {
					onError(error.message);
				} finally {
					setBusy(null);
					await onChanged();
				}
			};
			const remove = async () => {
				setBusy("delete");
				try {
					await callHost("DELETE", `${JOBS_URL}/${encodeURIComponent(job.id)}`);
				} catch (error) {
					onError(error.message);
				} finally {
					setBusy(null);
					await onChanged();
				}
			};
			const toggle = async () => {
				setBusy("toggle");
				try {
					await callHost("POST", `${JOBS_URL}/${encodeURIComponent(job.id)}`, { enabled: job.enabled !== true });
				} catch (error) {
					onError(error.message);
				} finally {
					setBusy(null);
					await onChanged();
				}
			};
			return el("tr", { style: { borderTop: "1px solid var(--dsw-alias-border-l4)" } },
				el("td", { style: { padding: "8px 10px", verticalAlign: "top" } },
					el("div", { style: { color: "var(--dsw-alias-label-primary)", fontWeight: 600 } }, job.name),
					job.lastStatus !== null && job.lastStatus !== undefined
						? el("div", {
							style: {
								fontSize: "11px",
								lineHeight: "16px",
								color: job.lastStatus === "failed" ? "var(--dsw-alias-state-error-primary)" : "var(--dsw-alias-label-tertiary)"
							}
						}, job.lastStatus === "failed" && typeof job.lastError === "string"
							? t("job.lastFailed", { message: job.lastError })
							: job.lastStatus === "skipped" && typeof job.lastNote === "string"
								? fill(t("job.skipped"), { note: job.lastNote, time: last ?? "" })
								: t("job.last", { status: job.lastStatus, time: last ?? "" }))
						: null),
				el("td", { style: { padding: "8px 10px", verticalAlign: "top", color: "var(--dsw-alias-label-secondary)" } },
					el("div", null, job.expression),
					el("div", { style: { fontSize: "11px", lineHeight: "16px", color: "var(--dsw-alias-label-tertiary)" } }, job.description),
					el("div", { style: { fontSize: "11px", lineHeight: "16px", color: "var(--dsw-alias-label-tertiary)" } }, job.timeZone)),
				el("td", { style: { padding: "8px 10px", verticalAlign: "top", color: "var(--dsw-alias-label-secondary)", fontVariantNumeric: "tabular-nums" } },
					job.enabled !== true
						? t("job.off")
						: next === null ? t("job.never") : next),
				el("td", {
					style: {
						padding: "8px 10px",
						verticalAlign: "top",
						fontSize: "12px",
						color: job.alwaysNewChat === true || job.sessionId === null || job.sessionId === undefined
							? "var(--dsw-alias-label-tertiary)"
							: "var(--dsw-alias-label-secondary)",
						wordBreak: "break-all"
					}
				}, job.alwaysNewChat === true
					? t("column.chatNew")
					: (job.sessionId === null || job.sessionId === undefined
						? t("column.chatUnbound")
						: (Array.isArray(archivedIds) && archivedIds.includes(job.sessionId)
							? t("column.chatArchived")
							: (chats ?? []).find((chat) => chat.sessionId === job.sessionId)?.title ?? job.sessionId))),
				el("td", {
					style: {
						padding: "8px 10px",
						verticalAlign: "top",
						fontSize: "12px",
						color: job.model === null || job.model === undefined ? "var(--dsw-alias-label-tertiary)" : "var(--dsw-alias-label-secondary)",
						wordBreak: "break-all"
					}
				}, job.model === null || job.model === undefined
					? (defaultModel === null || defaultModel === undefined || typeof defaultModel.model !== "string"
						? t("form.modelDefault")
						: `${defaultModel.model} (${t("column.modelInherited")})`)
					: `${job.model.provider}/${job.model.model}`),
				el("td", {
					style: {
						padding: "8px 10px",
						verticalAlign: "top",
						fontSize: "12px",
						color: job.gate !== null && job.gate !== undefined ? "var(--dsw-alias-label-secondary)" : "var(--dsw-alias-label-tertiary)"
					},
					title: job.gate === null || job.gate === undefined ? t("form.gateHint") : `${job.gate.file} · ## ${job.gate.heading}`
				}, job.gate === null || job.gate === undefined
					? t("column.gateOff")
					: t("column.gateOn")),
				el("td", {
					style: {
						padding: "8px 10px",
						verticalAlign: "top",
						fontSize: "12px",
						color: job.autoCatchUp === true ? "var(--dsw-alias-label-secondary)" : "var(--dsw-alias-label-tertiary)"
					},
					title: t("form.autoCatchUpHint")
				}, job.autoCatchUp === true ? t("column.autoOn") : t("column.autoAsk")),
				el("td", { style: { padding: "8px 10px", verticalAlign: "top", color: "var(--dsw-alias-label-tertiary)", fontSize: "12px", wordBreak: "break-all" } },
					job.workspacePath,
					el("div", { style: { marginTop: "2px" } }, job.prompt.length > 120 ? `${job.prompt.slice(0, 120)}…` : job.prompt)),
				el("td", { style: { padding: "8px 10px", verticalAlign: "top" } },
					el("div", { style: { display: "flex", gap: "6px", flexWrap: "wrap" } },
						button(busy === "run" ? t("job.running") : t("job.run"), run, { compact: true, disabled: busy !== null }),
						button(editing === true ? t("job.editing") : t("job.edit"), () => onEdit?.(job.id), {
							compact: true,
							disabled: busy !== null,
							title: t("job.edit")
						}),
						button(job.enabled === true ? t("job.disable") : t("job.enable"), toggle, { compact: true, disabled: busy !== null }),
						button(t("job.delete"), remove, { compact: true, disabled: busy !== null }))));
		}
		/** The missed-runs banner for one job. */
		function MissedBanner({ job, t, onChanged, onError, openChat }) {
			const [busy, setBusy] = react.useState(false);
			// A switched-off schedule never runs, so it cannot have missed a run:
			// the Host clears the list when a job is disabled, and this guard keeps
			// a stale record from putting a banner on a disabled row.
			if (job.enabled !== true) return null;
			if (!Array.isArray(job.missed) || job.missed.length === 0) return null;
			const run = async () => {
				setBusy(true);
				try {
					const { chat, opened } = await startRun(job.id, openChat);
					if (chat !== null && !opened) onError(t("job.openFailed"));
				} catch (error) {
					onError(error.message);
				} finally {
					setBusy(false);
					await onChanged();
				}
			};
			const dismiss = async () => {
				setBusy(true);
				try {
					await callHost("POST", `${JOBS_URL}?action=dismiss-missed`, { id: job.id });
				} catch (error) {
					onError(error.message);
				} finally {
					setBusy(false);
					await onChanged();
				}
			};
			const times = job.missed.slice(-5).map((at) => formatAt(at, job.timeZone)).filter(Boolean);
			return el("div", {
				style: {
					display: "flex",
					alignItems: "center",
					gap: "10px",
					flexWrap: "wrap",
					padding: "8px 12px",
					marginBottom: "8px",
					borderRadius: "10px",
					border: "1px solid var(--dsw-alias-border-l4)",
					background: "var(--dsw-alias-bg-elevated, transparent)"
				}
			},
				el("div", { style: { minWidth: 0 } },
					el("div", { style: { color: "var(--dsw-alias-label-primary)", fontSize: "13px" } },
						`${job.name}: `, fill(t("missed.title"), { count: formatCount(job.missed.length) })),
					el("div", { style: { color: "var(--dsw-alias-label-tertiary)", fontSize: "11px", lineHeight: "16px" } },
						`${t("missed.hint")} ${times.join(", ")}`)),
				el("div", { style: { marginLeft: "auto", display: "flex", gap: "6px" } },
					button(busy ? t("job.running") : t("missed.run"), run, { compact: true, primary: true, disabled: busy }),
					button(t("missed.dismiss"), dismiss, { compact: true, disabled: busy })));
		}
		/** The add form: presets, a cron expression, a folder, and the task. */
		/**
		* The schedule editor, used both to add a job and to change an existing
		* one.
		*
		* When `job` is given the form opens pre-filled and saves with POST to the
		* job's own URL; otherwise it starts from the default preset and creates a
		* new job on the collection URL. Keeping one component means the folder
		* picker, the preset list, and the live next-run preview behave identically
		* on both paths.
		*/
		function JobForm({ t, pickDirectory, workspaces, job, models, defaultModel, restricted, chats, onDone, onCancel, onError }) {
			const editing = job !== undefined && job !== null;
			/**
			 * Chats offered for reuse, narrowed to the chosen folder.
			 *
			 * The list has to follow the folder field, so it is fetched here
			 * rather than once by the panel: a chat belongs to the directory it
			 * was created in, and offering chats from other projects would let a
			 * schedule post into a conversation that has nothing to do with it.
			 */
			const [scopedChats, setScopedChats] = react.useState(null);
			/** `"provider\u0000model"` ↔ `""` for "use the deployment default". */
			const modelKey = (entry) => (entry === undefined || entry === null ? "" : `${entry.provider}\u0000${entry.model}`);
			const [draft, setDraft] = react.useState(() => editing
				? {
					// The stored expression may match a preset exactly; selecting it
					// keeps the dropdown honest instead of always reading "custom".
					preset: (PRESETS.find((entry) => entry.expression === job.expression) ?? { id: "custom" }).id,
					expression: job.expression,
					name: job.name,
					timeZone: job.timeZone,
					workspacePath: job.workspacePath,
					prompt: job.prompt,
					initialPrompt: job.initialPrompt ?? "",
					gate: job.gate !== null && job.gate !== undefined,
					gateFile: job.gate?.file ?? "TODO.md",
					gateHeading: job.gate?.heading ?? "Incoming",
					autoCatchUp: job.autoCatchUp === true,
					alwaysNewChat: job.alwaysNewChat === true,
					sessionId: job.sessionId ?? "",
					modelKey: modelKey(job.model)
				}
				: {
					preset: "weekdays9",
					expression: "0 9 * * 1-5",
					name: "",
					timeZone: localZone(),
					workspacePath: "",
					prompt: "",
					initialPrompt: "",
					// Off by default: a plain timer starts the model every time.
					gate: false,
					gateFile: "TODO.md",
					gateHeading: "Incoming",
					// Off by default: a new schedule asks before replaying downtime.
					autoCatchUp: false,
					// Off by default: a repeating schedule reuses the chat it creates.
					alwaysNewChat: false,
					sessionId: "",
					modelKey: ""
				});
			const [busy, setBusy] = react.useState(false);
			const [preview, setPreview] = react.useState(null);
			/**
			 * The last board check: `null` before the first one, then the sentence
			 * to show, its tone, and whether the person can fix it with a button.
			 */
			const [board, setBoard] = react.useState(null);
			const [boardBusy, setBoardBusy] = react.useState(false);
			/**
			 * Ask the Host what the gate would see right now.
			 *
			 * The check runs Host-side, not in the browser: the panel cannot read
			 * the file system, and the answer must use the same parser as the run —
			 * otherwise the card could promise a run that the scheduler then skips.
			 *
			 * @param options - `create` to make the missing file instead of reading.
			 */
			const checkBoard = async (options = {}) => {
				setBoardBusy(true);
				try {
					const payload = await callHost("POST", `${BOARD_URL}/draft`, {
						// The pseudo-id has no stored record, so the folder travels with
						// the check; for a stored job the Host ignores this field.
						workspacePath: draft.workspacePath.trim(),
						file: draft.gateFile.trim(),
						heading: draft.gateHeading.trim(),
						create: options.create === true
					});
					// `at` is stamped here, not in the copy: the answer is a point in
					// time, and the panel shows when that point was.
					setBoard({ ...describeBoard(payload, t), at: Date.now() });
				} catch (error) {
					// A brand-new schedule has no id yet, so the Host cannot resolve its
					// workspace; explain the gate without pretending to have checked it.
					setBoard({ tone: "warn", text: messageOf(error) ?? String(error), note: null, creatable: false, at: Date.now() });
				} finally {
					setBoardBusy(false);
				}
			};
			/**
			 * Whether the folder-scoped chat list is being fetched.
			 *
			 * Set immediately when the folder changes — not when the request is
			 * sent — because the 250 ms debounce plus the round trip is exactly the
			 * pause the spinner exists to explain.
			 */
			const [chatsLoading, setChatsLoading] = react.useState(false);
			const set = (patch) => setDraft((current) => ({ ...current, ...patch }));
			// Keep the reusable-chat list in step with the chosen folder. An empty
			// folder means "no filter yet", so the panel's unfiltered list stands in
			// until a directory is picked.
			react.useEffect(() => {
				const cwd = draft.workspacePath.trim();
				if (cwd === "") {
					setScopedChats(null);
					setChatsLoading(false);
					return undefined;
				}
				let cancelled = false;
				setChatsLoading(true);
				const timer = setTimeout(() => {
					fetch(`${CHATS_URL}?cwd=${encodeURIComponent(cwd)}`, { cache: "no-store" })
						.then((response) => response.ok ? response.json() : Promise.reject(new Error(`HTTP ${response.status}`)))
						.then((payload) => {
							if (!cancelled) setScopedChats(Array.isArray(payload?.chats) ? payload.chats : []);
						})
						.catch(() => {
							// On failure keep the unfiltered list rather than pretending
							// the workspace has no chats at all.
							if (!cancelled) setScopedChats(null);
						})
						.finally(() => {
							if (!cancelled) setChatsLoading(false);
						});
				}, 250);
				return () => {
					cancelled = true;
					clearTimeout(timer);
				};
			}, [draft.workspacePath]);
			// A chat from another folder must not stay selected once the folder
			// changes, or the job would keep posting into the wrong conversation.
			react.useEffect(() => {
				if (scopedChats === null || draft.sessionId === "") return;
				if (scopedChats.some((chat) => chat.sessionId === draft.sessionId)) return;
				setDraft((current) => ({ ...current, sessionId: "" }));
			}, [scopedChats, draft.sessionId]);
			const reusableChats = scopedChats ?? chats ?? [];
			// Preview the next runs whenever the expression settles, so a typo shows
			// up before the schedule is saved.
			react.useEffect(() => {
				const expression = draft.expression.trim();
				if (expression === "") {
					setPreview(null);
					return undefined;
				}
				let cancelled = false;
				const timer = setTimeout(() => {
					fetch(`${JOBS_URL}/preview`, {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify({ expression, timeZone: draft.timeZone })
					}).then((response) => response.ok ? response.json() : Promise.reject(new Error(`HTTP ${response.status}`)))
						.then((payload) => {
							if (!cancelled) setPreview(payload);
						})
						.catch(() => {
							if (!cancelled) setPreview(null);
						});
				}, 300);
				return () => {
					cancelled = true;
					clearTimeout(timer);
				};
			}, [draft.expression, draft.timeZone]);
			const browse = async () => {
				try {
					const picked = await pickDirectory();
					if (typeof picked === "string" && picked !== "") set({ workspacePath: picked });
				} catch (error) {
					onError(error?.message ?? String(error));
				}
			};
			const submit = async () => {
				setBusy(true);
				try {
					const body = {
						name: draft.name.trim() === "" ? draft.expression : draft.name.trim(),
						expression: draft.expression.trim(),
						timeZone: draft.timeZone.trim() === "" ? "UTC" : draft.timeZone.trim(),
						workspacePath: draft.workspacePath.trim(),
						prompt: draft.prompt,
						// `null` clears the brief: an emptied field means "just send the
						// task", not "keep the old text".
						initialPrompt: draft.initialPrompt.trim() === "" ? null : draft.initialPrompt,
						// `null` removes the gate: the checkbox turning off must mean
						// "always run", not "keep the old board setting".
						gate: draft.gate === true
							? { file: draft.gateFile.trim(), heading: draft.gateHeading.trim() }
							: null,
						// Sent only from here: the Host refuses this flag from any
						// caller that is not an authenticated browser session, so the
						// panel is the one place it can be turned on.
						autoCatchUp: draft.autoCatchUp === true,
						// The chat policy: when "always new" is on the Host clears any
						// binding; otherwise an explicit id binds that chat, and an
						// empty value lets the first run create and remember one.
						alwaysNewChat: draft.alwaysNewChat === true,
						sessionId: draft.alwaysNewChat === true || draft.sessionId === "" ? null : draft.sessionId,
						// `null` clears a stored choice, so the job follows the
						// deployment default again.
						model: draft.modelKey === "" ? null : (() => {
							const [provider, model] = draft.modelKey.split("\u0000");
							return { provider, model };
						})()
					};
					if (editing) {
						await callHost("POST", `${JOBS_URL}/${encodeURIComponent(job.id)}`, body);
					} else {
						await callHost("POST", JOBS_URL, body);
					}
					await onDone(body.name);
				} catch (error) {
					onError(error.message);
				} finally {
					setBusy(false);
				}
			};
			const next = preview === null || !Array.isArray(preview.upcoming) || preview.upcoming.length === 0
				? null
				: preview.upcoming.map((at) => formatAt(at, draft.timeZone)).join(", ");
			return el("div", {
				style: {
					border: "1px solid var(--dsw-alias-border-l4)",
					borderRadius: "12px",
					padding: "12px 14px",
					display: "flex",
					flexDirection: "column",
					gap: "10px",
					...(editing ? { background: "var(--dsw-alias-bg-elevated, transparent)" } : {})
				}
			},
				el("div", { style: { color: "var(--dsw-alias-label-primary)", fontSize: "13px", fontWeight: 600 } },
					editing ? `${t("job.edit")}: ${job.name}` : t("form.add")),
				el("div", { style: { display: "flex", gap: "10px", flexWrap: "wrap" } },
					label(t("form.preset"), el("select", {
						value: draft.preset,
						style: { ...inputStyle, minWidth: "180px" },
						onChange: (event) => {
							const id = event.target.value;
							const found = PRESETS.find((entry) => entry.id === id);
							set({
								preset: id,
								...(found === undefined || found.expression === "" ? {} : { expression: found.expression })
							});
						}
					}, PRESETS.map((entry) => el("option", { key: entry.id, value: entry.id }, t(`preset.${entry.id}`))))),
					label(t("form.expression"), el("input", {
						value: draft.expression,
						placeholder: "0 9 * * 1-5",
						style: { ...inputStyle, minWidth: "180px", fontFamily: "ui-monospace, monospace" },
						onChange: (event) => set({ expression: event.target.value, preset: "custom" })
					})),
					label(t("form.timeZone"), el("input", {
						value: draft.timeZone,
						placeholder: "Europe/Moscow",
						style: { ...inputStyle, minWidth: "150px" },
						onChange: (event) => set({ timeZone: event.target.value })
					})),
					// Model picker: the allowed list when a person configured one in
					// Settings, otherwise every model this deployment routes.
					label(t("form.model"), el("select", {
						value: draft.modelKey,
						style: { ...inputStyle, minWidth: "220px" },
						title: restricted ? t("form.modelRestricted") : undefined,
						onChange: (event) => set({ modelKey: event.target.value })
					},
						// The empty choice means "use the model a run would default
						// to": the one last used in a chat. Its label names that model
						// instead of the deployment default, which is only a last
						// resort and would otherwise be misleading here.
						el("option", { value: "" }, (() => {
							const fallback = defaultModel;
							if (fallback === null || fallback === undefined || typeof fallback.model !== "string") return t("form.modelDefault");
							const named = (models ?? []).find((entry) => entry.provider === fallback.provider && entry.model === fallback.model);
							return `${t("form.modelDefault")} — ${named === undefined ? fallback.model : named.name}`;
						})()),
						(models ?? []).map((entry) => el("option", {
							key: `${entry.provider}\u0000${entry.model}`,
							value: `${entry.provider}\u0000${entry.model}`
						}, `${entry.name} — ${entry.provider}/${entry.model}`)))),
					label(t("form.name"), el("input", {
						value: draft.name,
						placeholder: t("form.namePlaceholder"),
						style: { ...inputStyle, minWidth: "160px" },
						onChange: (event) => set({ name: event.target.value })
					}))),
				next === null
					? null
					: el("div", { style: { color: "var(--dsw-alias-label-tertiary)", fontSize: "12px" } },
						fill(t("form.preview"), { list: next })),
				el("div", { style: { display: "flex", gap: "10px", flexWrap: "wrap", alignItems: "flex-end" } },
					// Bound to the current directory so the control shows what is
					// selected instead of snapping back to the placeholder. A path
					// typed by hand simply has no matching option, which reads as
					// the placeholder while the text field below keeps the value.
					// The option label is the workspace name only: the full path is
					// already visible in the field below, so repeating it here only
					// widens the control and truncates the list.
					label(t("form.pickExisting"), el("select", {
						value: (workspaces ?? []).some((workspace) => workspace.path === draft.workspacePath) ? draft.workspacePath : "",
						style: { ...inputStyle, minWidth: "220px" },
						onChange: (event) => {
							if (event.target.value !== "") set({ workspacePath: event.target.value });
						}
					},
						el("option", { value: "" }, t("form.pickExistingPlaceholder")),
						(workspaces ?? []).map((workspace) => el("option", {
							key: workspace.id ?? workspace.path,
							value: workspace.path
						}, typeof workspace.title === "string" && workspace.title !== "" ? workspace.title : workspace.path)))),
					el("div", { style: { flex: 1, minWidth: "240px" } },
						label(t("form.workspace"), el("div", { style: { display: "flex", gap: "6px" } },
							el("input", {
								value: draft.workspacePath,
								placeholder: t("form.workspacePlaceholder"),
								style: { ...inputStyle, flex: 1 },
								onChange: (event) => set({ workspacePath: event.target.value })
							}),
							button(t("form.browse"), browse, { compact: true }))))),
				label(t("form.initialPrompt"), el("div", { style: { display: "flex", flexDirection: "column", gap: "4px" } },
					el("textarea", {
						value: draft.initialPrompt,
						placeholder: t("form.initialPromptPlaceholder"),
						rows: 6,
						style: { ...inputStyle, resize: "vertical", fontFamily: "inherit" },
						onChange: (event) => set({ initialPrompt: event.target.value })
					}),
					el("span", { style: { color: "var(--dsw-alias-label-tertiary)", fontSize: "11px", lineHeight: "16px" } },
						t("form.initialPromptHint")))),
				label(t("form.prompt"), el("div", { style: { display: "flex", flexDirection: "column", gap: "4px" } },
					el("textarea", {
						value: draft.prompt,
						placeholder: t("form.promptPlaceholder"),
						rows: 3,
						style: { ...inputStyle, resize: "vertical", fontFamily: "inherit" },
						onChange: (event) => set({ prompt: event.target.value })
					}),
					el("span", { style: { color: "var(--dsw-alias-label-tertiary)", fontSize: "11px", lineHeight: "16px" } },
						t("form.promptHint")))),
				// Chat policy: reuse one chat across runs, or start fresh each time.
				el("div", { style: { display: "flex", gap: "10px", flexWrap: "wrap", alignItems: "flex-end" } },
					// The label carries the spinner: switching folders refetches this
					// list, and without a cue the dropdown just looks empty.
					el("label", { style: { display: "flex", flexDirection: "column", gap: "4px", minWidth: 0 } },
						el("span", {
							style: {
								display: "flex",
								alignItems: "center",
								gap: "6px",
								color: "var(--dsw-alias-label-tertiary)",
								fontSize: "12px",
								lineHeight: "16px"
							}
						},
							el("span", null, t("form.chatPick")),
							chatsLoading ? el(Spinner, { size: 12, label: t("form.chatLoading") }) : null,
							chatsLoading
								? el("span", { style: { color: "var(--dsw-alias-label-tertiary)" } }, t("form.chatLoading"))
								: null),
						el("select", {
							value: draft.sessionId,
							disabled: draft.alwaysNewChat === true,
							style: { ...inputStyle, minWidth: "280px", opacity: draft.alwaysNewChat === true ? 0.5 : 1 },
							title: draft.alwaysNewChat === true ? t("form.chatIgnored") : undefined,
							onChange: (event) => set({ sessionId: event.target.value })
						},
							el("option", { value: "" }, draft.sessionId === "" ? t("form.chatNew") : t("form.chatPickPlaceholder")),
							// Keep a bound chat selectable even if it fell out of the list.
							...(draft.sessionId === "" || reusableChats.some((chat) => chat.sessionId === draft.sessionId)
								? []
								: [el("option", { key: draft.sessionId, value: draft.sessionId }, fill(t("form.chatBound"), { id: draft.sessionId }))]),
							reusableChats.map((chat) => el("option", {
								key: chat.sessionId,
								value: chat.sessionId
							}, `${chat.title} — ${chat.sessionId}`))))),
				el("label", {
					style: { display: "flex", alignItems: "flex-start", gap: "8px", cursor: "pointer" },
					title: t("form.alwaysNewChatHint")
				},
					el("input", {
						type: "checkbox",
						checked: draft.alwaysNewChat === true,
						style: { marginTop: "2px", flex: "none", accentColor: "var(--dsw-alias-interactive-bg-primary)" },
						onChange: (event) => set({ alwaysNewChat: event.target.checked })
					}),
					el("span", { style: { minWidth: 0 } },
						el("span", { style: { display: "block", color: "var(--dsw-alias-label-secondary)", fontSize: "13px", lineHeight: "20px" } },
							t("form.alwaysNewChat")),
						el("span", { style: { display: "block", color: "var(--dsw-alias-label-tertiary)", fontSize: "11px", lineHeight: "16px" } },
							t("form.alwaysNewChatHint")))),
				// --- the task gate: an optional board check before every run ---
				el("label", {
					style: { display: "flex", alignItems: "flex-start", gap: "8px", cursor: "pointer" },
					title: t("form.gateHint")
				},
					el("input", {
						type: "checkbox",
						checked: draft.gate === true,
						style: { marginTop: "2px", flex: "none", accentColor: "var(--dsw-alias-interactive-bg-primary)" },
						onChange: (event) => {
							const on = event.target.checked;
							set({ gate: on });
							if (on) void checkBoard();
						}
					}),
					el("span", { style: { minWidth: 0 } },
						el("span", { style: { display: "block", color: "var(--dsw-alias-label-secondary)", fontSize: "13px", lineHeight: "20px" } },
							t("form.gate")),
						el("span", { style: { display: "block", color: "var(--dsw-alias-label-tertiary)", fontSize: "11px", lineHeight: "16px" } },
							t("form.gateHint")))),
				// The settings exist only while the box is on: an unchecked gate is
				// "a plain timer", and showing a file path for it would be a lie.
				draft.gate === true ? el("div", {
					style: {
						display: "flex",
						flexDirection: "column",
						gap: "8px",
						padding: "10px 12px",
						borderRadius: "10px",
						border: "1px solid var(--dsw-alias-border-l4)",
						background: "var(--dsw-alias-bg-layer-3)"
					}
				},
					el("div", { style: { display: "flex", gap: "10px", flexWrap: "wrap", alignItems: "flex-end" } },
						label(t("form.gateFile"), el("input", {
							value: draft.gateFile,
							placeholder: t("form.gateFilePlaceholder"),
							style: { ...inputStyle, minWidth: "240px" },
							onChange: (event) => set({ gateFile: event.target.value })
						})),
						label(t("form.gateHeading"), el("input", {
							value: draft.gateHeading,
							placeholder: t("form.gateHeadingPlaceholder"),
							style: { ...inputStyle, minWidth: "180px" },
							onChange: (event) => set({ gateHeading: event.target.value })
						})),
						el("div", { style: { display: "flex", gap: "6px" } },
							button(boardBusy ? t("form.gateCheck") + "…" : t("form.gateCheck"), () => void checkBoard(), { compact: true, disabled: boardBusy }),
							el("span", { style: { color: "var(--dsw-alias-label-tertiary)", fontSize: "11px", lineHeight: "16px", alignSelf: "center" } },
								t("form.gateFileHint")))),
					board === null ? null : el("div", {
						style: {
							fontSize: "12px",
							lineHeight: "18px",
							color: board.tone === "ok" ? "var(--dsw-alias-label-secondary)"
								: board.tone === "warn" ? "var(--dsw-alias-label-secondary)"
									: "var(--dsw-alias-label-error)"
						}
					},
						// What the check found …
						el("div", { style: { color: "var(--dsw-alias-label-secondary)" } }, board.text),
						// … and what it means for the next run, on its own line, so the
						// report and the consequence cannot be confused.
						board.note === null || board.note === undefined ? null : el("div", null, board.note),
						// A missing file or section is the one state the person can fix
						// from here, so the button appears exactly then.
						board.creatable === true
							? el("div", { style: { marginTop: "6px" } },
								button(t("form.gateCreate"), () => void checkBoard({ create: true }), { compact: true, disabled: boardBusy }))
							: null,
						// The counts are a point in time; say which one.
						board.at === undefined ? null : el("div", { style: { marginTop: "4px", color: "var(--dsw-alias-label-tertiary)", fontSize: "11px" } },
							fill(t("form.gateChecked"), { time: formatAt(board.at) ?? "" })))) : null,
				// Human-only switch: the Host rejects this flag from any caller
				// without an authenticated browser session, so it cannot be set by
				// the AI, a script, or a curl.
				el("label", {
					style: { display: "flex", alignItems: "flex-start", gap: "8px", cursor: "pointer" },
					title: t("form.autoCatchUpHint")
				},
					el("input", {
						type: "checkbox",
						checked: draft.autoCatchUp === true,
						style: { marginTop: "2px", flex: "none", accentColor: "var(--dsw-alias-interactive-bg-primary)" },
						onChange: (event) => set({ autoCatchUp: event.target.checked })
					}),
					el("span", { style: { minWidth: 0 } },
						el("span", { style: { display: "block", color: "var(--dsw-alias-label-secondary)", fontSize: "13px", lineHeight: "20px" } },
							t("form.autoCatchUp")),
						el("span", { style: { display: "block", color: "var(--dsw-alias-label-tertiary)", fontSize: "11px", lineHeight: "16px" } },
							t("form.autoCatchUpHint")))),
				el("div", { style: { display: "flex", gap: "8px" } },
					button(busy
						? (editing ? t("form.saving") : t("form.adding"))
						: (editing ? t("form.save") : t("form.add")), submit, {
						primary: true,
						disabled: busy || draft.workspacePath.trim() === "" || draft.prompt.trim() === "" || draft.expression.trim() === ""
					}),
					editing ? button(t("form.cancel"), () => onCancel?.(), { disabled: busy }) : null));
		}
		/** The panel body: missed banners, the table, and the add form. */
		function CronPanel({ useWorkspaces, t, pickDirectory, openChat }) {
			const [state, setState] = react.useState({ jobs: [], loading: true, error: null });
			/** The model allow-list plus the routable catalog, from the host. */
			const [settings, setSettings] = react.useState({ allowedModels: [], models: [], default: null, loaded: false });
			/** The chats a job may be bound to, for the form's dropdown. */
			const [chats, setChats] = react.useState([]);
			const [notice, setNotice] = useNotice();
			/** Id of the job whose editor is open, or null when none is. */
			const [editingId, setEditingId] = react.useState(null);
			const workspaces = useWorkspaces((snapshot) => snapshot.items) ?? [];
			// Archiving hides a chat but leaves it addressable, so a job bound to one
			// posts into a conversation the person can no longer see. The table says
			// so, because otherwise the run looks like it did nothing.
			const archivedIds = useWorkspaces((snapshot) => snapshot.archivedSessionIds) ?? [];
			const load = react.useCallback(async () => {
				try {
					const payload = await callHost("GET", JOBS_URL);
					setState({ jobs: Array.isArray(payload?.jobs) ? payload.jobs : [], loading: false, error: null });
				} catch (error) {
					setState((current) => ({ ...current, loading: false, error: error.message }));
				}
			}, []);
			const loadChats = react.useCallback(async () => {
				try {
					const payload = await callHost("GET", CHATS_URL);
					setChats(Array.isArray(payload?.chats) ? payload.chats : []);
				} catch {
					// Without the list the picker still offers "create one for me".
					setChats([]);
				}
			}, []);
			const loadSettings = react.useCallback(async () => {
				try {
					const payload = await callHost("GET", SETTINGS_URL);
					setSettings({
						allowedModels: Array.isArray(payload?.allowedModels) ? payload.allowedModels : [],
						models: Array.isArray(payload?.models) ? payload.models : [],
						default: payload?.default ?? null,
						loaded: true
					});
				} catch {
					// The panel still works without the catalog: the model picker
					// simply offers only the deployment default.
					setSettings({ allowedModels: [], models: [], default: null, loaded: true });
				}
			}, []);
			react.useEffect(() => {
				void load();
				void loadSettings();
				void loadChats();
				const timer = setInterval(() => {
					void load();
					void loadSettings();
					void loadChats();
				}, REFRESH_MS);
				return () => clearInterval(timer);
			}, [load, loadSettings, loadChats]);
			// The job form offers exactly what the person allowed; an empty
			// allow-list means "no restriction", so the whole catalog is offered.
			const restricted = settings.allowedModels.length > 0;
			const modelChoices = restricted
				? settings.models.filter((entry) => settings.allowedModels.some((allowed) => allowed.provider === entry.provider && allowed.model === entry.model))
				: settings.models;
			const missed = state.jobs.filter((job) => job.enabled === true && Array.isArray(job.missed) && job.missed.length > 0);
			const workspaceOptions = workspaces.map((workspace) => ({
				id: workspace.workspaceId ?? workspace.id ?? workspace.path,
				path: workspace.path,
				title: workspace.title
			}));
			// A deleted job must not leave a dangling editor open.
			const editing = editingId === null ? undefined : state.jobs.find((job) => job.id === editingId);
			react.useEffect(() => {
				if (editingId !== null && !state.loading && editing === undefined) setEditingId(null);
			}, [editingId, editing, state.loading]);
			return el("div", { style: { height: "100%", overflow: "auto", padding: "16px 20px" } },
				el("div", { style: { display: "flex", alignItems: "baseline", gap: "12px", marginBottom: "4px" } },
					el("h2", { style: { margin: 0, fontSize: "16px", lineHeight: "24px", color: "var(--dsw-alias-label-primary)" } }, t("panel.title")),
					button(t("panel.refresh"), () => void load(), { compact: true })),
				el("div", { style: { color: "var(--dsw-alias-label-tertiary)", fontSize: "12px", lineHeight: "18px", marginBottom: "12px" } }, t("panel.subtitle")),
				notice === null ? null : el("div", {
					style: {
						padding: "8px 12px",
						marginBottom: "10px",
						borderRadius: "10px",
						border: "1px solid var(--dsw-alias-border-l4)",
						color: "var(--dsw-alias-state-error-primary)",
						fontSize: "13px"
					}
				}, notice),
				state.error !== null
					? el("div", { style: { color: "var(--dsw-alias-state-error-primary)", padding: "12px 0" } }, fill(t("panel.error"), { message: state.error }))
					: state.loading
						? el("div", { style: { color: "var(--dsw-alias-label-tertiary)", padding: "12px 0" } }, t("panel.loading"))
						: el("div", { style: { display: "flex", flexDirection: "column", gap: "12px" } },
							missed.length === 0 ? null : el("div", null, missed.map((job) => el(MissedBanner, {
								key: `missed-${job.id}`,
								job,
								t,
								onChanged: load,
								onError: setNotice,
								openChat
							}))),
							state.jobs.length === 0
								? el("div", { style: { color: "var(--dsw-alias-label-tertiary)", fontSize: "13px" } }, t("panel.empty"))
								: el("div", { style: { border: "1px solid var(--dsw-alias-border-l4)", borderRadius: "12px", overflow: "hidden" } },
									el("table", { style: { width: "100%", borderCollapse: "collapse", fontSize: "13px" } },
										el("thead", null, el("tr", { style: { background: "var(--dsw-alias-bg-elevated, transparent)" } },
											[t("column.name"), t("column.when"), t("column.next"), t("column.chat"), t("column.model"), t("column.gate"), t("column.auto"), t("column.workspace"), t("column.actions")].map((heading) => el("th", {
												key: heading,
												style: {
													textAlign: "left",
													padding: "8px 10px",
													color: "var(--dsw-alias-label-tertiary)",
													fontWeight: 500,
													fontSize: "12px"
												}
											}, heading)))),
										el("tbody", null, state.jobs.flatMap((job) => {
											const row = el(JobRow, {
												key: job.id,
												job,
												t,
												chats,
												archivedIds,
												defaultModel: settings.default,
												editing: job.id === editingId,
												onEdit: (id) => setEditingId((current) => (current === id ? null : id)),
												onChanged: load,
												onError: setNotice,
												openChat
											});
											if (job.id !== editingId) return [row];
											// The editor renders in place, directly under its own row.
											return [row, el("tr", { key: `${job.id}-editor` },
												el("td", { colSpan: 9, style: { padding: "0 10px 12px" } },
													el(JobForm, {
														t,
														pickDirectory,
														workspaces: workspaceOptions,
														models: modelChoices,
														defaultModel: settings.default,
														restricted,
														chats,
														job,
														onDone: async (name) => {
															setEditingId(null);
															await load();
															setNotice(fill(t("job.updated"), { name }));
														},
														onCancel: () => setEditingId(null),
														onError: setNotice
													})))];
										})))),
							el(JobForm, {
								t,
								pickDirectory,
								workspaces: workspaceOptions,
								models: modelChoices,
								defaultModel: settings.default,
								restricted,
								chats,
								onDone: async () => {
									await load();
									setNotice(null);
								},
								onError: setNotice
							})));
		}
		/** Sidebar glyph: a small clock, drawn inline so no icon package is needed. */
		function CronGlyph({ size }) {
			const dimension = typeof size === "number" ? size : 16;
			return el("svg", {
				width: dimension,
				height: dimension,
				viewBox: "0 0 16 16",
				fill: "none",
				"aria-hidden": "true",
				style: { display: "block" }
			},
				el("circle", { cx: "8", cy: "8", r: "6.25", stroke: "currentColor", strokeWidth: "1.5" }),
				el("path", { d: "M8 4.75V8l2.5 1.6", stroke: "currentColor", strokeWidth: "1.5", strokeLinecap: "round" }));
		}
		/**
		* The Settings row: the list of models the AI may schedule on.
		*
		* An empty list means "no restriction" — the AI may pick any model this
		* deployment routes. Once the person adds entries, both the panel's picker
		* and `cron_create` are limited to them, so the list is the policy that
		* bounds what the AI can schedule. Writing it is refused by the Host for
		* anything but an authenticated browser session.
		*/
		function ModelAllowListRow({ t, defaultOpen = false }) {
			/**
			 * Staged form state: the served catalog, the saved list, and the drafts.
			 *
			 * `loadError` and `error` are the Host's own words for a read that did
			 * not arrive and for a refused save; `dropped` lists the entries it
			 * discarded because this deployment no longer routes them. All three
			 * are shown: a save that silently does nothing is indistinguishable
			 * from a panel that is broken.
			 */
			const [state, setState] = react.useState({ allowedModels: [], models: [], loading: true, saving: false, loadError: null, error: null, dropped: [], open: defaultOpen === true });
			/**
			 * Draft selection while the card holds unsaved edits, as an array of
			 * `"provider\u0000model"` keys. Keys (not objects) are the single
			 * representation the checkbox list, the dirty check and the save all
			 * use, so the three can never disagree about what is selected.
			 */
			const [draft, setDraft] = react.useState(null);
			const load = react.useCallback(async () => {
				try {
					const payload = await callHost("GET", SETTINGS_URL);
					const allowed = Array.isArray(payload?.allowedModels) ? payload.allowedModels : [];
					setState((current) => ({
						...current,
						allowedModels: allowed,
						models: Array.isArray(payload?.models) ? payload.models : [],
						loading: false,
						saving: false,
						loadError: null
					}));
					setDraft(allowed.map((entry) => `${entry.provider}\u0000${entry.model}`));
				} catch (error) {
					setState((current) => ({ ...current, loading: false, saving: false, loadError: messageOf(error) }));
				}
			}, []);
			react.useEffect(() => {
				void load();
			}, [load]);
			const keyOf = (entry) => `${entry.provider}\u0000${entry.model}`;
			/** The saved selection as keys — the baseline the draft is compared to. */
			const savedKeys = state.allowedModels.map(keyOf);
			const selected = new Set(draft ?? savedKeys);
			const dirty = draft !== null && (draft.length !== savedKeys.length || draft.some((key) => !savedKeys.includes(key)));
			/**
			 * Toggle one model in the draft.
			 *
			 * The update is functional because two checkboxes can be clicked before
			 * React re-renders: deriving from the render-scope `selected` would make
			 * the second click start from the stale set and drop the first change.
			 */
			const toggle = (key) => {
				setDraft((current) => {
					const base = current ?? savedKeys;
					return base.includes(key) ? base.filter((entry) => entry !== key) : [...base, key];
				});
			};
			const save = async () => {
				setState((current) => ({ ...current, saving: true, error: null, dropped: [] }));
				try {
					const payload = await callHost("POST", SETTINGS_URL, {
						allowedModels: (draft ?? []).map((key) => {
							const [provider, model] = key.split("\u0000");
							return { provider, model };
						})
					});
					// Re-read instead of trusting the draft: the Host is the one that
					// knows what actually got stored.
					await load();
					setState((current) => ({
						...current,
						dropped: Array.isArray(payload?.dropped) ? payload.dropped : []
					}));
				} catch (error) {
					setState((current) => ({ ...current, saving: false, error: messageOf(error) }));
				}
			};
			const discard = () => {
				setDraft([...savedKeys]);
				setState((current) => ({ ...current, error: null, dropped: [] }));
			};
			// Group the catalog by provider, exactly as the Subagent card does, so a
			// long model list stays readable.
			const groups = new Map();
			for (const entry of state.models) {
				const group = groups.get(entry.provider);
				if (group === undefined) groups.set(entry.provider, { name: entry.providerName ?? entry.provider, entries: [entry] });
				else group.entries.push(entry);
			}
			const renderModel = (entry) => el("label", {
				key: keyOf(entry),
				style: {
					display: "grid",
					gridTemplateColumns: "auto minmax(0, 1fr)",
					alignItems: "center",
					gap: "8px",
					padding: "6px",
					borderRadius: "6px",
					cursor: "pointer"
				}
			},
				el("input", {
					type: "checkbox",
					checked: selected.has(keyOf(entry)),
					disabled: state.saving,
					onChange: () => toggle(keyOf(entry))
				}),
				el("span", { style: { minWidth: 0 } },
					el("span", {
						style: {
							display: "block",
							color: "var(--dsw-alias-label-primary)",
							fontSize: "13px",
							lineHeight: "1.4",
							overflow: "hidden",
							textOverflow: "ellipsis",
							whiteSpace: "nowrap"
						}
					}, entry.name),
					el("span", {
						style: {
							display: "block",
							color: "var(--dsw-alias-label-tertiary)",
							fontSize: "11px",
							lineHeight: "1.4",
							marginTop: "2px",
							overflow: "hidden",
							textOverflow: "ellipsis",
							whiteSpace: "nowrap"
						}
					}, `${entry.providerName ?? entry.provider} · ${entry.provider}/${entry.model}`)));
			const blocked = !dirty || state.saving;
			return el("li", {
				style: {
					border: "0.5px solid var(--dsw-alias-border-l4)",
					background: state.open ? "var(--dsw-alias-bg-layer-2)" : "var(--dsw-alias-bg-layer-3)",
					borderRadius: "16px",
					listStyle: "none"
				}
			},
				el("button", {
					type: "button",
					"aria-expanded": state.open,
					"aria-label": `${t(state.open ? "settings.collapse" : "settings.expand")}: ${t("settings.allowedModels")}`,
					onClick: () => setState((current) => ({ ...current, open: !current.open })),
					style: {
						appearance: "none",
						width: "100%",
						font: "inherit",
						color: "inherit",
						textAlign: "left",
						cursor: "pointer",
						background: "none",
						border: 0,
						borderRadius: "12px",
						display: "flex",
						alignItems: "center",
						gap: "12px",
						padding: "14px 16px"
					}
				},
					el("span", { style: { display: "flex", flexDirection: "column", flex: 1, gap: "4px", minWidth: 0 } },
						el("span", { style: { color: "var(--dsw-alias-label-primary)", fontSize: "15px", fontWeight: 600, lineHeight: 1.4 } },
							t("settings.allowedModels")),
						el("span", { style: { color: "var(--dsw-alias-label-tertiary)", fontSize: "13px", lineHeight: 1.5 } },
							t("settings.allowedModelsHint"))),
					dirty ? el(primitives.Tag, { tone: "neutral" }, t("settings.unsaved")) : null,
					el(primitives.IconChevronDownOutlineRegular, {
						style: { color: "var(--dsw-alias-label-tertiary)", flex: "none", transform: state.open ? "rotate(180deg)" : "none" }
					})),
				state.open ? el("div", {
					style: { borderTop: "0.5px solid var(--dsw-alias-border-l2)", margin: "0 16px", paddingBottom: "8px" }
				},
					state.loadError === null ? null : el("p", { role: "alert", style: { color: "var(--dsw-alias-label-error)", fontSize: "12px", margin: "12px 0 0" } },
						t("panel.error", { message: state.loadError })),
					state.error === null ? null : el("p", { role: "alert", style: { color: "var(--dsw-alias-label-error)", fontSize: "12px", margin: "12px 0 0" } },
						t("settings.saveFailed"), " ", state.error),
					state.dropped.length === 0 ? null : el("p", { role: "status", style: { color: "var(--dsw-alias-label-tertiary)", fontSize: "12px", margin: "12px 0 0" } },
						t("settings.dropped", { list: state.dropped.join(", ") })),
					state.loading
						? el("p", { role: "status", style: { color: "var(--dsw-alias-label-tertiary)", fontSize: "12px", margin: "12px 0 0" } }, t("panel.loading"))
						: el("fieldset", {
							style: {
								border: "0.5px solid var(--dsw-alias-border-l4)",
								borderRadius: "8px",
								display: "grid",
								gap: "6px",
								maxHeight: "280px",
								overflow: "auto",
								margin: "12px 0 0",
								padding: "10px",
								minWidth: 0
							}
						},
							el("legend", { style: { color: "var(--dsw-alias-label-secondary)", padding: "0 4px", fontSize: "12px" } },
								t("settings.allowedModelsLegend")),
							[...groups].map(([provider, group]) => el("div", { key: provider, style: { display: "grid", gap: "6px" } },
								el("div", { style: { color: "var(--dsw-alias-label-tertiary)", padding: "0 6px", fontSize: "11px", fontWeight: 500 } },
									group.name),
								group.entries.map(renderModel))),
							selected.size === 0
								? el("p", { style: { color: "var(--dsw-alias-label-tertiary)", fontSize: "12px", margin: "0" } }, t("settings.allowedModelsEmpty"))
								: null),
					el("div", {
						style: {
							borderTop: "0.5px solid var(--dsw-alias-border-l2)",
							display: "flex",
							justifyContent: "flex-end",
							alignItems: "center",
							gap: "8px",
							padding: "12px 0 4px"
						}
					},
						el("button", {
							type: "button",
							disabled: !dirty || state.saving,
							onClick: discard,
							style: {
								appearance: "none",
								font: "inherit",
								cursor: "pointer",
								border: "1px solid var(--dsw-alias-border-l2)",
								borderRadius: "8px",
								padding: "5px 14px",
								fontSize: "13px",
								lineHeight: 1.5,
								background: "none",
								color: "var(--dsw-alias-label-secondary)",
								opacity: !dirty || state.saving ? 0.4 : 1
							}
						}, t("settings.discard")),
						el("button", {
							type: "button",
							disabled: blocked,
							onClick: save,
							style: {
								appearance: "none",
								font: "inherit",
								cursor: "pointer",
								border: "1px solid transparent",
								borderRadius: "8px",
								padding: "5px 14px",
								fontSize: "13px",
								lineHeight: 1.5,
								background: "var(--dsw-alias-label-primary)",
								color: "var(--dsw-alias-bg-layer-3)",
								opacity: blocked ? 0.4 : 1
							}
						}, t(state.saving ? "settings.saving" : "settings.save")))) : null);
		}
		/**
		* This plugin's Settings page.
		*
		* DSH 0.3.0-rc.3 removed the Settings → Plugins tab (`settings.plugin.item`)
		* that used to render ModelAllowListRow. A plugin's own page is now a
		* `settings.section` entry, which Settings lists by its `label` and opens;
		* the wrapper puts the card on that page, expanded so the list is visible
		* without a second click.
		*/
		function CronSettingsSection({ t }) {
			return el("div", {
				style: { maxWidth: "720px", display: "flex", flexDirection: "column", gap: "24px", color: "var(--dsw-alias-label-primary)" }
			},
				el("h2", { style: { margin: 0, fontSize: "16px", fontWeight: 500, lineHeight: "24px" } }, t("panel.title")),
				el("ul", { style: { margin: 0, padding: 0, listStyle: "none" } },
					el(ModelAllowListRow, { t, defaultOpen: true })));
		}
		/**
		 * The missed-runs report shown in DSH's session-recovery card.
		 *
		 * The recovery card (`@deepseek-ai/dsh-session-auto-resume`) lives in the
		 * `shell.overlay` list slot and shows the chats a restart interrupted.
		 * Schedules that missed a run while DSH was off are the same kind of
		 * problem, so they belong in that card: this component registers its own
		 * `shell.overlay` entry and, while the core card is on screen, portals
		 * its section into the card's `<section>` element — the person sees one
		 * panel: continued chats, then schedules with a «Запустить» button each
		 * and «Запустить все» at the bottom. When the core card is absent the
		 * same section renders as its own floating card of the same width.
		 *
		 * A job that missed runs while DSH was off has `missed` non-empty; one
		 * that caught up (at startup or by pressing Run) has `catchUpAt` and
		 * shows the way the core card shows a continued chat: title (clicking
		 * opens the chat) plus "Продолжен" / "Продолжается" / "Ошибка".
		 */
		function CronRecoveryOverlay({ t, openChat }) {
			/** The job list as the Host last answered it; null until the first answer. */
			const [jobs, setJobs] = react.useState(null);
			/** Last action error, shown above the buttons. */
			const [error, setError] = react.useState(null);
			/** Busy keys: a job id, `runAll`, or `hide`. */
			const [busy, setBusy] = react.useState({});
			/** The core recovery card's `<section>` when it is on screen. */
			const [host, setHost] = react.useState(null);
			const load = react.useCallback(async () => {
				try {
					const payload = await callHost("GET", JOBS_URL);
					setJobs(Array.isArray(payload?.jobs) ? payload.jobs : []);
					setError(null);
				} catch (err) {
					// Leave the previous list on screen; the panel reports the error
					// itself, this overlay just stops refreshing until the Host answers.
					setError(err.message);
				}
			}, []);
			react.useEffect(() => {
				void load();
				const timer = setInterval(() => void load(), OVERLAY_REFRESH_MS);
				const stopListening = onJobsChanged(() => void load());
				const dom = typeof window !== "undefined" && typeof document !== "undefined"
					&& typeof window.addEventListener === "function"
					&& typeof document.addEventListener === "function";
				const onVisible = () => {
					if (document.visibilityState === "visible") void load();
				};
				if (dom) {
					window.addEventListener("focus", onVisible);
					document.addEventListener("visibilitychange", onVisible);
				}
				return () => {
					clearInterval(timer);
					stopListening();
					if (dom) {
						window.removeEventListener("focus", onVisible);
						document.removeEventListener("visibilitychange", onVisible);
					}
				};
			}, [load]);
			react.useEffect(() => {
				if (typeof document === "undefined" || typeof MutationObserver === "undefined") return undefined;
				/**
				 * The core recovery card's `<section>`, if DSH has it on screen.
				 * List-slot entries are wrapped in `[data-slot-item][data-plugin]`
				 * anchors; the core card renders one `<section>` inside its anchor.
				 */
				const locate = () => {
					const overlay = document.querySelector("[data-shell-overlay]");
					if (overlay === null) return null;
					for (const anchor of overlay.querySelectorAll("[data-slot-item]")) {
						const plugin = anchor.getAttribute("data-plugin") ?? "";
						if (!plugin.includes(RECOVERY_MODULE)) continue;
						const section = anchor.querySelector("section");
						if (section !== null) return section;
					}
					return null;
				};
				const sync = () => setHost((current) => {
					const next = locate();
					return next === current ? current : next;
				});
				sync();
				const root = document.querySelector("[data-shell-overlay]") ?? document.body;
				if (root === null) return undefined;
				const observer = new MutationObserver(sync);
				observer.observe(root, { childList: true, subtree: true });
				return () => observer.disconnect();
			}, []);
			const active = jobs ?? [];
			// A job that caught up is shown as resumed; one that has not is pending
			// with a Run button. Disabled schedules never run, so they never show.
			const recovered = active.filter((job) => job.enabled === true && typeof job.catchUpAt === "number");
			const pending = active.filter((job) => job.enabled === true
				&& typeof job.catchUpAt !== "number"
				&& Array.isArray(job.missed) && job.missed.length > 0);
			if (jobs === null || (recovered.length === 0 && pending.length === 0)) return null;
			const setBusyKey = (key, value) => setBusy((current) => {
				const next = { ...current };
				if (value) next[key] = true;
				else delete next[key];
				return next;
			});
			const runJob = async (jobId) => {
				setBusyKey(jobId, true);
				setError(null);
				try {
					await callHost("POST", `${JOBS_URL}/${encodeURIComponent(jobId)}/run`);
				} catch (err) {
					setError(err.message);
				} finally {
					setBusyKey(jobId, false);
					await load();
				}
			};
			const runAll = async () => {
				const ids = pending.map((job) => job.id);
				if (ids.length === 0) return;
				setError(null);
				setBusy((current) => {
					const next = { ...current, runAll: true, hide: true };
					for (const id of ids) next[id] = true;
					return next;
				});
				for (const id of ids) {
					try {
						await callHost("POST", `${JOBS_URL}/${encodeURIComponent(id)}/run`);
					} catch (err) {
						setError(err.message);
					} finally {
						setBusyKey(id, false);
					}
				}
				setBusyKey("runAll", false);
				setBusyKey("hide", false);
				await load();
			};
			const hide = async () => {
				setBusyKey("hide", true);
				setError(null);
				try {
					await callHost("POST", `${JOBS_URL}?action=dismiss-recovery`, {});
				} catch (err) {
					setError(err.message);
				} finally {
					setBusyKey("hide", false);
					await load();
				}
			};
			const rowStyle = { display: "flex", alignItems: "center", gap: "8px", minHeight: "24px" };
			const titleStyle = { minWidth: 0, flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" };
			const statusStyle = { flex: "none", color: "var(--dsw-alias-label-secondary)" };
			/** StateDot state and label for a recovered job, mirroring the core card. */
			const statusOf = (job) => {
				if (job.lastStatus === "succeeded") return { state: "done", key: "overlay.resumed" };
				if (job.lastStatus === "failed") return { state: "error", key: "overlay.failed" };
				if (job.lastStatus === "skipped") return { state: "idle", key: "overlay.skipped" };
				if (job.lastStatus === "started") return { state: "ongoing", key: "overlay.resuming" };
				return { state: "idle", key: "overlay.queued" };
			};
			const recoveredRows = recovered.map((job) => {
				const status = statusOf(job);
				const chat = typeof job.lastSessionId === "string" ? job.lastSessionId : null;
				const at = typeof job.catchUpAt === "number" ? formatAt(job.catchUpAt, job.timeZone) : null;
				return el("li", { key: `recovered-${job.id}` },
					el("div", { style: rowStyle },
						el(primitives.StateDot, { state: status.state }),
						chat === null
							? el("span", { style: titleStyle, title: job.name }, job.name)
							: el("button", {
								type: "button",
								onClick: () => void openChat(chat),
								title: at === null ? fill(t("overlay.openChat"), { name: job.name }) : `${fill(t("overlay.openChat"), { name: job.name })} · ${at}`,
								style: {
									...titleStyle,
									appearance: "none",
									background: "none",
									border: 0,
									padding: 0,
									font: "inherit",
									color: "inherit",
									textAlign: "left",
									cursor: "pointer"
								}
							}, job.name),
						el("span", {
							style: {
								...statusStyle,
								...(status.state === "error" ? { color: "var(--dsw-alias-state-error-primary)" } : {})
							}
						}, t(status.key))));
			});
			const pendingRows = pending.map((job) => {
				const running = busy[job.id] === true;
				const times = job.missed.slice(-5).map((at) => formatAt(at, job.timeZone)).filter(Boolean).join(", ");
				const missedTitle = fill(t("overlay.missedAt"), { times });
				return el("li", { key: `pending-${job.id}` },
					el("div", { style: rowStyle },
						el(primitives.StateDot, { state: "idle" }),
						el("span", { style: titleStyle, title: `${job.name} · ${missedTitle}` }, job.name),
						el(primitives.Button, {
							type: "button",
							size: "sm",
							disabled: running || busy.runAll === true || busy.hide === true,
							onClick: () => void runJob(job.id),
							title: missedTitle
						}, running ? t("overlay.running") : t("overlay.run"))));
			});
			const body = [
				el("h3", { style: { margin: 0, fontSize: "14px", fontWeight: 500, lineHeight: "22px" } }, t("overlay.heading")),
				el("p", { style: { margin: 0, color: "var(--dsw-alias-label-secondary)" } }, t("overlay.hint")),
				el("ul", {
					style: {
						margin: 0,
						padding: 0,
						listStyle: "none",
						display: "flex",
						flexDirection: "column",
						gap: "4px",
						maxHeight: "232px",
						overflowY: "auto"
					}
				}, ...recoveredRows, ...pendingRows),
				error === null ? null : el("p", { style: { margin: 0, color: "var(--dsw-alias-state-error-primary)" } }, error),
				el("div", { style: { display: "flex", justifyContent: "flex-end", flexWrap: "wrap", gap: "8px" } },
					el(primitives.Button, {
						type: "button",
						size: "sm",
						disabled: busy.hide === true,
						onClick: () => void hide()
					}, t("overlay.hide")),
					pending.length === 0 ? null : el(primitives.Button, {
						type: "button",
						size: "sm",
						variant: "primary",
						disabled: busy.runAll === true || busy.hide === true,
						onClick: () => void runAll()
					}, t("overlay.runAll")))
			];
			const sectionStyle = { display: "flex", flexDirection: "column", gap: "8px", flex: "none" };
			// The core card renders `<section class="…_panel">` with its own
			// children; React keeps its own nodes and leaves this portal's section
			// alone, so putting it inside the card keeps one visually continuous
			// panel (the thin divider matches `.section + .section` in that card).
			if (host !== null) {
				return reactDom.createPortal(el("section", {
					"aria-label": t("overlay.heading"),
					"data-cron-recovery": "1",
					style: { ...sectionStyle, borderTop: "0.5px solid var(--dsw-alias-border-l1)", paddingTop: "16px" }
				}, ...body), host);
			}
			return el("section", {
				"aria-label": t("overlay.heading"),
				"data-cron-recovery": "1",
				style: {
					...sectionStyle,
					position: "absolute",
					top: "calc(var(--dsh-frame-chrome-top, 0px) + 84px)",
					right: "16px",
					zIndex: 900,
					boxSizing: "border-box",
					width: "min(320px, calc(100% - 32px))",
					maxHeight: "calc(100% - var(--dsh-frame-chrome-top, 0px) - 100px)",
					overflow: "hidden",
					borderRadius: "var(--dsw-radius-lg)",
					background: "var(--dsw-alias-bg-layer-2)",
					color: "var(--dsw-alias-label-primary)",
					boxShadow: "var(--dsw-shadow-lv3)",
					fontSize: "13px",
					lineHeight: "20px",
					padding: "16px"
				}
			}, ...body);
		}
		/**
		* Client plugin body: the sidebar row carrying the clock glyph and the main
		* panel with the schedule table.
		* @param ctx - client root context carrying slots, locale, and uiWorkspace.
		*/
		function apply(ctx) {
			const t = ctx.locale.bind(NS);
			/**
			 * Add Russian as a language pack.
			 *
			 * The shell ships only `zh` and `en`, so `locale.preference: ru` would
			 * silently fall back to English until some plugin registers it. Another
			 * plugin may have done that already (`addLanguage` throws on a duplicate
			 * id, and one plugin failing must not take the browser half down), so the
			 * failure is contained. The declared fallback to `en` keeps every other
			 * namespace working: untranslated keys read in English, not as raw ids.
			 */
			ctx.effect(() => {
				try {
					return ctx.locale.addLanguage({ id: "ru", label: "Русский", fallback: "en" });
				} catch {
					return () => {};
				}
			}, "cron-schedule: russian language pack");
			ctx.effect(() => ctx.locale.register(NS, { zh, en, ru }), "cron-schedule: dictionaries");
			// The same id links the sidebar row to the main panel: the sidebar passes
			// this id to layout.selectPanel().
			ctx.effect(() => ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({
				name: "sidebar.panellist",
				id: PANEL_ID,
				order: 70,
				label: () => t("panel.title")
			}, CronGlyph)), "cron-schedule: panel icon");
			ctx.effect(() => ctx.slots.inject("main", () => ctx.slots.register({
				name: "main",
				key: PANEL_ID,
				locale: NS,
				inject: () => ({
					pickDirectory: () => ctx.uiWorkspace.pickDirectory(),
					openChat: (sessionId) => openChat(ctx, sessionId)
				})
			}, CronPanel)), "cron-schedule: panel body");
			// DSH 0.3.0-rc.3 removed the Settings → Plugins tab that consumed
			// `settings.plugin.item`, so the model allow-list moved to this plugin's
			// own Settings page: a `settings.section` entry. Settings lists it by
			// its localized label and opens it by `id`; the id is the namespace the
			// Host serves, the same pairing as before.
			ctx.effect(() => ctx.slots.inject("settings.section", () => ctx.slots.register({
				name: "settings.section",
				id: SETTINGS_NAMESPACE,
				order: 30,
				label: () => t("panel.title"),
				locale: NS
			}, CronSettingsSection)), "cron-schedule: settings section");
			// Missed runs join DSH's session-recovery card (see
			// CronRecoveryOverlay): one overlay entry, portaled into that card when
			// the card is on screen, standalone otherwise.
			ctx.effect(() => ctx.slots.inject("shell.overlay", () => ctx.slots.register({
				name: "shell.overlay",
				id: OVERLAY_ID,
				order: 10,
				locale: NS,
				inject: () => ({ openChat: (sessionId) => openChat(ctx, sessionId) })
			}, CronRecoveryOverlay)), "cron-schedule: recovery overlay");
		}
		//#endregion
		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});
