import { dist as DIST, production } from './dist.mjs';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertStaticGuardrails, findGoBinary } from './guardrails.mjs';

const PACKAGE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(PACKAGE, '..');
const LOCK = path.join(production, '.build.lock');
const WEB_ENTRY = path.join(PACKAGE, 'web', 'index.html');
const EMBED_DIST = path.join(PACKAGE, 'internal', 'web', 'dist');
const SOURCE_DIRS = ['cmd', 'internal', 'web'].map(d => path.join(PACKAGE, d));
const SLEEP_ARRAY = new Int32Array(new SharedArrayBuffer(4));

function sleepMs(ms) {
  Atomics.wait(SLEEP_ARRAY, 0, 0, ms);
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function newestSourceMtime() {
  let newest = 0;
  for (const dir of SOURCE_DIRS) {
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir, { recursive: true })) {
      const rel = String(entry);
      if (rel.startsWith(`web${path.sep}dist`) || rel.endsWith('.gitkeep')) continue;
      const full = path.join(dir, rel);
      const st = fs.statSync(full);
      if (st.isFile()) newest = Math.max(newest, st.mtimeMs);
    }
  }
  return newest;
}

function isFresh(targetPath, minMtime) {
  return fs.existsSync(targetPath) && fs.statSync(targetPath).mtimeMs >= minMtime;
}

function acquireBuildLock() {
  fs.mkdirSync(DIST, { recursive: true });
  const deadline = Date.now() + 180_000;
  let waited = false;
  while (true) {
    try {
      const fd = fs.openSync(LOCK, 'wx');
      fs.writeFileSync(fd, String(process.pid), 'utf8');
      fs.closeSync(fd);
      return waited;
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
      waited = true;
      try {
        const raw = fs.readFileSync(LOCK, 'utf8').trim();
        const pid = Number.parseInt(raw, 10);
        if (raw !== '' && !isProcessAlive(pid)) {
          fs.unlinkSync(LOCK);
          continue;
        }
        if (raw === '' && Date.now() - fs.statSync(LOCK).mtimeMs > 5000) {
          fs.unlinkSync(LOCK);
          continue;
        }
      } catch {}
      if (Date.now() >= deadline) {
        throw new Error('等待构建锁超时（dist/.build.lock）。');
      }
      sleepMs(100);
    }
  }
}
function buildWeb() {
  if (!fs.existsSync(WEB_ENTRY)) return;
  const viteCli = path.join(PACKAGE, 'node_modules', 'vite', 'bin', 'vite.js');
  if (!fs.existsSync(viteCli)) {
    throw new Error('找不到 Vite 构建工具：请先在 ssh-easy-link 目录执行 npm ci。');
  }
  const r = spawnSync(process.execPath, [viteCli, 'build'], {
    cwd: PACKAGE,
    stdio: 'inherit',
    windowsHide: true,
  });
  if (r.status !== 0) {
    throw new Error(`前端构建失败（退出码 ${r.status}）。`);
  }
  fs.mkdirSync(EMBED_DIST, { recursive: true });
  fs.writeFileSync(path.join(EMBED_DIST, '.gitkeep'), '', 'utf8');
}

function buildGo(go, goos, goarch, out, ldflags, tags = '') {
  const args = ['build', '-trimpath', '-buildvcs=false'];
  if (tags) args.push('-tags', tags);
  args.push('-ldflags', ldflags, '-o', out, './cmd/ssh-easy-link');
  const r = spawnSync(go, args, {
    cwd: PACKAGE,
    stdio: 'inherit',
    windowsHide: true,
    env: { ...process.env, GOOS: goos, GOARCH: goarch, CGO_ENABLED: '0' },
  });
  if (r.status !== 0) {
    throw new Error(`go build ${goos}/${goarch}${tags ? ` (${tags})` : ''} 失败（退出码 ${r.status}）。`);
  }
  if (process.platform === 'win32' && goos === 'windows') {
    spawnSync(out, ['--version'], { stdio: 'ignore', windowsHide: true });
  }
  console.log(`已生成 ${path.relative(PACKAGE, out)}`);
}

function ensureGitHooksConfigured() {
  if (process.env.CI) return;
  const hooksDir = path.join(REPO_ROOT, '.githooks');
  const gitMarker = path.join(REPO_ROOT, '.git');
  if (!fs.existsSync(hooksDir) || !fs.existsSync(gitMarker)) return;
  const cur = spawnSync('git', ['config', '--get', 'core.hooksPath'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (cur.status === 0 && cur.stdout.trim() === '.githooks') return;
  spawnSync('git', ['config', '--local', 'core.hooksPath', '.githooks'], {
    cwd: REPO_ROOT,
    windowsHide: true,
  });
}

const waited = acquireBuildLock();
try {
  ensureGitHooksConfigured();
  assertStaticGuardrails();
  const skipFresh = waited || process.argv.includes('--if-needed');
  const srcMtime = skipFresh ? newestSourceMtime() : 0;
  const go = findGoBinary();

  const targets = [
    ['windows', 'amd64', path.join(DIST, 'ssh-easy-link.exe'), '-s -w -H=windowsgui', ''],
  ];
  if (process.argv.includes('--e2etest')) {
    const isWin = process.platform === 'win32';
    const goos = isWin ? 'windows' : process.platform === 'darwin' ? 'darwin' : 'linux';
    const goarch = process.arch === 'arm64' ? 'arm64' : 'amd64';
    const outName = isWin ? 'ssh-easy-link-e2etest.exe' : 'ssh-easy-link-e2etest';
    const ldflags = isWin ? '-s -w -H=windowsgui' : '-s -w';
    targets.push([goos, goarch, path.join(DIST, outName), ldflags, 'e2etest']);
  }
  if (process.argv.includes('--all')) {
    fs.rmSync(path.join(DIST, 'ssh-easy-link-linux-amd64'), { force: true });
    targets.push(
      ['linux', 'amd64', path.join(DIST, 'ssh-easy-link-linux-x64'), '-s -w', ''],
      ['linux', 'arm64', path.join(DIST, 'ssh-easy-link-linux-arm64'), '-s -w', ''],
      ['darwin', 'arm64', path.join(DIST, 'ssh-easy-link-darwin-arm64'), '-s -w', ''],
    );
  }

  const pending = skipFresh ? targets.filter(([, , out]) => !isFresh(out, srcMtime)) : targets;
  if (pending.length > 0) {
    const embedIndex = path.join(EMBED_DIST, 'index.html');
    if (!skipFresh || !isFresh(embedIndex, srcMtime)) {
      buildWeb();
    }
    for (const [goos, goarch, out, ldflags, tags] of pending) {
      buildGo(go, goos, goarch, out, ldflags, tags);
    }
  }
} finally {
  try {
    fs.unlinkSync(LOCK);
  } catch {}
}
