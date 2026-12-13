import { measuredChild } from './verification-child.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE_DIR = path.resolve(SCRIPT_DIR, '..');
const fast = process.argv.includes('--fast');

async function runNode(args, kind) {
  const code = await measuredChild(process.execPath, args, {
    cwd: PACKAGE_DIR,
    windowsHide: true,
  }, kind);
  if (code !== 0) {
    process.exit(code);
  }
}

if (!process.env.SSH_EASY_LINK_TEST_RUN) await runNode([path.join(SCRIPT_DIR, 'build.mjs'), '--all', '--if-needed']);
await runNode([path.join(SCRIPT_DIR, 'test-go.mjs')]);

// Collect all M1-M5 black-box test files
const suites = ['m1', 'm2', 'm3', 'm4', 'm5'];
const timingSensitive = path.join(PACKAGE_DIR, 'tests', 'm1', 'check.test.mjs');
const parallelFiles = [];

for (const m of suites) {
  const dir = path.join(PACKAGE_DIR, 'tests', m);
  if (!fs.existsSync(dir)) continue;
  for (const name of fs.readdirSync(dir).sort()) {
    if (!name.endsWith('.test.mjs')) continue;
    const full = path.join(dir, name);
    if (path.resolve(full) === path.resolve(timingSensitive)) continue;
    parallelFiles.push(path.relative(PACKAGE_DIR, full));
  }
}

// Run 500ms-headroom wall-clock process-tree test solo without sibling process-creation contention
if (fs.existsSync(timingSensitive)) {
  await runNode(['--test', ...(process.env.SSH_EASY_LINK_EVIDENCE ? ['--test-reporter=tap'] : []), path.relative(PACKAGE_DIR, timingSensitive)], 'node-solo');
}

// Fan out remaining suites at bounded 4-way concurrency
const testArgs = ['--test', '--test-concurrency=4'];
if (process.env.SSH_EASY_LINK_EVIDENCE) testArgs.push('--test-reporter=tap');
if (fast) {
  testArgs.push('--test-skip-pattern=满 60 秒后进程自动退出');
}
testArgs.push(...parallelFiles);
await runNode(testArgs, 'node-parallel');
