// The subset of the bun:test API these tests use, on node:test + node:assert, so the frozen assertions run unchanged
// under `node --test`. Matchers keep bun:test semantics (toBe = Object.is, toEqual = deep equality, toMatchObject =
// recursive subset with equal-length arrays).
import assert from 'node:assert/strict';
import { isDeepStrictEqual, inspect } from 'node:util';
import * as nodeTest from 'node:test';

export const describe = nodeTest.describe;
export const beforeAll = nodeTest.before;
export const afterAll = nodeTest.after;
export const beforeEach = nodeTest.beforeEach;
export const afterEach = nodeTest.afterEach;

function format(title, args) {
  let i = 0;
  return title.replace(/%[psdio%]/g, spec => {
    if (spec === '%%') return '%';
    const value = args[i++];
    return spec === '%s' ? String(value) : spec === '%d' || spec === '%i' ? String(Number(value)) : inspect(value);
  });
}

// bun:test takes the timeout as the third argument; the old bunfig.toml default was 180 s.
const DEFAULT_TIMEOUT = 180000;
export function test(name, fn, timeout = DEFAULT_TIMEOUT) { return nodeTest.test(name, { timeout }, () => fn()); }
test.each = rows => (title, fn) => {
  for (const row of rows) {
    const args = Array.isArray(row) ? row : [row];
    nodeTest.test(format(title, args), { timeout: DEFAULT_TIMEOUT }, () => fn(...args));
  }
};
test.skipIf = condition => (name, fn, timeout = DEFAULT_TIMEOUT) => nodeTest.test(name, { skip: Boolean(condition), timeout }, () => fn());

const isObject = v => v !== null && typeof v === 'object';
function matchesObject(actual, expected) {
  if (Array.isArray(expected)) {
    return Array.isArray(actual) && actual.length === expected.length && expected.every((e, i) => matchesObject(actual[i], e));
  }
  if (isObject(expected) && !(expected instanceof RegExp) && !(expected instanceof Date)) {
    return isObject(actual) && Object.keys(expected).every(k => k in actual && matchesObject(actual[k], expected[k]));
  }
  return isDeepStrictEqual(actual, expected);
}
// bun:test toEqual ignores properties whose value is undefined.
function withoutUndefined(v) {
  if (Array.isArray(v)) return v.map(withoutUndefined);
  if (isObject(v) && Object.getPrototypeOf(v) === Object.prototype)
    return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, withoutUndefined(x)]));
  return v;
}

function matchers(actual, negate) {
  const check = (pass, message) => {
    if (pass === negate) assert.fail((negate ? 'expected not: ' : '') + message);
  };
  const show = v => inspect(v, { depth: 6 });
  // Like bun:test, a value of the wrong type fails the matcher with or without .not.
  const need = (ok, what) => { if (!ok) assert.fail(`${what}, received ${show(actual)}`); };
  return {
    toBe: expected => check(Object.is(actual, expected), `${show(actual)} toBe ${show(expected)}`),
    toEqual: expected => check(isDeepStrictEqual(withoutUndefined(actual), withoutUndefined(expected)), `${show(actual)} toEqual ${show(expected)}`),
    toMatchObject: expected => check(matchesObject(actual, expected), `${show(actual)} toMatchObject ${show(expected)}`),
    toContain: expected => need(typeof actual === 'string' || Array.isArray(actual), 'toContain needs a string or an array') ?? check(actual.includes(expected), `${show(actual)} toContain ${show(expected)}`),
    toMatch: expected => need(typeof actual === 'string', 'toMatch needs a string') ?? check((expected instanceof RegExp ? expected.test(actual) : actual.includes(expected)), `${show(actual)} toMatch ${show(expected)}`),
    toBeNull: () => check(actual === null, `${show(actual)} toBeNull`),
    toBeGreaterThan: n => check(actual > n, `${show(actual)} > ${n}`),
    toBeGreaterThanOrEqual: n => check(actual >= n, `${show(actual)} >= ${n}`),
    toBeLessThan: n => check(actual < n, `${show(actual)} < ${n}`),
    // Like bun:test: a string must be contained in the thrown error's message, a RegExp must match it.
    toThrow: expected => {
      let thrown = null;
      try { actual(); } catch (error) { thrown = error ?? new Error(String(error)); }
      const message = thrown?.message ?? '';
      const pass = thrown !== null && (expected === undefined || (expected instanceof RegExp ? expected.test(message) : message.includes(expected)));
      check(pass, `toThrow ${show(expected)}, got ${thrown === null ? 'no error' : show(message)}`);
    },
  };
}

export function expect(actual) {
  return { ...matchers(actual, false), not: matchers(actual, true) };
}
