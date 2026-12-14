import { expect, test } from '../m1/harness.mjs';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { PACKAGE } from '../m1/helpers.mjs';

import { dist as DIST, runID } from '../../scripts/dist.mjs';
const WIN_BIN = path.join(DIST, 'ssh-easy-link.exe');
const LINUX_BIN = path.join(DIST, 'ssh-easy-link-linux-x64');
const LINUX_ARM64_BIN = path.join(DIST, 'ssh-easy-link-linux-arm64');
const MAC_BIN = path.join(DIST, 'ssh-easy-link-darwin-arm64');

function ensureAllBuilt() {
  if (runID) return;
  const r = spawnSync(process.execPath, [path.join(PACKAGE, 'scripts', 'build.mjs'), '--all', '--if-needed'], {
    cwd: PACKAGE,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (r.status !== 0) {
    throw new Error(`三平台构建失败（退出码 ${r.status}）：\n${r.stderr || r.stdout}`);
  }
}

test('AC-001 Windows 产物为 x64 PE GUI 子系统单文件并内嵌网页资源', () => {
  ensureAllBuilt();
  const bytes = fs.readFileSync(WIN_BIN);
  expect(bytes.length).toBeGreaterThan(2 * 1024 * 1024);
  expect(bytes.toString('latin1', 0, 2)).toBe('MZ');
  const peOffset = bytes.readUInt32LE(0x3c);
  expect(bytes.toString('latin1', peOffset, peOffset + 4)).toBe('PE\0\0');
  const machine = bytes.readUInt16LE(peOffset + 4);
  expect(machine).toBe(0x8664);
  const optionalMagic = bytes.readUInt16LE(peOffset + 24);
  expect(optionalMagic).toBe(0x020b);
  const subsystem = bytes.readUInt16LE(peOffset + 24 + 68);
  expect(subsystem).toBe(2);
  expect(bytes.includes(Buffer.from('<!doctype html>', 'utf8')) || bytes.includes(Buffer.from('<!DOCTYPE html>', 'utf8'))).toBe(true);
});

test('AC-001 Linux 产物为 64 位小端 ELF x86-64 单文件并内嵌网页资源', () => {
  ensureAllBuilt();
  const bytes = fs.readFileSync(LINUX_BIN);
  expect(bytes.length).toBeGreaterThan(2 * 1024 * 1024);
  expect(bytes[0]).toBe(0x7f);
  expect(bytes.toString('latin1', 1, 4)).toBe('ELF');
  expect(bytes[4]).toBe(2);
  expect(bytes[5]).toBe(1);
  const eType = bytes.readUInt16LE(16);
  expect([2, 3].includes(eType)).toBe(true);
  const eMachine = bytes.readUInt16LE(18);
  expect(eMachine).toBe(0x3e);
  expect(bytes.includes(Buffer.from('<!doctype html>', 'utf8')) || bytes.includes(Buffer.from('<!DOCTYPE html>', 'utf8'))).toBe(true);
});

test('AC-001 Linux arm64 产物为 64 位小端 ELF aarch64 单文件并内嵌网页资源', () => {
  ensureAllBuilt();
  const bytes = fs.readFileSync(LINUX_ARM64_BIN);
  expect(bytes.length).toBeGreaterThan(2 * 1024 * 1024);
  expect(bytes[0]).toBe(0x7f);
  expect(bytes.toString('latin1', 1, 4)).toBe('ELF');
  expect(bytes[4]).toBe(2);
  expect(bytes[5]).toBe(1);
  const eType = bytes.readUInt16LE(16);
  expect([2, 3].includes(eType)).toBe(true);
  const eMachine = bytes.readUInt16LE(18);
  expect(eMachine).toBe(0xb7);
  expect(bytes.includes(Buffer.from('<!doctype html>', 'utf8')) || bytes.includes(Buffer.from('<!DOCTYPE html>', 'utf8'))).toBe(true);
});

test('AC-001 macOS 产物为 64 位 Mach-O arm64 可执行单文件并内嵌网页资源', () => {
  ensureAllBuilt();
  const bytes = fs.readFileSync(MAC_BIN);
  expect(bytes.length).toBeGreaterThan(2 * 1024 * 1024);
  const magic = bytes.readUInt32LE(0);
  expect(magic).toBe(0xfeedfacf);
  const cpuType = bytes.readUInt32LE(4);
  expect(cpuType).toBe(0x0100000c);
  const fileType = bytes.readUInt32LE(12);
  expect(fileType).toBe(2);
  expect(bytes.includes(Buffer.from('<!doctype html>', 'utf8')) || bytes.includes(Buffer.from('<!DOCTYPE html>', 'utf8'))).toBe(true);
});
