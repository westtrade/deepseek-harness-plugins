window.__ModuleLoader__.load({
	id: "dsh-bolt-publish",
	factory: (require) => {
		const module = { exports: {} };
		const exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		const react = require("react");
		const el = react.createElement;
		const inject = ["slots"];

		const buttonStyle = {
			height: "28px", border: 0, borderRadius: "24px", padding: "0 8px",
			background: "transparent", color: "var(--dsw-alias-label-secondary)",
			fontSize: "12px", fontWeight: 500, whiteSpace: "nowrap", cursor: "pointer"
		};

		function PublishButtons({ sessionId }) {
			const [bolt, setBolt] = react.useState(null);
			const [busy, setBusy] = react.useState(false);
			const [result, setResult] = react.useState(null);
			react.useEffect(() => {
				let alive = true;
				setBolt(null);
				setResult(null);
				fetch(`/api/bolt-publish/state?sessionId=${encodeURIComponent(sessionId)}`, { cache: "no-store" })
					.then(async (response) => {
						if (!response.ok) throw new Error(`HTTP ${response.status}`);
						return response.json();
					})
					.then((state) => { if (alive) setBolt(state.bolt === true); })
					.catch(() => { if (alive) setBolt(false); });
				return () => { alive = false; };
			}, [sessionId]);
			if (bolt !== true) return null;
			const publish = async (deploy) => {
				setBusy(true);
				setResult(null);
				try {
					const response = await fetch("/api/bolt-publish/publish", {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify({ sessionId, deploy })
					});
					const data = await response.json();
					if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
					setResult({ error: false, text: data.changed === false ? "Нет изменений" : `Готово: ${data.message}` });
				} catch (error) {
					setResult({ error: true, text: error.message });
				} finally {
					setBusy(false);
				}
			};
			const button = (deploy, label, title) => el("button", {
				type: "button",
				style: { ...buttonStyle, cursor: busy ? "wait" : "pointer", opacity: busy ? 0.45 : 1 },
				disabled: busy, title, "aria-label": title,
				onClick: () => publish(deploy), children: label
			});
			return el("span", { style: { display: "inline-flex", alignItems: "center", gap: "2px" } }, [
				button(false, busy ? "Публикуем…" : "Коммит/пуш", "Агент даст название; скрипт сделает коммит и push"),
				button(true, "+ выкатить", "Агент даст название; скрипт сделает коммит, push и make deploy"),
				result && el("span", {
					role: "status", title: result.text,
					style: { maxWidth: "220px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: "11px", color: result.error ? "var(--dsw-alias-status-error)" : "var(--dsw-alias-label-secondary)" }
				}, result.text)
			]);
		}

		function apply(ctx) {
			ctx.effect(() => ctx.slots.inject("conversation.input.left", () => ctx.slots.register({
				name: "conversation.input.left", id: "bolt-publish", order: 20
			}, PublishButtons)), "bolt-publish: composer actions");
		}

		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});
