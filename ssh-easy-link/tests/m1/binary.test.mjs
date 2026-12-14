// AC-006: the built single-file exe is a GUI-subsystem program (no console window on double click) whose stdout an AI
// caller can still read completely through a pipe, with the documented exit codes. Run after `node scripts/build.mjs`.
import { afterEach, beforeAll, expect, test } from './harness.mjs';
import fs from 'node:fs';
import { EXE, managedBlock, run, sandbox } from './helpers.mjs';

let box;
beforeAll(() => {
  if (!fs.existsSync(EXE)) throw new Error('缺少 dist/ssh-easy-link.exe：先运行 node scripts/build.mjs。');
});
afterEach(() => box?.cleanup());

test('PE 可选头 Subsystem = 2（GUI）', () => {
  const bytes = fs.readFileSync(EXE);
  expect(bytes.toString('latin1', 0, 2)).toBe('MZ');
  const pe = bytes.readUInt32LE(0x3c);
  expect(bytes.toString('latin1', pe, pe + 4)).toBe('PE\0\0');
  expect(bytes.readUInt16LE(pe + 24 + 68)).toBe(2);
});

test('--version 与 package.json 版本一致', () => {
  const pkg = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  const r = run(['--version'], { exe: EXE });
  expect(r.code).toBe(0);
  expect(r.stdout.trim()).toBe(`ssh-easy-link ${pkg.version}`);
});

test('--help：打印用法，退出码 0', () => {
  const r = run(['--help'], { exe: EXE });
  expect(r.code).toBe(0);
  expect(r.stdout).toContain('connect list');
});

test('管道读到完整合法 JSON，退出码 0 / 2 / 1 正确', () => {
  box = sandbox(managedBlock('office', { ip: '192.0.2.10' }));
  const list = run(['connect', 'list', '--json'], { exe: EXE, env: box.env });
  expect(list.code).toBe(0);
  expect(list.json.hosts).toEqual([{ alias: 'office', ip: '192.0.2.10', port: 22, user: 'xiaoming', os: 'windows', managed: true, lastTest: null }]);

  const plan = run(['connect', 'rename', '--alias', 'office', '--new-alias', '办公室电脑', '--json'], { exe: EXE, env: box.env });
  expect(plan.code).toBe(2);
  expect(plan.json).toMatchObject({ SchemaVersion: 2, Role: 'connect', Action: 'rename', Executed: false, Success: true });
  expect(plan.json.Rows.filter(r => r.State === 'PLAN').length).toBe(2);

  const bad = run(['connect', 'bogus', '--json'], { exe: EXE, env: box.env });
  expect(bad.code).toBe(1);
  expect(bad.json.Rows[0]).toMatchObject({ Stage: '参数/环境错误', State: 'FAIL' });

  // A larger report (many rows, non-ASCII text) must also arrive whole.
  const check = run(['connect', 'check', '--json'], { exe: EXE, env: box.env });
  expect(check.json).not.toBeNull();
  expect(check.json.Rows.length).toBeGreaterThan(2);
});
