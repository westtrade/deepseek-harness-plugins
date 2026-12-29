/**
 * The scheduler: arms one timer for the soonest due job, runs it, records the
 * outcome, and re-arms.
 *
 * A single timer is used rather than one per job because the tick recomputes
 * the next due instant from the wall clock on every wake. Delays are clamped to
 * the largest value Node timers represent (~24.8 days) and re-derived on every
 * wake, so a job scheduled months ahead still fires and a system clock jump
 * cannot strand the loop.
 *
 * @module dsh-cron-schedule/scheduler
 */

// Forward this module's `?rev` cache-buster to the sibling import (see index.js).
const REV = new URL(import.meta.url).search;
const { appendRun, reconcileMissed, withNextRun } = await import('./store.js' + REV);

/** Largest delay `setTimeout` represents without clamping. */
export const MAX_TIMER_DELAY_MS = 2147483647;

/** How long to wait for a run to report its session before giving up. */
const RUN_TIMEOUT_MS = 120000;

/**
 * Outcome of one run attempt.
 *
 * `skipped` is the third outcome and a deliberate one: the gate found no work,
 * so no model was started. It is neither a success (nothing ran) nor a failure
 * (nothing broke), and the panel shows it as its own state.
 */
export class RunOutcome {
	/**
	 * @param status - `succeeded`, `skipped`, or `failed`.
	 * @param sessionId - the chat created for the run, when it got that far.
	 * @param error - failure text, when it failed.
	 */
	constructor(status, sessionId, error) {
		this.status = status;
		this.sessionId = sessionId;
		this.error = error;
	}
}

/**
 * Create the scheduler bound to one store and one run function.
 *
 * @param options - `store`, `run(job, signal)` (the chat starter), `logger`,
 *   `now` (clock seam), `onChange` (called after any stored mutation),
 *   `precheck(job)` (optional gate: resolves to `{ run, status, message }`
 *   before the model is started), and `setTimer`/`clearTimer` seams for tests.
 * @returns the scheduler handle.
 */
