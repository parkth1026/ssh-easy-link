import { afterEach, expect, test } from '../m1/harness.mjs';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { ensureBuiltExe, PACKAGE, startSandboxWeb } from './helpers.mjs';

let ctx;
afterEach(async () => {
  await ctx?.cleanup();
  ctx = null;
});

function readRecordedClipboard(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map(line => JSON.parse(line));
}

test('POST /api/clipboard 写入最终命令与 ExcludeClipboardContentFromMonitorProcessing 标志', async () => {
  ctx = await startSandboxWeb('');
  const res = await ctx.request('/api/clipboard', {
    body: { text: 'ssh 办公室电脑', purpose: 'final' },
  });
  expect(res.status).toBe(200);
  expect(res.json).toEqual({ ok: true });

  const entries = readRecordedClipboard(ctx.clipboardFile);
  expect(entries.length).toBe(1);
  expect(entries[0].text).toBe('ssh 办公室电脑');
  expect(entries[0].purpose).toBe('final');
  expect(entries[0].formats).toContain('ExcludeClipboardContentFromMonitorProcessing');
  expect(entries[0].formats).toContain('CanIncludeInClipboardHistory');
  expect(entries[0].formats).toContain('CanUploadToCloudClipboard');
});

test('POST /api/clipboard 拒绝非 final 用途、空文本与含 NUL 字节输入，不触发写入', async () => {
  ctx = await startSandboxWeb('');

  const bootstrapAttempt = await ctx.request('/api/clipboard', {
    body: { text: 'arbitrary command', purpose: 'bootstrap' },
  });
  expect(bootstrapAttempt.status).toBe(400);
  expect(bootstrapAttempt.json.error.code).toBe('INVALID_FIELD');

  const nonString = await ctx.request('/api/clipboard', {
    body: { text: 12345, purpose: 'final' },
  });
  expect(nonString.status).toBe(400);
  expect(nonString.json.error.code).toBe('INVALID_FIELD');

  const emptyText = await ctx.request('/api/clipboard', {
    body: { text: '', purpose: 'final' },
  });
  expect(emptyText.status).toBe(200);
  expect(emptyText.json.ok).toBe(false);

  const nulText = await ctx.request('/api/clipboard', {
    body: { text: 'ssh bad\0alias', purpose: 'final' },
  });
  expect(nulText.status).toBe(200);
  expect(nulText.json.ok).toBe(false);

  expect(readRecordedClipboard(ctx.clipboardFile)).toEqual([]);
});

test('剪贴板被占用或失败时如实返回 ok:false 且错误文案不泄漏原文本', async () => {
  const secretMarker = 'ssh-ed25519-DO-NOT-LEAK-IN-ERROR-MESSAGE';
  ctx = await startSandboxWeb('', { SSH_EASY_LINK_FAKE_CLIPBOARD_FAIL: '1' });
  const res = await ctx.request('/api/clipboard', {
    body: { text: secretMarker, purpose: 'final' },
  });
  expect(res.status).toBe(200);
  expect(res.json.ok).toBe(false);
  expect(typeof res.json.message).toBe('string');
  expect(res.json.message.includes(secretMarker)).toBe(false);
  expect(readRecordedClipboard(ctx.clipboardFile)).toEqual([]);
});

test('内部剪贴板子进程入口在创建原生窗口前严格校验 stdin 输入', () => {
  const exe = ensureBuiltExe();
  for (const invalidInput of [
    '',
    'not-json',
    JSON.stringify({ text: 'ssh demo', purpose: 'bootstrap', formats: ['ExcludeClipboardContentFromMonitorProcessing'] }),
    JSON.stringify({ text: '', purpose: 'final', formats: ['ExcludeClipboardContentFromMonitorProcessing'] }),
    JSON.stringify({ text: 'ssh\0demo', purpose: 'final', formats: ['ExcludeClipboardContentFromMonitorProcessing'] }),
    JSON.stringify({ text: 'ssh demo', purpose: 'final', formats: ['UnknownFormat'] }),
  ]) {
    const r = spawnSync(exe, ['--internal-clipboard-final'], {
      cwd: PACKAGE,
      input: invalidInput,
      encoding: 'utf8',
      windowsHide: true,
    });
    expect(r.status).not.toBe(0);
  }
});
