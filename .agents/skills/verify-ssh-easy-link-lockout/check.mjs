#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..', '..');
const PACKAGE = path.join(REPO, 'ssh-easy-link');
const SOURCE = path.join(HERE, 'lockout_fv_test.go');
const TARGET_REL = 'internal/engine/zz_lockout_fv_test.go';
const TARGET = path.join(PACKAGE, TARGET_REL);
const COVERAGE = path.join(HERE, 'coverage.json');

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? Number(process.argv[i + 1]) : fallback;
}
const depth = arg('--depth', 3);
const maxBackups = arg('--max-backups', 4);
if (!Number.isInteger(depth) || depth < 1 || depth > 6 || !Number.isInteger(maxBackups) || maxBackups < 1) {
  console.error('用法：check.mjs [--depth 1..6] [--max-backups N]');
  process.exit(2);
}
if (process.platform !== 'win32') {
  console.error('TOOL_ERROR: 这条检查只验证 Windows 适配器，需要在 Windows x64 上运行。');
  process.exit(2);
}

const git = args => {
  const r = spawnSync('git', args, { cwd: REPO, encoding: 'utf8', windowsHide: true });
  return r.status === 0 ? r.stdout.trim() : null;
};

const coverage = JSON.parse(fs.readFileSync(COVERAGE, 'utf8'));
const head = git(['rev-parse', 'HEAD']);
console.log(`sync_commit=${coverage.syncCommit} head=${head ?? 'unknown'}`);
const changed = git(['diff', '--name-only', coverage.syncCommit, '--', ...coverage.coveredFiles]);
if (changed === null) {
  console.log('STALE: 无法比较 sync commit 与 HEAD。先确认 coverage.json 的 syncCommit 存在。');
} else if (changed) {
  console.log('STALE: 下列受覆盖文件在 sync commit 之后有改动，核对 SKILL.md 的覆盖记录后再信任结果：');
  for (const file of changed.split('\n')) console.log('  ' + file);
} else {
  console.log('coverage: 受覆盖文件自 sync commit 起未改动');
}

let go = 'go';
if (spawnSync('go', ['version'], { encoding: 'utf8', windowsHide: true }).status !== 0) {
  try {
    const { findGoBinary } = await import(path.join(PACKAGE, 'scripts', 'guardrails.mjs').replace(/\\/g, '/'));
    go = findGoBinary();
  } catch {
    console.error('TOOL_ERROR: 找不到 Go。按 ssh-easy-link/scripts/build.mjs 的查找顺序安装 Go 1.27.4。');
    process.exit(2);
  }
}
if (!fs.existsSync(SOURCE)) {
  console.error(`TOOL_ERROR: 缺少 ${SOURCE}`);
  process.exit(2);
}
if (fs.existsSync(TARGET) && !fs.readFileSync(TARGET).equals(fs.readFileSync(SOURCE))) {
  console.error(`TOOL_ERROR: ${TARGET_REL} 已存在且内容不同。先确认它不属于别人，再手动删除。`);
  process.exit(2);
}

fs.copyFileSync(SOURCE, TARGET);
let result;
try {
  result = spawnSync(go, ['test', './internal/engine', '-run', '^TestLockoutFV$', '-count=1', '-v', '-timeout', '30m'], {
    cwd: PACKAGE,
    env: { ...process.env, SEL_LOCKOUT_DEPTH: String(depth), SEL_LOCKOUT_MAX_BACKUPS: String(maxBackups) },
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 256 * 1024 * 1024,
  });
} finally {
  fs.rmSync(TARGET, { force: true });
}
const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
for (const line of output.split(/\r?\n/)) {
  if (!line || /^(=== RUN|--- PASS|--- FAIL|PASS$|ok\s)/.test(line)) continue;
  console.log(line);
}
console.log(`copy_removed=${!fs.existsSync(TARGET)}`);

if (result.status === 0) {
  console.log(`RESULT=PASS depth=${depth}`);
  process.exit(0);
}
if (/PROPERTY VIOLATED|STATE_MISMATCH/.test(output)) {
  console.log(`RESULT=FAIL depth=${depth}（见上方反例）`);
  process.exit(1);
}
console.log(`RESULT=TOOL_ERROR go test 退出码 ${result.status}`);
process.exit(2);
