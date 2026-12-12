import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE_DIR = path.resolve(SCRIPT_DIR, '..');
const fast = process.argv.includes('--fast');

function runNode(args) {
  const r = spawnSync(process.execPath, args, {
    cwd: PACKAGE_DIR,
    stdio: 'inherit',
    windowsHide: true,
  });
  if (r.status !== 0) {
    process.exit(r.status ?? 1);
  }
}

// 1. Go unit & OS-boundary tests
runNode([path.join(SCRIPT_DIR, 'test-go.mjs')]);

// 2. Build / freshness + static guardrails R1-R7
runNode([path.join(SCRIPT_DIR, 'build.mjs'), ...(fast ? ['--if-needed'] : [])]);

// 3. Collect all M1-M5 black-box test files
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

// 4. Run 500ms-headroom wall-clock process-tree test solo without sibling process-creation contention
if (fs.existsSync(timingSensitive)) {
  runNode(['--test', path.relative(PACKAGE_DIR, timingSensitive)]);
}

// 5. Fan out remaining suites at bounded 4-way concurrency
const testArgs = ['--test', '--test-concurrency=4'];
if (fast) {
  testArgs.push('--test-skip-pattern=满 60 秒后进程自动退出');
}
testArgs.push(...parallelFiles);
runNode(testArgs);
