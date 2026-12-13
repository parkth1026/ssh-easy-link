import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { EXE } from '../tests/m1/helpers.mjs';
import { run } from 'node:test';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const suites = ['ssh', 'journey', 'faults'];
const selected = process.argv[2];
if (selected && !suites.includes(selected)) {
  console.error('Usage: node scripts/verify.mjs [ssh|journey|faults]');
  process.exit(2);
}

async function runSuite(name) {
  const file = `tests/lab/${name}.test.mjs`;
  if (!existsSync(file)) return { status: 'NOT_RUN', reason: 'missing test file' };

  const source = readFileSync(file, 'utf8');
  const cases = [];
  for await (const { type, data } of run({ files: [file], concurrency: 1 })) {
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    if (type === 'test:pass' && data.name.replaceAll('\\', '/').endsWith(file)) continue;
    const status = data.skip || data.todo ? 'NOT_RUN' : type === 'test:pass' ? 'PASS' : 'FAIL';
    const location = `${name}.test.mjs:${data.line ?? 1}`;
    const title = source.includes(data.name) ? data.name : `${location} #${data.testNumber}`;
    const item = { name: title, status };
    if (status === 'FAIL') {
      const error = data.details.error?.cause ?? data.details.error;
      const frame = /(?:^|[(/\\])((?:(?:ssh|journey|faults)\.test|lab|peer|helpers)\.mjs:\d+):\d+/;
      item.location = error?.message?.match(frame)?.[1] ?? error?.stack?.match(frame)?.[1] ?? location;
      const ssh = error?.message?.match(/^Independent SSH (config|whoami|hostname) (timeout|exit -?\d{1,10}|failed)$/);
      if (ssh) {
        item.stage = ssh[1];
        item.reason = ssh[2];
      }
    }
    cases.push(item);
  }
  if (!cases.length) return { status: 'NOT_RUN', reason: 'no cases' };
  const status = cases.some(c => c.status === 'FAIL') ? 'FAIL'
    : cases.some(c => c.status === 'NOT_RUN') ? 'NOT_RUN' : 'PASS';
  return { status, cases };
}

const report = {
  startedAt: new Date().toISOString(),
  platform: process.platform,
  notRun: ['Linux/macOS hosts', 'real remote sshd', 'desktop', 'M1-M5 regression'],
  results: {},
};
const { results } = report;
if (process.platform === 'win32') {
  const build = process.env.SSH_EASY_LINK_TEST_RUN ? { status: 0 } : spawnSync(process.execPath, ['scripts/build.mjs'], {
    stdio: 'ignore', windowsHide: true, env: { ...process.env, CI: '1' },
  });
  if (build.status === 0) report.exeSha256 = createHash('sha256').update(readFileSync(EXE)).digest('hex');
  results.build = { status: build.status === 0 ? 'PASS' : 'FAIL', exitCode: build.status };
} else {
  results.build = { status: 'NOT_RUN', reason: 'Windows required' };
}
for (const name of suites) {
  if (selected && name !== selected) {
    results[name] = { status: 'NOT_RUN', reason: 'not selected' };
  } else if (results.build.status !== 'PASS') {
    results[name] = { status: 'NOT_RUN', reason: 'build unavailable' };
  } else {
    try {
      results[name] = await runSuite(name);
    } catch {
      results[name] = { status: 'FAIL', reason: 'test runner error' };
    }
  }
}

for (const [name, result] of Object.entries(results)) {
  const cases = result.cases ?? [];
  const summary = cases.length ? `${cases.filter(c => c.status === 'PASS').length}/${cases.length}` : '';
  console.log(result.status, name, result.reason ?? summary);
  for (const item of cases) {
    if (item.status !== 'PASS') console.log(' ', item.status, item.name, item.location ?? '', item.stage ?? '', item.reason ?? '');
  }
  if (result.status !== 'PASS' && result.reason !== 'not selected') process.exitCode = 1;
}
console.log('NOT_RUN', report.notRun.join(', '));
mkdirSync('artifacts/verify', { recursive: true });
const output = process.env.SSH_EASY_LINK_CHILD_REPORT || `artifacts/verify/${randomUUID()}.json`;
writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
console.log(output);
