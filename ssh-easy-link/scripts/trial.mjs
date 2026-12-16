import { dist as DIST_DIR, runID } from './dist.mjs';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE_DIR = path.resolve(SCRIPT_DIR, '..');
const URL_RX = /^http:\/\/127\.0\.0\.1:(\d+)\/#t=[A-Za-z0-9_-]+$/;

const hold = process.argv.includes('--hold');
const noBrowser = process.argv.includes('--no-browser');

function resolveTargetBinary() {
  if (process.platform === 'win32') return path.join(DIST_DIR, 'ssh-easy-link.exe');
  if (process.platform === 'darwin') return path.join(DIST_DIR, 'ssh-easy-link-darwin-arm64');
  return path.join(DIST_DIR, 'ssh-easy-link-linux-x64');
}

function ensureFreshBuild() {
  const buildArgs = [path.join(SCRIPT_DIR, 'build.mjs'), '--if-needed'];
  if (process.platform !== 'win32') buildArgs.push('--all');
  const r = spawnSync(process.execPath, buildArgs, {
    cwd: PACKAGE_DIR,
    stdio: 'ignore',
    windowsHide: true,
  });
  if (r.status !== 0) {
    console.error('构建失败，请检查构建环境。');
    process.exit(1);
  }
}

if (!runID) ensureFreshBuild();
const exe = resolveTargetBinary();
if (!fs.existsSync(exe)) {
  console.error('找不到构建产物，请重新构建。');
  process.exit(1);
}

const env = { ...process.env, SSH_EASY_LINK_TRIAL: '1' };
if (noBrowser) {
  env.SSH_EASY_LINK_NO_BROWSER = '1';
} else {
  delete env.SSH_EASY_LINK_NO_BROWSER;
}

const child = spawn(exe, [], {
  cwd: PACKAGE_DIR,
  env,
  detached: true,
  windowsHide: true,
  stdio: ['ignore', 'pipe', 'ignore'],
});

const failures = new Map([
  [21, '旧试用实例正在执行任务，请完成任务后重试。'],
  [22, '旧试用实例仍有页面打开。请保存内容，在旧页面点击“退出程序”后重试。'],
  [23, '旧版不支持安全替换。请完成任务并关闭旧版所有页面，等待约 60 秒后重试。'],
]);
let failure = '无法启动试用实例，请稍后重试。';

function launch() {
  return new Promise((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => {
      failure = '启动超时，请稍后重试。';
      reject();
    }, 15_000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      buffer += chunk;
      if (!buffer.includes('\n')) return;
      clearTimeout(timer);
      const line = buffer.trim();
      if (URL_RX.test(line)) resolve(new URL(line));
      else reject();
    });
    child.once('error', () => { clearTimeout(timer); reject(); });
    child.once('close', code => {
      clearTimeout(timer);
      failure = failures.get(code) ?? failure;
      reject();
    });
  });
}

const interrupt = new AbortController();
if (hold) {
  process.on('SIGINT', () => interrupt.abort());
  process.on('SIGTERM', () => interrupt.abort());
}

try {
  const url = await launch();
  const options = { redirect: 'error', signal: AbortSignal.timeout(5000) };
  failure = '回环首页健康检查失败。';
  const root = await fetch(url.origin, options);
  if (root.status !== 200 || !(await root.text()).includes('SSH 简易连接')) throw new Error();

  failure = '无法确认试用实例进程。';
  const headers = { 'X-Token': url.hash.slice(3), 'Content-Type': 'application/json' };
  const probe = async () => {
    const res = await fetch(url.origin + '/api/instance/trial', {
      ...options, headers, signal: AbortSignal.timeout(2000),
    });
    if (res.ok) return (await res.json()).pid;
    return null;
  };
  const pid = await probe();
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error();
  console.log(JSON.stringify({ ready: true, pid, origin: url.origin }));

  if (hold) {
    const owned = pid === child.pid;
    const exited = new Promise(resolve => {
      if (child.exitCode !== null || child.signalCode !== null) resolve();
      else child.once('exit', resolve);
    });
    if (owned && !interrupt.signal.aborted) {
      await Promise.race([exited, new Promise(resolve => interrupt.signal.addEventListener('abort', resolve, { once: true }))]);
    }
    while (!owned && !interrupt.signal.aborted) {
      await delay(500, undefined, { signal: interrupt.signal }).catch(() => {});
      if (interrupt.signal.aborted || await probe().catch(() => null) !== pid) break;
    }
    if (interrupt.signal.aborted && owned && child.exitCode === null && child.signalCode === null) {
      failure = '未能确认程序退出，请在页面中退出。';
      const res = await fetch(url.origin + '/api/instance/stop', {
        ...options, headers, method: 'POST', body: '{}', signal: AbortSignal.timeout(5000),
      });
      if (res.status === 409) failure = '任务仍在执行，程序继续运行。请完成后在页面中退出。';
      if (!res.ok || !(await res.json()).stopped) throw new Error();
      await exited;
    }
  }
} catch {
  console.error(failure);
  process.exitCode = 1;
} finally {
  child.stdout.destroy();
  child.unref();
}