export function createScheduler(options) {
	const store = options.store;
	const run = options.run;
	const logger = options.logger;
	const now = options.now ?? (() => Date.now());
	const onChange = options.onChange ?? (() => {});
	const setTimer = options.setTimer ?? ((callback, delay) => setTimeout(callback, delay));
	const clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle));
	const precheck = options.precheck ?? (() => ({ run: true }));
	let timer;
	let stopped = false;
	let running = false;
	/** Jobs currently being launched, so a slow run cannot double-start. */
	const inFlight = new Set();
	const abort = new AbortController();

	/** The soonest due instant across enabled jobs. */
	function soonestDue() {
		let soonest;
		for (const job of store.list()) {
			if (job.enabled !== true || job.nextRunAt === undefined) continue;
			if (soonest === undefined || job.nextRunAt < soonest) soonest = job.nextRunAt;
		}
		return soonest;
	}

	/** Arm the single timer for the next due job. */
	function arm() {
		if (timer !== undefined) {
			clearTimer(timer);
			timer = undefined;
		}
		if (stopped) return;
		const due = soonestDue();
		if (due === undefined) return;
		const delay = Math.min(Math.max(due - now(), 0), MAX_TIMER_DELAY_MS);
		timer = setTimer(() => {
			timer = undefined;
			void tick();
		}, delay);
		if (typeof timer?.unref === 'function') timer.unref();
	}

	/**
	 * Launch one job: mark it started, run it, and record the outcome.
	 *
	 * @param id - job id.
	 * @param at - the due instant being served.
	 * @param recovery - true when this launch answers missed runs (an
	 *   automatic catch-up at startup or a person pressing Run on the
	 *   missed-runs notice), which is what puts the job into the recovery
	 *   report with `catchUpAt`. Any ordinary run clears that marker: the
	 *   report is about the catch-up, and once the schedule fires again the
	 *   catch-up has been superseded.
	 */
	async function launch(id, at, recovery = false) {
		if (inFlight.has(id)) return;
		inFlight.add(id);
		const startedAt = now();
		await store.update(id, (job) => ({
			...job,
			/* eslint-disable-next-line no-undefined -- clearing a previous recovery marker */
			catchUpAt: recovery ? startedAt : undefined,
			lastRunAt: startedAt,
			lastStatus: 'started',
			runs: appendRun(job.runs, { at: startedAt, status: 'started' })
		}));
		onChange();
		const job = store.get(id);
		if (job === undefined) {
			inFlight.delete(id);
			return;
		}
		/**
		 * Gate the iteration before the model is touched.
		 *
		 * A bot that drains one kanban column has nothing to do most of the time;
		 * starting a chat anyway costs tokens and leaves a "нечего делать" turn in
		 * the transcript. `skip` is a normal, quiet outcome — recorded so the panel
		 * can say "ran by timer at 14:00, no tasks, so no LLM run" — while a broken
		 * configuration (`fatal`) is reported as a failure, because a job that
		 * silently never runs again is the one thing a person cannot discover.
		 */
		let verdict = { run: true };
		try {
			verdict = await precheck(job);
		} catch (error) {
			verdict = { run: false, status: 'fatal', message: String(error?.message ?? error) };
		}
		if (verdict?.run !== true) {
			const skipped = verdict?.status === 'skip';
			const message = typeof verdict?.message === 'string' ? verdict.message : 'the run was skipped';
			await store.update(id, (current) => ({
				...current,
				lastStatus: skipped ? 'skipped' : 'failed',
				/* eslint-disable-next-line no-undefined -- clearing a previous error */
				lastError: skipped ? undefined : message,
				...(skipped ? { lastNote: message } : {}),
				runs: appendRun(current.runs, skipped
					? { at: now(), status: 'skipped', reason: message }
					: { at: now(), status: 'failed', error: message })
			}));
			if (skipped) logger?.info?.(`cron-schedule: job "${job.name}" skipped: ${message}`);
			else logger?.warn?.(`cron-schedule: job "${job.name}" cannot run: ${message}`);
			await store.update(id, (current) => withNextRun(current, Math.max(at, current.lastRunAt ?? at)));
			inFlight.delete(id);
			onChange();
			return;
		}
		const timeout = new AbortController();
		const timerHandle = setTimeout(() => timeout.abort(new Error('run timed out')), RUN_TIMEOUT_MS);
		try {
			const result = await run(job, { signal: abort.signal, timeoutSignal: timeout.signal, now: startedAt });
			await store.update(id, (current) => ({
				...current,
				lastStatus: 'succeeded',
				lastSessionId: result?.sessionId,
				lastError: undefined,
				/* eslint-disable-next-line no-undefined -- a real run clears the skip note */
				lastNote: undefined,
				// Remember where the setup brief landed, and which version of it, so
				// the next run on the same chat can skip it (and an edited brief is
				// re-delivered instead of being silently ignored).
				...(typeof result?.briefSessionId === 'string' ? { briefSessionId: result.briefSessionId } : {}),
				...(typeof result?.briefHash === 'string' ? { briefHash: result.briefHash } : {}),
				// A job that just created its chat remembers it, so the next run
				// continues the same conversation. A job with `alwaysNewChat`, or
				// one that already had a chat, reports `bindable: false` and keeps
				// whatever it had.
				...(result?.bindable === true && typeof result.sessionId === 'string' ? { sessionId: result.sessionId } : {}),
				runs: appendRun(current.runs, { at: now(), status: 'succeeded', sessionId: result?.sessionId })
			}));
			logger?.info?.(`cron-schedule: job "${job.name}" ${result?.created === false ? 'posted into' : 'started'} session ${result?.sessionId ?? '(unknown)'}`);
		} catch (error) {
			const message = String(error?.message ?? error);
			await store.update(id, (current) => ({
				...current,
				lastStatus: 'failed',
				lastError: message,
				runs: appendRun(current.runs, { at: now(), status: 'failed', error: message })
			}));
			logger?.warn?.(`cron-schedule: job "${job.name}" failed: ${message}`);
		} finally {
			clearTimeout(timerHandle);
			inFlight.delete(id);
		}
		// Roll the served job forward from the instant it was due, not from the
		// wall clock, so an hourly job whose run took two minutes keeps its phase.
		await store.update(id, (current) => withNextRun(current, Math.max(at, current.lastRunAt ?? at)));
		onChange();
	}

	/** One scheduler tick: serve everything due now, then re-arm. */
	async function tick() {
		if (stopped || running) return;
		running = true;
		try {
			const nowMs = now();
			const due = store.list().filter((job) => job.enabled === true && job.nextRunAt !== undefined && job.nextRunAt <= nowMs);
			for (const job of due) await launch(job.id, job.nextRunAt);
		} catch (error) {
			logger?.warn?.(`cron-schedule: tick failed: ${String(error?.message ?? error)}`);
		} finally {
			running = false;
			arm();
		}
	}

	return {
		/**
		 * Recompute every job's next run and deal with whatever came due while
		 * the host was down.
		 *
		 * A job with `autoCatchUp` replays the FIRST missed occurrence once, now,
		 * and clears the list — the person who ticked the box asked for the task
		 * to be caught up after a restart. Every other job keeps its missed times
		 * for the panel to show with Run/Dismiss buttons, which is the default
		 * "only with the user's permission" behaviour.
		 *
		 * @returns the per-job actions taken, for logging.
		 */
		async start() {
			stopped = false;
			const nowMs = now();
			/** Jobs to replay once the whole list has been reconciled. */
			const catchUp = [];
			for (const job of store.list()) {
				// reconcileMissed owns the roll-forward: it reads the recorded due
				// time first (that is how downtime is detected) and only then moves
				// nextRunAt past `now`. Calling withNextRun first would erase the
				// evidence and silently drop every missed run.
				const reconciled = reconcileMissed(job, nowMs);
				if (reconciled.autoCatchUp === true && (reconciled.missed ?? []).length > 0) {
					catchUp.push({ id: job.id, name: job.name, count: reconciled.missed.length });
					// Clearing the list is what stops the banner appearing for a job
					// that has already been caught up.
					await store.update(job.id, () => ({ ...reconciled, missed: [] }));
					continue;
				}
				// A fresh start begins a new recovery window: whatever the previous
				// process resumed is no longer "being continued".
				await store.update(job.id, () => ({
					...reconciled,
					/* eslint-disable-next-line no-undefined -- clearing a previous recovery marker */
					catchUpAt: undefined
				}));
			}
			onChange();
			arm();
			// Launch after the loop so a slow first run cannot delay the timers of
			// the remaining jobs.
			for (const entry of catchUp) {
				logger?.info?.(`cron-schedule: catching up "${entry.name}" after downtime (${entry.count} missed run(s))`);
				await launch(entry.id, nowMs, true);
			}
		},
		/** Stop the timer and wait for in-flight runs to settle. */
		async stop() {
			stopped = true;
			abort.abort(new Error('scheduler stopped'));
			if (timer !== undefined) {
				clearTimer(timer);
				timer = undefined;
			}
		},
		/** Recompute the next run for one job (after a schedule edit or toggle). */
		async reschedule(id, from) {
			await store.update(id, (job) => withNextRun(job, from ?? now()));
			onChange();
			arm();
		},
		/**
		 * Run one job right now, out of band (the GUI's "run now" button).
		 *
		 * Pressing Run on a missed-runs banner is the person answering that
		 * banner, so the acknowledgement is cleared here and not left to the run
		 * itself: the banner has to disappear even when the gate then finds no
		 * work and the run is recorded as `skipped`, and a successful run must
		 * not leave it behind either. Leaving it to `launch` did exactly that —
		 * every press ran the task and the "runs were missed" notice stayed.
		 */
		async runNow(id) {
			const job = store.get(id);
			if (job === undefined) return false;
			const wasMissed = (job.missed ?? []).length > 0;
			if (wasMissed) {
				await store.update(id, (current) => ({ ...current, missed: [] }));
			}
			// A manual press that answers missed runs is a recovery too, so the
			// job joins the same "Продолжен" report as an automatic catch-up.
			await launch(id, now(), wasMissed);
			return true;
		},
		/** Drop a job's recorded missed occurrences without running them. */
		async dismissMissed(id) {
			await store.update(id, (job) => ({ ...job, missed: [] }));
			onChange();
		},
		/**
		 * Hide the whole recovery report: drop every job's missed occurrences
		 * and clear the `catchUpAt` markers, without running anything.
		 */
		async dismissRecovery() {
			for (const job of store.list()) {
				if ((job.missed ?? []).length === 0 && job.catchUpAt === undefined) continue;
				await store.update(job.id, (current) => ({
					...current,
					missed: [],
					/* eslint-disable-next-line no-undefined -- closing the recovery report */
					catchUpAt: undefined
				}));
			}
			onChange();
		},
		/** Re-arm after an external mutation (create/delete/toggle). */
		rearm: arm
	};
}
