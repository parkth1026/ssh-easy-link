import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { findGoBinary } from '../../ssh-easy-link/scripts/guardrails.mjs';

const cwd = fileURLToPath(new URL('../../ssh-easy-link/', import.meta.url));
const windows = process.platform === 'win32';
const args = ['ci', '--ignore-scripts', '--no-audit', '--no-fund'];
const install = spawnSync(
  windows ? 'cmd.exe' : 'npm',
  windows ? ['/d', '/s', '/c', 'npm ' + args.join(' ')] : args,
  { cwd, stdio: 'inherit', windowsHide: true },
);

if (install.status !== 0) {
  if (install.error) console.error(install.error.message);
  process.exitCode = install.status ?? 1;
} else {
  try {
    const go = findGoBinary();
    const version = spawnSync(go, ['version'], { cwd, encoding: 'utf8', windowsHide: true });
    if (version.status !== 0) throw new Error('无法在项目目录运行 go version，请检查 go.mod 要求的 Go 版本。');
    console.log(`[setup] ${version.stdout.trim()}`);
  } catch (error) {
    console.warn(`[setup] WARN ${error.message} https://go.dev/dl/`);
  }
  if (!existsSync(new URL('../../ssh-easy-link/internal/web/dist/index.html', import.meta.url))) {
    console.log('[setup] 首次运行测试或门禁前，请执行 ./run build 生成内嵌网页资源。');
  }
}
