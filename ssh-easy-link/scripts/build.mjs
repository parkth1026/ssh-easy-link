// Builds the single-file program with the Go toolchain (zero npm dependencies).
//   node scripts/build.mjs          → dist/ssh-easy-link.exe (windows/amd64, GUI subsystem: no console on double click)
//   node scripts/build.mjs --all    → also cross-compiles linux/darwin to check they still build (they refuse to run)
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(PACKAGE, 'dist');

function findGo() {
  const onPath = spawnSync('go', ['version'], { encoding: 'utf8', windowsHide: true });
  if (onPath.status === 0) return 'go';
  const installed = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Go', 'bin', 'go.exe');
  if (fs.existsSync(installed)) return installed;
  throw new Error('找不到 Go 工具链：请安装 Go（winget install GoLang.Go）。');
}

function build(go, goos, goarch, out, ldflags) {
  const r = spawnSync(go, ['build', '-trimpath', '-ldflags', ldflags, '-o', out, './cmd/ssh-easy-link'], {
    cwd: PACKAGE, stdio: 'inherit', windowsHide: true, env: { ...process.env, GOOS: goos, GOARCH: goarch, CGO_ENABLED: '0' },
  });
  if (r.status !== 0) throw new Error(`go build ${goos}/${goarch} 失败（退出码 ${r.status}）。`);
  console.log(`已生成 ${path.relative(PACKAGE, out)}`);
}

const go = findGo();
fs.mkdirSync(DIST, { recursive: true });
build(go, 'windows', 'amd64', path.join(DIST, 'ssh-easy-link.exe'), '-s -w -H=windowsgui');
if (process.argv.includes('--all')) {
  for (const [goos, goarch] of [['linux', 'amd64'], ['darwin', 'arm64']])
    build(go, goos, goarch, path.join(DIST, `ssh-easy-link-${goos}-${goarch}`), '-s -w');
}
