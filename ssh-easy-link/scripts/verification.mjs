import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectEvidence } from './verification-report.mjs';
import { production } from './dist.mjs';

const cwd = fileURLToPath(new URL('..', import.meta.url));
export function stagePlan(mode, extra = []) {
  const tasks = {
    test: ['scripts/test-suite.mjs'], fast: ['scripts/test-suite.mjs', '--fast'],
    e2e: ['node_modules/@playwright/test/cli.js', 'test', '--config', 'playwright.config.mjs', ...(mode === 'e2e' ? extra : [])],
    instance: ['scripts/verify-instance.mjs'], verify: ['scripts/verify.mjs'],
    ssh: ['scripts/verify.mjs', 'ssh'], faults: ['scripts/verify.mjs', 'faults'], journey: ['scripts/verify.mjs', 'journey'],
  };
  const plan = mode === 'release' ? ['test', 'e2e', 'instance', 'verify'] : [mode];
  if (!Object.hasOwn(tasks, plan[0])) throw new Error('未知验收项');
  const build = ['scripts/build.mjs'];
  if (plan.includes('test') || mode === 'fast') build.push('--all');
  if (plan.includes('e2e')) build.push('--e2etest');
  if (mode === 'release') tasks.e2e.push('--reporter=list,./scripts/verification-playwright.mjs');
  return [{ name: 'build', args: build }, ...plan.map(name => ({ name, args: tasks[name] })), { name: 'integrity', args: null }];
}

export function markdown(report) {
  const lines = [
    '# Windows 发布验收', '',
    `**${report.status}**　${report.startedAt ?? ''}`, '',
    '本轮只验证本机。真实远端主机、Linux 和 macOS 真机均为 NOT_RUN。', '',
    `Git SHA：${report.source?.sha ?? 'UNKNOWN'}`, '',
    `Git tree：${report.source?.tree ?? 'UNKNOWN'}`, '',
    `工作区有改动：${report.source?.dirty ?? 'UNKNOWN'}。Git tree 只标识已提交的版本。`, '',
  ];
  if (report.failure) lines.push(`**失败阶段　${report.failure.stage}**`, '');
  lines.push('| 阶段 | 状态 | 退出码 | 耗时 ms |', '| --- | --- | --- | --- |');
  for (const s of report.stages) {
    lines.push(`| ${s.name} | ${s.status} | ${s.exitCode ?? ''} | ${s.durationMs ?? ''} |`);
  }
  lines.push('', '## 测试计数', '');
  const failures = [];
  for (const [name, t] of Object.entries(report.totals)) {
    const summary = t ? `总数 ${t.total}，通过 ${t.passed}，失败 ${t.failed}，跳过 ${t.skipped}` : 'NOT_RUN';
    lines.push(`- ${name}　${summary}`);
    for (const c of t?.cases ?? []) {
      if (c.status !== 'PASS') failures.push(`- ${name}/${c.id}　${c.status}`);
    }
  }
  if (failures.length) lines.push('', '## 失败或未执行的用例', '', ...failures);
  for (const [stage, checks] of Object.entries(report.checks ?? {})) {
    lines.push('', `## 检查项　${stage}`, '');
    for (const [name, check] of Object.entries(checks)) {
      lines.push(`- ${name}　${check.status ?? check}`);
      for (const c of check.cases ?? []) {
        lines.push(`  - ${c.id}　${c.status}${c.location ? '　' + c.location : ''}`);
      }
    }
  }
  if (report.childReports.length) {
    lines.push('', '## 子报告', '');
    for (const file of report.childReports) lines.push(`- [${path.basename(file)}](${file})`);
  }
  for (const [name, hashes] of [['程序', report.products], ['脚本', report.scripts ?? {}]]) {
    lines.push('', `## ${name} SHA256`, '');
    for (const [file, hash] of Object.entries(hashes)) lines.push(`- ${file}　${hash ?? 'NOT_RUN'}`);
  }
  return lines.join('\n') + '\n';
}

export function executeStages(stages, execute) {
  let failure;
  for (const stage of stages) {
    stage.status = 'NOT_RUN'; stage.exitCode = null; stage.durationMs = null;
  }
  for (const stage of stages) {
    const start = performance.now();
    let code;
    try { code = execute(stage) ?? 1; } catch { code = 1; }
    stage.durationMs = Math.round(performance.now() - start);
    stage.exitCode = code;
    stage.status = code === 0 ? 'PASS' : 'FAIL';
    if (code !== 0) { failure = { stage: stage.name }; break; }
  }
  return failure;
}

