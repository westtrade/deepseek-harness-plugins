/**
 * The smallest test harness that still reports usefully.
 *
 * Each plugin test file is a plain script (`node scripts/x-test.mjs`) so it runs
 * with no test runner, no config and no dependencies — the same way the other
 * plugins in this repository are tested.
 */

/** Print one line per test and exit non-zero on the first failure. */
const cases = [];

/** Register one test case. */
export function test(name, fn) {
	cases.push({ name, fn });
}

/** Fail when a condition is false. */
export function assert(condition, message) {
	if (!condition) throw new Error(message);
}

/** Fail when two values differ. */
export function assertEqual(actual, expected, message) {
	const left = JSON.stringify(actual);
	const right = JSON.stringify(expected);
	if (left !== right) throw new Error(`${message}\n  actual:   ${left}\n  expected: ${right}`);
}

/** Fail when a promise resolves instead of rejecting. */
export async function assertRejects(fn, pattern, message) {
	let error;
	try {
		await fn();
	} catch (caught) {
		error = caught;
	}
	if (error === undefined) throw new Error(`${message}: expected a rejection, got a result`);
	if (pattern instanceof RegExp && !pattern.test(String(error.message ?? error))) {
		throw new Error(`${message}: rejection "${String(error.message ?? error)}" does not match ${pattern}`);
	}
	return error;
}

/** Run every registered case, then exit with the right status. */
export async function run(label) {
	let failed = 0;
	for (const entry of cases) {
		try {
			await entry.fn();
			console.log(`  ok   ${entry.name}`);
		} catch (error) {
			failed += 1;
			console.log(`  FAIL ${entry.name}`);
			console.log(`       ${String(error?.stack ?? error).split('\n').join('\n       ')}`);
		}
	}
	console.log(`\n${label}: ${cases.length - failed}/${cases.length} passed`);
	if (failed > 0) process.exitCode = 1;
}
