import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export function writeTotals(name, totals) {
  const dir = process.env.SSH_EASY_LINK_EVIDENCE;
  if (dir) fs.writeFileSync(path.join(dir, name + '.json'), JSON.stringify(totals));
}

export async function measuredChild(command, args, options, kind) {
  if (!process.env.SSH_EASY_LINK_EVIDENCE || !kind) {
    return await new Promise(resolve => {
      const child = spawn(command, args, { ...options, stdio: 'inherit' });
      child.on('error', () => resolve(1));
      child.on('close', code => resolve(code ?? 1));
    });
  }
  const totals = { total: 0, passed: 0, failed: 0, skipped: 0 };
  let pending = '';
  function line(value) {
    if (kind === 'go') {
      try {
        const item = JSON.parse(value);
        if (item.Test && ['pass', 'fail', 'skip'].includes(item.Action)) {
          totals.total++;
          totals[{ pass: 'passed', fail: 'failed', skip: 'skipped' }[item.Action]]++;
        }
      } catch {}
    } else {
      const match = /^# (tests|pass|fail|skipped) (\d+)\s*$/.exec(value);
      if (match) totals[{ tests: 'total', pass: 'passed', fail: 'failed', skipped: 'skipped' }[match[1]]] = Number(match[2]);
    }
  }
  const code = await new Promise(resolve => {
    const child = spawn(command, args, { ...options, stdio: ['inherit', 'pipe', 'inherit'] });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      process.stdout.write(chunk);
      pending += chunk;
      const lines = pending.split('\n');
      pending = lines.pop();
      for (const value of lines) line(value.trimEnd());
    });
    child.on('error', () => resolve(1));
    child.on('close', code => resolve(code ?? 1));
  });
  line(pending);
  writeTotals(kind, { ...totals, exitCode: code });
  return code;
}