function main() {
  const mode = process.argv[2];
  const stages = stagePlan(mode, process.argv.slice(3));
  fs.mkdirSync(production, { recursive: true });
  const dir = fs.mkdtempSync(path.join(production, 'check-'));
  const id = randomUUID();
  const evidence = path.join(cwd, 'artifacts/verify', 'release-' + id);
  if (mode === 'release') fs.mkdirSync(evidence, { recursive: true });
  const env = { ...process.env, SSH_EASY_LINK_TEST_RUN: path.basename(dir) };
  if (mode === 'release') env.SSH_EASY_LINK_EVIDENCE = evidence;
  const git = args => {
    const child = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
    return child.status === 0 ? child.stdout.trim() : null;
  };
  const dirty = git(['status', '--porcelain']);
  const report = { mode, startedAt: new Date().toISOString(), results: {}, status: 'FAIL',
    source: { sha: git(['rev-parse', 'HEAD']), tree: git(['rev-parse', 'HEAD^{tree}']), dirty: dirty === null ? null : dirty.length > 0 },
    stages, totals: Object.fromEntries(['go', 'node-solo', 'node-parallel', 'playwright', 'instance', 'ssh', 'journey', 'faults'].map(k => [k, null])),
    products: {}, childReports: [], scripts: Object.fromEntries(['verification.mjs', 'verification-child.mjs', 'verification-playwright.mjs', 'verification-report.mjs', 'build.mjs', 'test-go.mjs', 'test-suite.mjs', 'verify-instance.mjs', 'verify.mjs'].map(name => [name, createHash('sha256').update(fs.readFileSync(path.join(cwd, 'scripts', name))).digest('hex')])) };
  const products = ['ssh-easy-link.exe', 'ssh-easy-link-linux-x64', 'ssh-easy-link-darwin-arm64'];
  const hash = name => createHash('sha256').update(fs.readFileSync(path.join(dir,name))).digest('hex');
  for (const name of products) report.products[name] = null;
  try {
    report.failure = executeStages(stages, stage => {
      if (stage.name === 'integrity') return products.filter(name => report.products[name]).every(name => hash(name) === report.products[name]) ? 0 : 1;
      const childEnv = { ...env };
      if (mode === 'release' && ['instance', 'verify'].includes(stage.name)) childEnv.SSH_EASY_LINK_CHILD_REPORT = path.relative(cwd, path.join(evidence, stage.name + '.json'));
      const child = spawnSync(process.execPath, stage.args, { cwd, env: childEnv, windowsHide: true, stdio: 'inherit' });
      if (stage.name === 'build' && child.status === 0) {
        for (const name of products) if (fs.existsSync(path.join(dir,name))) report.products[name] = hash(name);
        report.exeSha256 = report.products[products[0]];
        if (mode === 'release' && Object.values(report.products).some(h => !h)) return 1;
      }
      if (mode === 'release' && ['test', 'e2e', 'instance', 'verify'].includes(stage.name)) {
        try {
          collectEvidence(report, stage.name, evidence, 'release-' + id);
        } catch {
          return child.status || 1;
        }
      }
      return child.status ?? 1;
    });
    report.results = Object.fromEntries(stages.map(s => [s.name,s.status]));
    report.status = report.failure ? 'FAIL' : 'PASS';
    if (report.failure) { console.error(report.failure.stage + ' 验收失败，退出码 ' + stages.find(s => s.name === report.failure.stage).exitCode); process.exitCode = stages.find(s => s.name === report.failure.stage).exitCode; }

  } finally {
    if (path.dirname(dir) !== production || !path.basename(dir).startsWith('check-')) throw new Error('验收目录无效');
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    if (mode === 'release') {
      const file = path.join(cwd,'artifacts/verify','release-'+id);
      fs.writeFileSync(file+'.json', JSON.stringify(report,null,2)+'\n', {flag:'wx'});
      fs.writeFileSync(file+'.md', markdown(report), {flag:'wx'});
      console.log(report.status, 'ssh-easy-link/artifacts/verify/release-'+id+'.json');
    }
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
