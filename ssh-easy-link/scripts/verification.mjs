import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { production } from './dist.mjs';

const cwd = fileURLToPath(new URL('..', import.meta.url));
const mode = process.argv[2];
const tasks = {
  test: ['scripts/test-suite.mjs'],
  fast: ['scripts/test-suite.mjs', '--fast'],
  e2e: ['node_modules/@playwright/test/cli.js', 'test', '--config', 'playwright.config.mjs'],
  instance: ['scripts/verify-instance.mjs'],
  verify: ['scripts/verify.mjs'],
  ssh: ['scripts/verify.mjs', 'ssh'],
  faults: ['scripts/verify.mjs', 'faults'],
  journey: ['scripts/verify.mjs', 'journey'],
};
const plan = mode === 'release' ? ['test', 'e2e', 'instance', 'verify'] : [mode];
if (!Object.hasOwn(tasks, plan[0])) throw new Error('未知验收项');
const build = ['scripts/build.mjs'];
if (plan.includes('test') || mode === 'fast') build.push('--all');
if (plan.includes('e2e')) build.push('--e2etest');
fs.mkdirSync(production, { recursive: true });
const dir = fs.mkdtempSync(path.join(production, 'check-'));
const env = { ...process.env, SSH_EASY_LINK_TEST_RUN: path.basename(dir) };
const results = Object.fromEntries(['build', ...plan, 'integrity'].map(k => [k, 'NOT_RUN']));
const report = { mode, startedAt: new Date().toISOString(), results, status: 'FAIL' };
const digest = () => createHash('sha256').update(fs.readFileSync(path.join(dir, 'ssh-easy-link.exe'))).digest('hex');

function run(name, args) {
  results[name] = 'FAIL';
  const child = spawnSync(process.execPath, args, { cwd, env, windowsHide: true, stdio: 'inherit' });
  if (child.status !== 0) throw new Error(name + ' 验收失败，退出码 ' + (child.status ?? 1));
  results[name] = 'PASS';
}

try {
  run('build', build);
  report.exeSha256 = digest();
  for (const step of plan) run(step, tasks[step]);
  results.integrity = 'FAIL';
  if (digest() !== report.exeSha256) throw new Error('验收期间程序文件已变更');
  results.integrity = report.status = 'PASS';
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  if (path.dirname(dir) !== production || !path.basename(dir).startsWith('check-')) throw new Error('验收目录无效');
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  if (mode === 'release') {
    const file = 'artifacts/verify/release-' + randomUUID() + '.json';
    fs.mkdirSync(path.join(cwd, 'artifacts/verify'), { recursive: true });
    fs.writeFileSync(path.join(cwd, file), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    console.log(report.status, 'ssh-easy-link/' + file);
  }
}
