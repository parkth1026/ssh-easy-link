import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findGoBinary } from './guardrails.mjs';

const PACKAGE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const go = findGoBinary();
const extraArgs = process.argv.slice(2);
const args = extraArgs.length > 0 ? ['test', ...extraArgs] : ['test', './...'];
const r = spawnSync(go, args, {
  cwd: PACKAGE,
  stdio: 'inherit',
  windowsHide: true,
});
process.exit(r.status ?? 1);
