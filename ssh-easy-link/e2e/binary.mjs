import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dist, runID } from '../scripts/dist.mjs';

const exe = path.join(dist, process.platform === 'win32' ? 'ssh-easy-link-e2etest.exe' : 'ssh-easy-link-e2etest');
let built = false;

export function ensureE2EBinary() {
  if (!runID && (!built || !existsSync(exe))) {
    execFileSync(process.execPath, ['scripts/build.mjs', '--e2etest', '--if-needed'], {
      cwd: fileURLToPath(new URL('..', import.meta.url)), windowsHide: true,
    });
    built = true;
  }
  if (!existsSync(exe)) throw new Error('缺少端到端测试程序');
  return exe;
}
