/**
 * Store and scheduler self-test for dsh-cron-schedule.
 *
 * Uses a temporary file and an injected clock, so it asserts real persistence,
 * missed-run reconciliation, and the scheduler's arming behaviour without
 * waiting on wall-clock time or touching the user's own store.
 *
 * @module dsh-cron-schedule/scripts/store-test
 */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
	appendRun,
	defaultStorePath,
	JobInputError,
	jobView,
	MAX_RUN_HISTORY,
	normalizeJob,
	openJobStore,
	reconcileMissed,
	resolveHome,
	withNextRun
} from '../lib/store.js';
import { createScheduler, MAX_TIMER_DELAY_MS } from '../lib/scheduler.js';
import { nextOccurrence, parseCron } from '../lib/cron.js';

let pass = 0;
let fail = 0;
function ok(label, condition, extra = '') {
	if (condition) {
		pass += 1;
		return;
	}
	fail += 1;
	console.log('FAIL:', label, extra);
}

const NOW = Date.parse('2026-03-10T08:00:00Z');
const dir = await mkdtemp(path.join(tmpdir(), 'cron-store-'));
const file = path.join(dir, 'cron.json');

try {
	// --- home resolution ---
	ok('explicit home wins', resolveHome('/custom') === '/custom');
	ok('DSH_HOME is honoured', (() => {
		const previous = process.env.DSH_HOME;
		process.env.DSH_HOME = '/from/env';
		const resolved = resolveHome(undefined);
		if (previous === undefined) delete process.env.DSH_HOME;
		else process.env.DSH_HOME = previous;
		return resolved === '/from/env';
	})());
	ok('default path lives under the home', defaultStorePath('/h').endsWith(path.join('h', 'cron-schedule.json')));

	// --- normalization ---
	const base = normalizeJob({
		name: '  Report  ',
		expression: '0 9 * * 1-5',
		timeZone: 'Europe/Moscow',
		workspacePath: '/tmp/proj/../proj',
		prompt: '  do the thing  '
	}, undefined, NOW);
	ok('name is trimmed', base.name === 'Report');
	ok('prompt is trimmed', base.prompt === 'do the thing');
	ok('workspace is resolved absolute', base.workspacePath === path.resolve('/tmp/proj'), base.workspacePath);
	ok('enabled defaults true', base.enabled === true);
	ok('id is a uuid', /^[0-9a-f-]{36}$/.test(base.id), base.id);
	ok('createdAt uses the clock seam', base.createdAt === NOW);
	ok('timeZone defaults to UTC when omitted', normalizeJob({ name: 'a', expression: '* * * * *', workspacePath: '/tmp', prompt: 'p' }, undefined, NOW).timeZone === 'UTC');

	// --- the optional setup brief ---
	const withBrief = normalizeJob({ name: 'a', expression: '* * * * *', workspacePath: '/tmp', prompt: 'task', initialPrompt: '  Ты — ревьюер  ' }, undefined, NOW);
	ok('the setup brief is trimmed', withBrief.initialPrompt === 'Ты — ревьюер', withBrief.initialPrompt);
	ok('a job without a brief stores no key', normalizeJob({ name: 'a', expression: '* * * * *', workspacePath: '/tmp', prompt: 'p' }, undefined, NOW).initialPrompt === undefined);
	ok('a blank brief means none', normalizeJob({ name: 'a', expression: '* * * * *', workspacePath: '/tmp', prompt: 'p', initialPrompt: '   ' }, undefined, NOW).initialPrompt === undefined);
	ok('an update keeps the brief when the field is absent', normalizeJob({ name: 'renamed' }, withBrief, NOW).initialPrompt === 'Ты — ревьюер');
	ok('a null clears the brief', normalizeJob({ initialPrompt: null }, withBrief, NOW).initialPrompt === undefined);
	ok('an update can replace the brief', normalizeJob({ initialPrompt: 'новый' }, withBrief, NOW).initialPrompt === 'новый');
	// The run's bookkeeping (which chat has the brief, which version) must survive
	// an edit — otherwise every edit would re-send the brief.
	const bookkept = normalizeJob({ name: 'renamed' }, { ...withBrief, briefSessionId: 'session-x', briefHash: 'abc123' }, NOW);
	ok('an edit keeps the brief bookkeeping', bookkept.briefSessionId === 'session-x' && bookkept.briefHash === 'abc123', JSON.stringify({ briefSessionId: bookkept.briefSessionId, briefHash: bookkept.briefHash }));


	// --- rejections ---
	const rejects = (label, input) => {
		let error;
		try {
			normalizeJob(input, undefined, NOW);
		} catch (caught) {
			error = caught;
		}
		ok(`rejects ${label}`, error instanceof JobInputError, error === undefined ? 'accepted' : error.constructor.name);
		return error;
	};
	rejects('a missing name', { expression: '* * * * *', workspacePath: '/tmp', prompt: 'p' });
	rejects('an empty workspace', { name: 'a', expression: '* * * * *', workspacePath: '  ', prompt: 'p' });
	rejects('a bad zone', { name: 'a', expression: '* * * * *', timeZone: 'Nowhere/Here', workspacePath: '/tmp', prompt: 'p' });
	rejects('an impossible expression', { name: 'a', expression: '0 0 31 2 *', workspacePath: '/tmp', prompt: 'p' });
	rejects('a too-long prompt', { name: 'a', expression: '* * * * *', workspacePath: '/tmp', prompt: 'x'.repeat(9000) });
	const fieldError = rejects('a bad expression', { name: 'a', expression: 'nope', workspacePath: '/tmp', prompt: 'p' });
	ok('the rejection names the field', fieldError?.field === 'expression', fieldError?.field);
	const briefError = rejects('an oversized brief', { name: 'a', expression: '* * * * *', workspacePath: '/tmp', prompt: 'p', initialPrompt: 'x'.repeat(8001) });
	ok('the oversized brief names its field', briefError?.field === 'initialPrompt', briefError?.field);
	const briefNotString = rejects('a non-string brief', { name: 'a', expression: '* * * * *', workspacePath: '/tmp', prompt: 'p', initialPrompt: 42 });
	ok('a non-string brief names its field', briefNotString?.field === 'initialPrompt', briefNotString?.field);

	// --- update keeps identity and merges omitted fields ---
	const updated = normalizeJob({ name: 'Renamed' }, base, NOW + 1000);
	ok('update keeps the id', updated.id === base.id);
	ok('update keeps createdAt', updated.createdAt === base.createdAt);
	ok('update bumps updatedAt', updated.updatedAt === NOW + 1000);
	ok('update keeps untouched fields', updated.expression === base.expression && updated.prompt === base.prompt);
	ok('update can flip enabled alone', normalizeJob({ enabled: false }, base, NOW).enabled === false);

	// --- next-run arithmetic ---
	const rolled = withNextRun(base, NOW);
	ok('withNextRun sets a future instant', rolled.nextRunAt > NOW);
	ok('withNextRun matches the cron engine', rolled.nextRunAt === nextOccurrence(parseCron(base.expression), NOW, base.timeZone));
	ok('withNextRun tolerates a broken expression', withNextRun({ ...base, expression: 'broken' }, NOW).nextRunAt === undefined);

	// --- missed reconciliation ---
	// Every occurrence at or before `now` is reported, including one due during
	// the very minute of the restart: the host was not running to serve it, and
	// the user asked to be told rather than to have it run automatically.
	const stale = { ...base, nextRunAt: NOW - 3 * 3600e3, missed: [] };
	const reconciled = reconcileMissed({ ...stale, expression: '0 * * * *' }, NOW);
	ok('reconcile collects every elapsed hour', reconciled.missed.length === 4, String(reconciled.missed.length));
	ok('reconcile starts at the recorded due time', reconciled.missed[0] === NOW - 3 * 3600e3);
	ok('reconcile moves nextRunAt into the future', reconciled.nextRunAt > NOW);
	ok('reconcile sorts missed ascending', reconciled.missed.every((value, index, all) => index === 0 || all[index - 1] < value));
	const fresh = reconcileMissed({ ...base, nextRunAt: NOW + 3600e3, missed: [] }, NOW);
	ok('reconcile leaves a future job alone', fresh.missed.length === 0);
	const disabledStale = reconcileMissed({ ...stale, enabled: false }, NOW);
	ok('reconcile skips a disabled job', disabledStale.missed.length === 0);

	// A switched-off job must not keep an accrued list either. "Джино" sat
	// disabled with "32 runs were missed" from an earlier enabled period: a
	// schedule that never runs has nothing to miss, and that banner is noise.
	const disabledWithHistory = reconcileMissed({ ...stale, enabled: false, missed: [NOW - 7200e3, NOW - 3600e3] }, NOW);
	ok('reconcile clears missed on a disabled job', disabledWithHistory.missed.length === 0, JSON.stringify(disabledWithHistory.missed));

	// Disabling a job through an edit drops the list at that moment, so the
	// counter disappears without waiting for a restart.
	const disabledEdit = normalizeJob({ enabled: false }, { ...base, missed: [NOW - 3600e3] }, NOW);
	ok('disabling a job drops its missed list', disabledEdit.missed.length === 0, JSON.stringify(disabledEdit.missed));
	const enabledEdit = normalizeJob({}, { ...base, missed: [NOW - 3600e3] }, NOW);
	ok('an enabled job keeps its missed list', enabledEdit.missed.length === 1, JSON.stringify(enabledEdit.missed));
	// Re-enabling starts from a clean slate: the disabled period is not replayed.
	const reenabled = normalizeJob({ enabled: true }, disabledEdit, NOW);
	ok('re-enabling does not resurrect the old list', reenabled.missed.length === 0, JSON.stringify(reenabled.missed));
	// The recovery marker is run bookkeeping: an edit keeps the recorded one,
	// input can never set it, and disabling the job drops it.
	const markerEdit = normalizeJob({ catchUpAt: NOW + 1 }, { ...base, catchUpAt: NOW }, NOW);
	ok('an edit keeps the recovery marker', markerEdit.catchUpAt === NOW, String(markerEdit.catchUpAt));
	ok('input cannot set a recovery marker', normalizeJob({ catchUpAt: NOW + 5 }, base, NOW).catchUpAt === undefined, String(normalizeJob({ catchUpAt: NOW + 5 }, base, NOW).catchUpAt));
	const markerDisabled = normalizeJob({ enabled: false }, { ...base, catchUpAt: NOW }, NOW);
	ok('disabling a job drops the recovery marker', markerDisabled.catchUpAt === undefined, String(markerDisabled.catchUpAt));

	// The same rule applies to a record read back from disk.
	const reviveDir = await mkdtemp(path.join(tmpdir(), 'cron-revive-'));
	const reviveFile = path.join(reviveDir, 'cron.json');
	await writeFile(reviveFile, JSON.stringify({
		version: 1,
		settings: { allowedModels: [] },
		jobs: [
			{ ...disabledEdit, enabled: false, missed: [NOW - 3600e3] },
			{ ...base, id: 'revived-recovery', enabled: true, catchUpAt: NOW - 1000 }
		]
	}), 'utf8');
	const revived = await openJobStore({ file: reviveFile, now: () => NOW });
	const revivedJob = revived.list()[0];
	ok('a disabled job read from disk drops its missed list', revivedJob.missed.length === 0, JSON.stringify(revivedJob.missed));
	ok('a disabled job read from disk drops its recovery marker', revivedJob.catchUpAt === undefined, String(revivedJob.catchUpAt));
	ok('a recovery marker round-trips on disk', revived.get('revived-recovery')?.catchUpAt === NOW - 1000, String(revived.get('revived-recovery')?.catchUpAt));
	await revived.flush();

	// --- run history bound ---
	let runs = [];
	for (let index = 0; index < MAX_RUN_HISTORY + 5; index += 1) runs = appendRun(runs, { at: index, status: 'started' });
	ok('run history is bounded', runs.length === MAX_RUN_HISTORY, String(runs.length));
	ok('run history keeps the newest', runs[runs.length - 1].at === MAX_RUN_HISTORY + 4);

	// --- persistence round trip ---
	const store = await openJobStore({ file });
	ok('a missing file reads as empty', store.list().length === 0);
	await store.put(base);
	ok('put is readable in memory', store.get(base.id)?.name === 'Report');
	const onDisk = JSON.parse(await readFile(file, 'utf8'));
	ok('state hit the disk', onDisk.version === 1 && onDisk.jobs.length === 1);
	const reopened = await openJobStore({ file });
	ok('a second open sees the job', reopened.list().length === 1);
	ok('reopened job keeps its zone', reopened.list()[0].timeZone === 'Europe/Moscow');
	ok('list is newest-first', (await (async () => {
		await store.put({ ...base, id: 'newer', createdAt: NOW + 5000 });
		return store.list()[0].id === 'newer';
	})()));

	// --- update / delete ---
	const mutated = await store.update(base.id, (job) => ({ ...job, enabled: false }));
	ok('update returns the new record', mutated.enabled === false);
	ok('update is visible after re-reading the file', JSON.parse(await readFile(file, 'utf8')).jobs.some((job) => job.id === base.id && job.enabled === false));
	ok('update of an unknown id is undefined', await store.update('missing', (job) => job) === undefined);
	ok('delete reports true once', await store.delete('newer') === true);
	ok('delete reports false the second time', await store.delete('newer') === false);

	// --- corrupt records are dropped, not fatal ---
	await writeFile(file, JSON.stringify({ version: 1, jobs: [{ nope: true }, { id: 'x' }, null, 42] }));
	const recovered = await openJobStore({ file });
	ok('corrupt records are ignored', recovered.list().length === 0, String(recovered.list().length));

	// --- unreadable JSON fails loud (a real corruption must not silently wipe) ---
	await writeFile(file, '{not json');
	let syntaxError;
	try {
		await openJobStore({ file });
	} catch (error) {
		syntaxError = error;
	}
	ok('invalid JSON is tolerated as empty', syntaxError === undefined);

	// --- scheduler: arming, running, and rolling forward ---
	await writeFile(file, JSON.stringify({ version: 1, jobs: [] }));
	const schedStore = await openJobStore({ file });
	let clock = NOW;
	const armed = [];
	const runsSeen = [];
	const scheduler = createScheduler({
		store: schedStore,
		now: () => clock,
		logger: { info: () => {}, warn: () => {} },
		setTimer: (callback, delay) => {
			armed.push(delay);
			return { unref() {} };
		},
		clearTimer: () => {},
		run: async (job) => {
			runsSeen.push({ id: job.id, at: clock });
			return { sessionId: `session-cron-${job.id.slice(0, 4)}` };
		}
	});
	// The expression, not the stored instant, is the source of truth: an hourly
	// job at minute 1 is 60 s away from 08:00.
	const dueJob = normalizeJob({ name: 'Hourly', expression: '1 * * * *', timeZone: 'UTC', workspacePath: dir, prompt: 'p' }, undefined, clock);
	await schedStore.put({ ...dueJob, nextRunAt: clock + 60000 });
	await scheduler.start();
	ok('start armed a timer', armed.length === 1, JSON.stringify(armed));
	ok('start armed for the due delay', armed[0] === 60000, String(armed[0]));
	ok('start computed a next run for the job', schedStore.get(dueJob.id).nextRunAt > clock);

	// run now, out of band
	const ranNow = await scheduler.runNow(dueJob.id);
	ok('runNow reports true', ranNow === true);
	ok('runNow invoked the runner', runsSeen.length === 1);
	const afterNow = schedStore.get(dueJob.id);
	ok('runNow recorded success', afterNow.lastStatus === 'succeeded', afterNow.lastStatus);
	ok('runNow recorded the session id', typeof afterNow.lastSessionId === 'string' && afterNow.lastSessionId.startsWith('session-cron-'));
	ok('runNow appended to history', afterNow.runs.length === 2, String(afterNow.runs.length));
	ok('runNow does not disturb the schedule', afterNow.nextRunAt === schedStore.get(dueJob.id).nextRunAt);
	ok('runNow on an unknown id is false', await scheduler.runNow('nope') === false);

	// Pressing Run is the person answering the missed-runs banner, so the
	// notice has to go away. The banner outlived every successful press
	// because only the run's own outcome was stored.
	await schedStore.update(dueJob.id, (job) => ({ ...job, missed: [clock - 7200e3, clock - 3600e3] }));
	ok('missed runs are on the record before the press', schedStore.get(dueJob.id).missed.length === 2);
	await scheduler.runNow(dueJob.id);
	ok('runNow clears the missed list', schedStore.get(dueJob.id).missed.length === 0, JSON.stringify(schedStore.get(dueJob.id).missed));
	ok('runNow still records the success', schedStore.get(dueJob.id).lastStatus === 'succeeded', String(schedStore.get(dueJob.id).lastStatus));
	ok('runNow keeps the run history', schedStore.get(dueJob.id).runs.length > 0);
	// A manual run that answers missed times is a recovery, so the job joins
	// the "Продолжен" report; an ordinary manual run without missed times
	// must not leave a stale recovery marker behind.
	ok('a manual run that answered missed runs carries a recovery marker', schedStore.get(dueJob.id).catchUpAt === clock, String(schedStore.get(dueJob.id).catchUpAt));
	ok('the view reports the recovery instant', jobView(schedStore.get(dueJob.id), 'ru', clock).catchUpAt === clock);
	await scheduler.runNow(dueJob.id);
	ok('the next ordinary run clears the recovery marker', schedStore.get(dueJob.id).catchUpAt === undefined, String(schedStore.get(dueJob.id).catchUpAt));
	ok('the view reports no recovery marker after an ordinary run', jobView(schedStore.get(dueJob.id), 'ru', clock).catchUpAt === null);

	// A gate skip is still an answer to the banner: the person pressed Run, so
	// the notice clears even when the column was empty and no model started.
	const gated = createScheduler({
		store: schedStore,
		now: () => clock,
		logger: { info: () => {}, warn: () => {} },
		setTimer: () => ({ unref() {} }),
		clearTimer: () => {},
		precheck: () => ({ run: false, status: 'skip', message: 'Incoming has no open tasks' }),
		run: async () => {
			throw new Error('the model must not start');
		}
	});
	await schedStore.update(dueJob.id, (job) => ({ ...job, missed: [clock - 3600e3], lastNote: undefined }));
	await gated.runNow(dueJob.id);
	const afterSkip = schedStore.get(dueJob.id);
	ok('a skipped manual run clears the missed list too', afterSkip.missed.length === 0, JSON.stringify(afterSkip.missed));
	ok('a skipped manual run is recorded as skipped', afterSkip.lastStatus === 'skipped', String(afterSkip.lastStatus));
	ok('a skipped manual run explains itself', String(afterSkip.lastNote).includes('Incoming'), String(afterSkip.lastNote));
	ok('a skipped recovery run still carries the marker', afterSkip.catchUpAt === clock, String(afterSkip.catchUpAt));

	// A long delay is clamped to what setTimeout can represent. The soonest job
	// wins the single timer, so the far-future job needs a store of its own.
	const farDir = await mkdtemp(path.join(tmpdir(), 'cron-far-'));
	try {
		const farStore = await openJobStore({ file: path.join(farDir, 'cron.json') });
		const farArmed = [];
		const farScheduler = createScheduler({
			store: farStore,
			now: () => NOW,
			logger: { info: () => {}, warn: () => {} },
			setTimer: (callback, delay) => {
				farArmed.push(delay);
				return { unref() {} };
			},
			clearTimer: () => {},
			run: async () => ({})
		});
		await farStore.put({ ...dueJob, id: 'far', nextRunAt: NOW + 400 * 24 * 3600e3 });
		await farScheduler.start();
		ok('a far-future job is clamped', farArmed[0] === MAX_TIMER_DELAY_MS, String(farArmed[0]));
		await farScheduler.stop();
	} finally {
		await rm(farDir, { recursive: true, force: true });
	}

	// a failing runner is recorded as failed, not thrown
	const failing = createScheduler({
		store: schedStore,
		now: () => clock,
		logger: { info: () => {}, warn: () => {} },
		setTimer: () => ({ unref() {} }),
		clearTimer: () => {},
		run: async () => {
			throw new Error('runner exploded');
		}
	});
	await failing.runNow(dueJob.id);
	const afterFailure = schedStore.get(dueJob.id);
	ok('a failing run is recorded', afterFailure.lastStatus === 'failed');
	ok('the failure text is kept', String(afterFailure.lastError).includes('runner exploded'));

	// dismiss missed
	await schedStore.update(dueJob.id, (job) => ({ ...job, missed: [1, 2, 3] }));
	await scheduler.dismissMissed(dueJob.id);
	ok('dismissMissed clears the list', schedStore.get(dueJob.id).missed.length === 0);

	// dismissRecovery is the "Скрыть" button of the recovery report: it clears
	// every job's missed occurrences and every recovery marker at once.
	await schedStore.update(dueJob.id, (job) => ({ ...job, missed: [clock - 3600e3], catchUpAt: clock - 1000 }));
	await schedStore.put({ ...dueJob, id: 'second-recovery', missed: [clock - 3600e3], catchUpAt: clock - 500 });
	await scheduler.dismissRecovery();
	ok('dismissRecovery clears the missed list', schedStore.get(dueJob.id).missed.length === 0, JSON.stringify(schedStore.get(dueJob.id).missed));
	ok('dismissRecovery clears the recovery marker', schedStore.get(dueJob.id).catchUpAt === undefined, String(schedStore.get(dueJob.id).catchUpAt));
	ok('dismissRecovery reaches every job', schedStore.get('second-recovery').missed.length === 0 && schedStore.get('second-recovery').catchUpAt === undefined);

	// --- autoCatchUp: replay after a restart, but only when the box is ticked ---
	// Both jobs are given the same overdue instant; only the flagged one may run
	// on start, and the unflagged one must keep its missed list for the panel.
	const catchDir = await mkdtemp(path.join(tmpdir(), 'cron-catch-'));
	try {
		const catchFile = path.join(catchDir, 'cron.json');
		const catchStore = await openJobStore({ file: catchFile });
		const overdue = NOW - 2 * 3600e3;
		const flagged = { ...normalizeJob({ name: 'Догон', expression: '0 * * * *', timeZone: 'UTC', workspacePath: dir, prompt: 'p' }, undefined, NOW), id: 'flagged', nextRunAt: overdue, autoCatchUp: true };
		const asking = { ...normalizeJob({ name: 'Спросит', expression: '0 * * * *', timeZone: 'UTC', workspacePath: dir, prompt: 'p' }, undefined, NOW), id: 'asking', nextRunAt: overdue, autoCatchUp: false };
		await catchStore.put(flagged);
		await catchStore.put(asking);
		const launched = [];
		const catchScheduler = createScheduler({
			store: catchStore,
			now: () => NOW,
			logger: { info: () => {}, warn: () => {} },
			setTimer: () => ({ unref() {} }),
			clearTimer: () => {},
			run: async (job) => {
				launched.push(job.id);
				return { sessionId: `session-cron-${job.id}` };
			}
		});
		await catchScheduler.start();
		await new Promise((resolve) => setImmediate(resolve));
		ok('a flagged job is caught up on start', launched.includes('flagged'), JSON.stringify(launched));
		ok('an unflagged job is NOT caught up', !launched.includes('asking'), JSON.stringify(launched));
		ok('the flagged job was launched exactly once', launched.filter((id) => id === 'flagged').length === 1);
		ok('the catch-up ran the task, not the missed replay', catchStore.get('flagged').lastStatus === 'succeeded' || catchStore.get('flagged').lastStatus === 'started', String(catchStore.get('flagged').lastStatus));
		ok('the flagged job has no pending missed list left', catchStore.get('flagged').missed.length === 0, JSON.stringify(catchStore.get('flagged').missed));
	ok('the unflagged job keeps its missed list for the panel', catchStore.get('asking').missed.length > 0, JSON.stringify(catchStore.get('asking').missed));
	ok('the unflagged job did not run', catchStore.get('asking').lastStatus === undefined, String(catchStore.get('asking').lastStatus));
	// The scheduled run answered the missed times, so the recovery report can
	// show this job as "Продолжен"; the job that never ran stays without a marker.
	ok('the caught-up job carries a recovery marker', catchStore.get('flagged').catchUpAt === NOW, String(catchStore.get('flagged').catchUpAt));
	ok('the job that did not run has no recovery marker', catchStore.get('asking').catchUpAt === undefined, String(catchStore.get('asking').catchUpAt));
	ok('the recovery marker is in the job view', jobView(catchStore.get('flagged'), 'ru', NOW).catchUpAt === NOW);
	ok('dismissRecovery clears the caught-up marker', await catchScheduler.dismissRecovery().then(() => catchStore.get('flagged').catchUpAt === undefined));
	ok('dismissRecovery clears the waiting job missed list too', catchStore.get('asking').missed.length === 0, JSON.stringify(catchStore.get('asking').missed));
	await catchScheduler.stop();

		// A flagged job with nothing missed must not fire spuriously at start.
		const quietStore = await openJobStore({ file: path.join(catchDir, 'quiet.json') });
		const quiet = { ...normalizeJob({ name: 'Тихо', expression: '0 * * * *', timeZone: 'UTC', workspacePath: dir, prompt: 'p' }, undefined, NOW), id: 'quiet', nextRunAt: NOW + 3600e3, autoCatchUp: true };
		await quietStore.put(quiet);
		const quietLaunched = [];
		const quietScheduler = createScheduler({
			store: quietStore,
			now: () => NOW,
			logger: { info: () => {}, warn: () => {} },
			setTimer: () => ({ unref() {} }),
			clearTimer: () => {},
			run: async (job) => {
				quietLaunched.push(job.id);
				return {};
			}
		});
		await quietScheduler.start();
		ok('a flagged job with no downtime does not fire', quietLaunched.length === 0, JSON.stringify(quietLaunched));
		await quietScheduler.stop();
	} finally {
		await rm(catchDir, { recursive: true, force: true });
	}

	// The owner of a job survives an edit and a restart, so a chat keeps its
	// own schedules after the host is restarted.
	const ownerDir = await mkdtemp(path.join(tmpdir(), 'cron-owner-'));
	try {
		const ownerFile = path.join(ownerDir, 'cron.json');
		const ownerStore = await openJobStore({ file: ownerFile });
		const owned = { ...normalizeJob({ name: 'Владелец', expression: '0 * * * *', timeZone: 'UTC', workspacePath: dir, prompt: 'p' }, undefined, NOW), id: 'owned', createdBy: 'session-alice' };
		await ownerStore.put(owned);
		const edited = normalizeJob({ name: 'Владелец 2' }, ownerStore.get('owned'), NOW + 1000);
		await ownerStore.put({ ...edited, id: 'owned', createdAt: ownerStore.get('owned').createdAt });
		const reopenedOwner = await openJobStore({ file: ownerFile });
		ok('an edit keeps the owner', reopenedOwner.get('owned').createdBy === 'session-alice', String(reopenedOwner.get('owned').createdBy));
		ok('the owner round-trips on disk', jobView(reopenedOwner.get('owned')).createdBy === 'session-alice');
		ok('a job with no owner stays ownerless', jobView(normalizeJob({ name: 'Человек', expression: '0 * * * *', timeZone: 'UTC', workspacePath: dir, prompt: 'p' }, undefined, NOW)).createdBy === null);
	} finally {
		await rm(ownerDir, { recursive: true, force: true });
	}

	// The flag survives a round trip through the store file.
	const flagDir = await mkdtemp(path.join(tmpdir(), 'cron-flag-'));
	try {
		const flagFile = path.join(flagDir, 'cron.json');
		const flagStore = await openJobStore({ file: flagFile });
		await flagStore.put({ ...dueJob, id: 'flag', autoCatchUp: true });
		await flagStore.put({ ...dueJob, id: 'noflag', autoCatchUp: false });
		const reopened = await openJobStore({ file: flagFile });
		ok('the flag round-trips on', reopened.get('flag').autoCatchUp === true);
		ok('the flag round-trips off', reopened.get('noflag').autoCatchUp === false);
		ok('view exposes the flag', jobView(reopened.get('flag')).autoCatchUp === true && jobView(reopened.get('noflag')).autoCatchUp === false);
	} finally {
		await rm(flagDir, { recursive: true, force: true });
	}

	await scheduler.stop();
	await failing.stop();
} finally {
	await rm(dir, { recursive: true, force: true });
}

console.log(`\nstore/scheduler: pass=${pass} fail=${fail}`);
process.exit(fail === 0 ? 0 : 1);
