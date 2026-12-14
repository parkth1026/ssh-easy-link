// AC-004: every --apply backs up first (v2: original bytes + owner/DACL + SHA256 + what was done); `backups` lists
// newest first with v1 marked not restorable; restore accepts only v2, puts bytes and DACL back (checked with an
// icacls readback on the real file system), and saves the current state before restoring.
import { afterEach, expect, test } from './harness.mjs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { icacls, managedBlock, run, sandbox } from './helpers.mjs';

let box;
afterEach(() => box?.cleanup());
const cli = args => run([...args, '--json'], { env: box.env });
const sha = bytes => createHash('sha256').update(bytes).digest('hex').toUpperCase();
const ICACLS = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'icacls.exe');

function setup() {
  box = sandbox(managedBlock('office', { ip: '192.0.2.10' }) + '\nHost hand\n    HostName 192.0.2.30\n');
  return box;
}

test('--apply 先写 v2 备份：原始字节、所有者/DACL、SHA256、做了什么', () => {
  setup();
  const original = fs.readFileSync(box.config);
  const r = cli(['connect', 'rename', '--alias', 'office', '--new-alias', '办公室电脑', '--apply']);
  expect(r.code).toBe(0);
  const manifest = JSON.parse(fs.readFileSync(path.join(r.json.Backup, 'manifest.json'), 'utf8'));
  expect(manifest.Version).toBe(2);
  expect(manifest.What).toContain('办公室电脑');
  const entry = manifest.Files.find(f => f.Path.toLowerCase() === box.config.toLowerCase());
  expect(entry.Existed).toBe(true);
  expect(entry.Sddl).toMatch(/^O:(?:S-1-\d+(?:-\d+)+|[A-Z]{2})G:.*D:/);
  expect(entry.Sha256).toBe(sha(original));
  expect(fs.readFileSync(path.join(r.json.Backup, entry.Copy)).equals(original)).toBe(true);
});

test('backups 按时间倒序；旧版 v1 备份标 restorable:false', () => {
  setup();
  const v1 = path.join(box.data, 'backups', '20200101-000000-old');
  fs.mkdirSync(v1, { recursive: true });
  fs.writeFileSync(path.join(v1, 'manifest.json'), JSON.stringify({ Files: [{ Path: 'C:\\ProgramData\\ssh\\sshd_config' }] }));
  const first = cli(['connect', 'rename', '--alias', 'office', '--new-alias', 'step1', '--apply']);
  // Backup folder names carry the second; wait so the two changes sort strictly.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1100);
  const second = cli(['connect', 'rename', '--alias', 'step1', '--new-alias', 'step2', '--apply']);
  const list = cli(['backups']);
  expect(list.code).toBe(0);
  const items = list.json.backups;
  expect(items.map(b => b.manifest)).toEqual([second.json.Backup, first.json.Backup, v1].map(dir => path.join(dir, 'manifest.json')));
  expect(items[0]).toMatchObject({ format: 2, restorable: true, files: ['~/.ssh/config'] });
  expect(items[0].what).toContain('step2');
  expect(items[2]).toMatchObject({ format: 1, restorable: false, what: null });
  const restoreV1 = cli(['connect', 'restore', '--manifest', items[2].manifest]);
  expect(restoreV1.code).toBe(1);
});

test('连续备份即使发生在同一秒，也按实际操作时间倒序', () => {
  setup();
  const expected = [];
  let alias = 'office';
  for (let i = 1; i <= 12; i++) {
    const next = `step${i}`;
    const change = cli(['connect', 'rename', '--alias', alias, '--new-alias', next, '--apply']);
    expect(change.code).toBe(0);
    expected.unshift(path.join(change.json.Backup, 'manifest.json'));
    alias = next;
  }
  const list = cli(['backups']);
  expect(list.code).toBe(0);
  expect(list.json.backups.map(b => b.manifest)).toEqual(expected);

  // Simulate existing v2 manifests, whose dates had second precision or were absent (the C# version).
  for (const [i, manifestPath] of expected.entries()) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (i % 2 === 0) delete manifest.Created;
    else manifest.Created = manifest.Created.replace(/\.\d{3}(?=[+-])/, '');
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  }
  const legacy = cli(['backups']);
  expect(legacy.code).toBe(0);
  expect(legacy.json.backups.map(b => b.manifest)).toEqual(expected);
  expect(legacy.json.backups.every(b => b.restorable)).toBe(true);
});

test('restore 只收本工具备份目录里的 manifest', () => {
  setup();
  const outside = path.join(box.root, 'manifest.json');
  fs.writeFileSync(outside, '{}');
  const r = cli(['connect', 'restore', '--manifest', outside]);
  expect(r.code).toBe(1);
  expect(r.json.Rows[0].Detail).toBe('只恢复当前操作员的本工具备份 manifest。');
});

test('restore 把字节和 DACL 恢复到改前，并先备份当前文件', () => {
  setup();
  // Give the file a distinctive DACL first: an extra read grant for BUILTIN\Users.
  expect(spawnSync(ICACLS, [box.config, '/grant', '*S-1-5-32-545:(R)'], { windowsHide: true }).status).toBe(0);
  const originalBytes = fs.readFileSync(box.config), originalAcl = icacls(box.config);
  expect(originalAcl).toContain('BUILTIN');
  const change = cli(['connect', 'rename', '--alias', 'office', '--new-alias', 'renamed', '--apply']);
  expect(change.code).toBe(0);
  // Then change the ACL behind the tool's back.
  expect(spawnSync(ICACLS, [box.config, '/remove:g', '*S-1-5-32-545'], { windowsHide: true }).status).toBe(0);
  const changedBytes = fs.readFileSync(box.config);
  expect(changedBytes.equals(originalBytes)).toBe(false);
  expect(icacls(box.config)).not.toBe(originalAcl);

  const manifest = path.join(change.json.Backup, 'manifest.json');
  const plan = cli(['connect', 'restore', '--manifest', manifest]);
  expect(plan.code).toBe(2);
  expect(plan.json.Rows.some(r => r.Detail.includes('不等于系统完整回滚'))).toBe(true);
  expect(fs.readFileSync(box.config).equals(changedBytes)).toBe(true);

  const r = cli(['connect', 'restore', '--manifest', manifest, '--apply']);
  expect(r.code).toBe(0);
  expect(fs.readFileSync(box.config).equals(originalBytes)).toBe(true);
  expect(icacls(box.config)).toBe(originalAcl);
  // The state before restoring was saved first.
  const before = JSON.parse(fs.readFileSync(path.join(r.json.Backup, 'manifest.json'), 'utf8'));
  expect(before.Version).toBe(2);
  expect(before.Files[0].Sha256).toBe(sha(changedBytes));
});
