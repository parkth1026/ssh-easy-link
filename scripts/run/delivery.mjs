import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true });
const required = [
  'setup', 'prod.web', 'prod.web.hold', 'build', 'build.all', 'check.types',
  'gate', 'gate.precommit', 'test.go', 'test.fast', 'test', 'test.e2e',
  'verify.instance', 'verify.ssh', 'verify.release', 'gate.delivery',
];

function check(dir) {
  if (!git('ls-files', '--stage', '--', 'run').startsWith('100755 ')) throw new Error('run 缺少可执行位');
  git('checkout-index', '--all', '--prefix=' + dir.replaceAll('\\', '/') + '/');
  function need(file) {
    if (!fs.statSync(path.join(dir, file), { throwIfNoEntry: false })?.isFile()) throw new Error('暂存区缺少 ' + file);
  }
  for (const file of ['run', 'run.cmd', 'run.schema.json', 'run.toml', 'scripts/run.mjs', 'scripts/vendor/toml/LICENSE',
    'ssh-easy-link/package-lock.json', 'ssh-easy-link/package.json', 'ssh-easy-link/e2e/binary.mjs',
    'ssh-easy-link/playwright.config.mjs', 'ssh-easy-link/internal/engine/terminal_shell.go', 'ssh-easy-link/web/TerminalSettings.tsx']) need(file);
  for (const name of ['build', 'dist', 'guardrails', 'trial', 'test-suite', 'test-go', 'verification',
    'verification-child', 'verification-playwright', 'verification-report', 'verify-instance', 'verify']) {
    need('ssh-easy-link/scripts/' + name + '.mjs');
  }
  const { actions } = JSON.parse(execFileSync(process.execPath, ['scripts/run.mjs', '--json'], {
    cwd: dir, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  }));
  const { scripts } = JSON.parse(fs.readFileSync(path.join(dir, 'ssh-easy-link/package.json'), 'utf8'));
  for (const id of required) {
    const action = actions.find(entry => entry.id === id);
    if (!action) throw new Error('暂存区缺少动作 ' + id);
    const [command, ...args] = action.run;
    if (command === 'node') need(args[0]);
    if (command === 'npm' && !Object.hasOwn(scripts, args.at(-1))) throw new Error('缺少 npm 命令 ' + id);
  }
  console.log('[delivery] PASS ' + required.length + ' 项入口和暂存文件检查通过');
}

const tmp = path.resolve(os.tmpdir());
const dir = fs.mkdtempSync(path.join(tmp, 'sel-index-'));
try {
  check(dir);
} catch (error) {
  console.error('[delivery] FAIL', error.status == null ? error.message : '从暂存区检出或加载入口失败');
  process.exitCode = 1;
} finally {
  if (path.dirname(dir) !== tmp || !path.basename(dir).startsWith('sel-index-')) throw new Error('临时目录无效');
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}
