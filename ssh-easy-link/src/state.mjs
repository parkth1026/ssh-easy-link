// Last full-test result per alias (shown as `lastTest` in `connect list`). Tool state, not user configuration.
import fs from 'node:fs';
import { atomicWrite, readText } from './fsutil.mjs';
import { isoLocal } from './report.mjs';

const load = paths => { try { return JSON.parse(readText(paths.lastTests)); } catch { return {}; } };
const save = (paths, data) => { fs.mkdirSync(paths.data, { recursive: true }); atomicWrite(paths.lastTests, JSON.stringify(data, null, 2)); };

export const lastTestOf = (paths, alias) => load(paths)[alias.toLowerCase()] ?? null;
export const allLastTests = paths => load(paths);

export function recordTest(paths, alias, report) {
  const data = load(paths);
  const fail = report.firstFail();
  data[alias.toLowerCase()] = { time: isoLocal(), success: report.Success, ...(fail ? { firstFail: { Stage: fail.Stage, Detail: fail.Detail } } : {}) };
  save(paths, data);
}
export function moveTest(paths, from, to) {
  const data = load(paths);
  if (!(from.toLowerCase() in data)) return;
  data[to.toLowerCase()] = data[from.toLowerCase()];
  delete data[from.toLowerCase()];
  save(paths, data);
}
export function forgetTest(paths, alias) {
  const data = load(paths);
  if (!(alias.toLowerCase() in data)) return;
  delete data[alias.toLowerCase()];
  save(paths, data);
}
