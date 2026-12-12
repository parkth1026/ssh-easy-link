import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE_DIR = path.resolve(SCRIPT_DIR, '..');
const DIST_DIR = path.join(PACKAGE_DIR, 'dist');
const URL_RX = /^http:\/\/127\.0\.0\.1:(\d+)\/#t=[A-Za-z0-9_-]+$/;

const hold = process.argv.includes('--hold');
const noBrowser = process.argv.includes('--no-browser');
const isSandboxed = Boolean(process.env.SSH_EASY_LINK_DATA || process.env.SSH_EASY_LINK_HOME);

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
    stdio: 'inherit',
    windowsHide: true,
  });
  if (r.status !== 0) {
    process.exit(r.status ?? 1);
  }
}

function stopStaleInstances() {
  if (isSandboxed) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill.exe', ['/F', '/IM', 'ssh-easy-link.exe'], {
      stdio: 'ignore',
      windowsHide: true,
    });
  } else {
    spawnSync('pkill', ['-f', resolveTargetBinary()], { stdio: 'ignore' });
  }
}

ensureFreshBuild();
const exe = resolveTargetBinary();
if (!fs.existsSync(exe)) {
  console.error(`找不到构建产物：${exe}`);
  process.exit(1);
}

stopStaleInstances();

const env = { ...process.env };
if (noBrowser) {
  env.SSH_EASY_LINK_NO_BROWSER = '1';
} else {
  delete env.SSH_EASY_LINK_NO_BROWSER;
}

const child = spawn(exe, [], {
  cwd: PACKAGE_DIR,
  env,
  detached: !hold,
  windowsHide: true,
  stdio: ['ignore', 'pipe', 'pipe'],
});

const launchUrl = await new Promise((resolve, reject) => {
  let stdoutBuf = '';
  let stderrBuf = '';
  const timer = setTimeout(() => {
    reject(new Error(`启动超时（15s），未收到本地回环地址。\nstderr: ${stderrBuf}`));
  }, 15_000);

  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    stdoutBuf += chunk;
    for (const rawLine of stdoutBuf.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (URL_RX.test(line)) {
        clearTimeout(timer);
        resolve(line);
        return;
      }
    }
  });
  child.stderr.on('data', chunk => {
    stderrBuf += chunk;
  });
  child.on('error', err => {
    clearTimeout(timer);
    reject(err);
  });
  child.on('exit', code => {
    clearTimeout(timer);
    reject(new Error(`进程提前退出（code=${code}）。\nstdout: ${stdoutBuf}\nstderr: ${stderrBuf}`));
  });
});

const parsed = new URL(launchUrl);
const rootRes = await fetch(`${parsed.origin}/`);
const rootHtml = await rootRes.text();
if (rootRes.status !== 200 || !rootHtml.includes('SSH 简易连接')) {
  child.kill();
  throw new Error(`回环首页健康检查失败（HTTP ${rootRes.status}）。`);
}

console.log(
  JSON.stringify({
    ready: true,
    pid: child.pid,
    origin: parsed.origin,
    url: launchUrl,
  }),
);

if (hold) {
  const forwardStop = () => {
    try {
      child.kill();
    } catch {}
  };
  process.on('SIGINT', forwardStop);
  process.on('SIGTERM', forwardStop);
  await new Promise(resolve => child.on('exit', resolve));
} else {
  child.stdout.destroy();
  child.stderr.destroy();
  child.unref();
}
