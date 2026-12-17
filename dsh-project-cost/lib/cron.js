/**
 * Minimal five-field cron parser and next-occurrence calculator for the model
 * price label refresh schedule.
 *
 * Interpreted in the Host's local wall-clock time — the same clock the person
 * setting the schedule sees. No dependencies: the plugin may not import the
 * harness's packages (a workspace symlink resolves to its real path where they
 * are unreachable), and the schedule is small enough to keep in one file.
 *
 * @module dsh-project-cost/cron
 */

/** Raised for an expression the parser cannot understand. */
export class CronSyntaxError extends Error {
	constructor(message) {
		super(message);
		this.name = 'CronSyntaxError';
	}
}

/** Standard five-field macros, expanded before parsing. */
const MACROS = {
	'@yearly': '0 0 1 1 *',
	'@annually': '0 0 1 1 *',
	'@monthly': '0 0 1 * *',
	'@weekly': '0 0 * * 0',
	'@daily': '0 0 * * *',
	'@midnight': '0 0 * * *',
	'@hourly': '0 * * * *'
};

const MONTH_NAMES = {
	jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
	jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12
};

const WEEKDAY_NAMES = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };

/** Inclusive bounds for minute, hour, day-of-month, month, day-of-week. */
const FIELD_BOUNDS = [
	[0, 59],
	[0, 23],
	[1, 31],
	[1, 12],
	[0, 7]
];

/** Parse one atom (number or name) within bounds. */
function parseAtom(raw, bounds, names) {
	const text = String(raw).trim();
	const [min, max] = bounds;
	const lowered = text.toLowerCase();
	const named = names?.[lowered];
	const value = named ?? (/^\d+$/.test(text) ? Number(text) : NaN);
	if (!Number.isInteger(value) || value < min || value > max) {
		throw new CronSyntaxError(`"${text}" is not valid in ${min}–${max}`);
	}
	return value;
}

/** Expand one comma-separated cron field into a sorted list of values. */
function parseField(raw, bounds, names) {
	const text = String(raw).trim();
	if (text === '') throw new CronSyntaxError('empty cron field');
	const values = new Set();
	for (const part of text.split(',')) {
		const trimmed = part.trim();
		if (trimmed === '') throw new CronSyntaxError('empty list item in cron field');
		const pieces = trimmed.split('/');
		if (pieces.length > 2) throw new CronSyntaxError(`"${trimmed}" has more than one step`);
		const [rangeText, stepText] = pieces;
		let step = 1;
		if (stepText !== undefined) {
			if (!/^\d+$/.test(stepText) || Number(stepText) === 0) {
				throw new CronSyntaxError(`step "${stepText}" must be a positive integer`);
			}
			step = Number(stepText);
		}
		let start;
		let end;
		if (rangeText === '*') {
			start = bounds[0];
			end = bounds[1];
		} else if (rangeText.includes('-')) {
			const dash = rangeText.indexOf('-');
			const a = rangeText.slice(0, dash);
			const b = rangeText.slice(dash + 1);
			start = parseAtom(a, bounds, names);
			end = parseAtom(b, bounds, names);
			if (start > end) throw new CronSyntaxError(`range ${start}-${end} is reversed`);
		} else {
			start = parseAtom(rangeText, bounds, names);
			end = stepText === undefined ? start : bounds[1];
		}
		for (let value = start; value <= end; value += step) values.add(value);
	}
	if (values.size === 0) throw new CronSyntaxError(`field "${raw}" matches nothing`);
	return [...values].sort((a, b) => a - b);
}

/**
 * Parse a five-field cron expression into lookup lists.
 *
 * Supports `*`, lists, ranges, steps, month/weekday names and the standard
 * `@daily`-style macros. Sunday accepts both `0` and `7`.
 *
 * @param expression - cron text.
 * @returns the parsed schedule.
 */
export function parseCron(expression) {
	if (typeof expression !== 'string') throw new CronSyntaxError('cron expression must be a string');
	const trimmed = expression.trim();
	if (trimmed === '') throw new CronSyntaxError('cron expression is empty');
	const fields = (MACROS[trimmed.toLowerCase()] ?? trimmed).split(/\s+/);
	if (fields.length !== 5) {
		throw new CronSyntaxError(`expected 5 fields (minute hour day-of-month month day-of-week), got ${fields.length}`);
	}
	const [minute, hour, dayOfMonth, month, dayOfWeek] = fields;
	const dow = parseField(dayOfWeek, FIELD_BOUNDS[4], WEEKDAY_NAMES).map((value) => (value === 7 ? 0 : value));
	return {
		expression: trimmed,
		minute: new Set(parseField(minute, FIELD_BOUNDS[0])),
		hour: new Set(parseField(hour, FIELD_BOUNDS[1])),
		dayOfMonth: new Set(parseField(dayOfMonth, FIELD_BOUNDS[2])),
		month: new Set(parseField(month, FIELD_BOUNDS[3], MONTH_NAMES)),
		dayOfWeek: new Set(dow),
		domRestricted: dayOfMonth.trim() !== '*',
		dowRestricted: dayOfWeek.trim() !== '*'
	};
}

/** Whether a local date matches the day part of a schedule. */
function matchesDay(schedule, date) {
	const domHit = schedule.dayOfMonth.has(date.getDate());
	const dowHit = schedule.dayOfWeek.has(date.getDay());
	if (schedule.domRestricted && schedule.dowRestricted) return domHit || dowHit;
	if (schedule.domRestricted) return domHit;
	if (schedule.dowRestricted) return dowHit;
	return true;
}

/**
 * Next occurrence strictly after `after`, in local time.
 *
 * Walks forward with day/hour jumps so an ordinary schedule resolves in a few
 * steps. Bounded to four years, so an impossible date like `0 0 31 2 *` returns
 * `undefined` instead of looping forever.
 *
 * @param schedule - parsed schedule from {@link parseCron}.
 * @param after - epoch milliseconds; the result is strictly later.
 * @returns epoch milliseconds, or undefined when nothing matches in four years.
 */
export function nextOccurrence(schedule, after) {
	// Start at the next whole minute.
	let cursor = new Date(Math.floor(after / 60000) * 60000 + 60000);
	const limit = cursor.getTime() + 4 * 366 * 24 * 60 * 60e3;
	while (cursor.getTime() <= limit) {
		if (!schedule.month.has(cursor.getMonth() + 1)) {
			cursor = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1, 0, 0, 0, 0);
			continue;
		}
		if (!matchesDay(schedule, cursor)) {
			cursor = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() + 1, 0, 0, 0, 0);
			continue;
		}
		if (!schedule.hour.has(cursor.getHours())) {
			cursor = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate(), cursor.getHours() + 1, 0, 0, 0);
			continue;
		}
		if (schedule.minute.has(cursor.getMinutes())) return cursor.getTime();
		cursor = new Date(cursor.getTime() + 60000);
	}
	return undefined;
}
