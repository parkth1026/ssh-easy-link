// AC-003: reading and rewriting ~/.ssh/config matches the locked golden data byte for byte.
import { afterEach, expect, test } from './harness.mjs';
import fs from 'node:fs';
import { fixture, managedBlock, readFixture, run, sandbox } from './helpers.mjs';

let box;
afterEach(() => box?.cleanup());
const input = () => readFixture('input', 'm1', 'ssh_config');

test('connect list --json 与 list.json 的 hosts 一致', () => {
  box = sandbox(input());
  const r = run(['connect', 'list', '--json'], { env: box.env });
  expect(r.code).toBe(0);
  expect(r.json.hosts).toEqual(JSON.parse(fs.readFileSync(fixture('expected', 'm1', 'list.json'), 'utf8')).hosts);
});

test('rename 原地改写，与 after-rename.ssh_config 逐字节相同', () => {
  box = sandbox(input());
  const r = run(['connect', 'rename', '--alias', 'win-192-168-1-220', '--new-alias', '办公室电脑', '--apply', '--json'], { env: box.env });
  expect(r.code).toBe(0);
  expect(Buffer.compare(fs.readFileSync(box.config), readFixture('expected', 'm1', 'after-rename.ssh_config'))).toBe(0);
});

test('adopt 原地加标记，与 after-adopt.ssh_config 逐字节相同', () => {
  box = sandbox(input());
  const r = run(['connect', 'adopt', '--alias', 'build-server', '--apply', '--json'], { env: box.env });
  expect(r.code).toBe(0);
  expect(Buffer.compare(fs.readFileSync(box.config), readFixture('expected', 'm1', 'after-adopt.ssh_config'))).toBe(0);
});

test('CRLF 文件改名后仍是 CRLF，其余字节不变', () => {
  const crlf = input().toString('utf8').replace(/\n/g, '\r\n');
  box = sandbox(crlf);
  const r = run(['connect', 'rename', '--alias', 'win-192-168-1-220', '--new-alias', '办公室电脑', '--apply', '--json'], { env: box.env });
  expect(r.code).toBe(0);
  const expected = readFixture('expected', 'm1', 'after-rename.ssh_config').toString('utf8').replace(/\n/g, '\r\n');
  const written = fs.readFileSync(box.config);
  expect(written.toString('utf8')).toBe(expected);
  expect(written.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))).toBe(false); // UTF-8 without BOM
});

// Alias rules are checked against a config holding a single connection, so no name is already taken.
const single = () => managedBlock('golden-test', { ip: '192.0.2.10' });
const aliases = JSON.parse(fs.readFileSync(fixture('input', 'm1', 'aliases.json'), 'utf8'));

test.each(aliases.valid)('合法别名被接受：%p', name => {
  box = sandbox(single());
  const r = run(['connect', 'rename', '--alias', 'golden-test', '--new-alias', name, '--json'], { env: box.env });
  expect(r.code).toBe(2);
  expect(r.json.Executed).toBe(false);
});

test.each(aliases.invalid)('非法别名在计划阶段就被拒绝：%p', name => {
  box = sandbox(single());
  const before = fs.readFileSync(box.config);
  const r = run(['connect', 'rename', '--alias', 'golden-test', '--new-alias', name, '--json'], { env: box.env });
  expect(r.code).toBe(1);
  expect(r.json.Rows.some(row => row.State === 'PLAN')).toBe(false);
  expect(r.json.Meta.code).toBe('INVALID_FIELD');
  expect(fs.readFileSync(box.config).equals(before)).toBe(true);
});
