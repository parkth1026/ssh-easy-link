import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(PACKAGE, 'dist');
const WEB_ENTRY = path.join(PACKAGE, 'web', 'index.html');
const EMBED_DIST = path.join(PACKAGE, 'internal', 'web', 'dist');

function findGo() {
  const onPath = spawnSync('go', ['version'], { encoding: 'utf8', windowsHide: true });
  if (onPath.status === 0) return 'go';
  const installed = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Go', 'bin', 'go.exe');
  if (fs.existsSync(installed)) return installed;
  throw new Error('找不到 Go 工具链：请安装 Go（winget install GoLang.Go）。');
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
  const args = ['build', '-trimpath'];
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
  console.log(`已生成 ${path.relative(PACKAGE, out)}`);
}

const go = findGo();
buildWeb();
fs.mkdirSync(DIST, { recursive: true });
buildGo(go, 'windows', 'amd64', path.join(DIST, 'ssh-easy-link.exe'), '-s -w -H=windowsgui');

if (process.argv.includes('--e2etest')) {
  const isWin = process.platform === 'win32';
  const goos = isWin ? 'windows' : process.platform === 'darwin' ? 'darwin' : 'linux';
  const goarch = process.arch === 'arm64' ? 'arm64' : 'amd64';
  const outName = isWin ? 'ssh-easy-link-e2etest.exe' : 'ssh-easy-link-e2etest';
  const ldflags = isWin ? '-s -w -H=windowsgui' : '-s -w';
  buildGo(go, goos, goarch, path.join(DIST, outName), ldflags, 'e2etest');
}

if (process.argv.includes('--all')) {
  for (const [goos, goarch] of [['linux', 'amd64'], ['darwin', 'arm64']]) {
    buildGo(go, goos, goarch, path.join(DIST, `ssh-easy-link-${goos}-${goarch}`), '-s -w');
  }
}
