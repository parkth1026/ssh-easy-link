import { afterEach, expect, test } from '../m1/harness.mjs';
import fs from 'node:fs';
import { startSandboxWeb } from '../m2/helpers.mjs';

let ctx;
afterEach(async () => {
  await ctx?.cleanup();
  ctx = null;
});

test('AC-006 假剪贴板模拟被进程 X 占用时，bootstrap 与 final 复制均返回 ok:false 且消息含该进程名，不写入剪贴板', async () => {
  ctx = await startSandboxWeb('', {
    SSH_EASY_LINK_CLIPBOARD_BUSY_PROCESS: 'rdpclip.exe',
  });

  const bootRes = await ctx.request('/api/clipboard', {
    body: { purpose: 'bootstrap', os: 'windows', port: 22 },
  });
  expect(bootRes.status).toBe(200);
  expect(bootRes.json.reason).toBe('busy');
  expect(bootRes.json.ok).toBe(false);
  expect(bootRes.json.message).toContain('rdpclip.exe');

  const finalRes = await ctx.request('/api/clipboard', {
    body: { purpose: 'final', text: 'ssh 办公室电脑' },
  });
  expect(finalRes.status).toBe(200);
  expect(finalRes.json.ok).toBe(false);
  expect(finalRes.json.message).toContain('rdpclip.exe');
  expect(finalRes.json.message.includes('ssh 办公室电脑')).toBe(false);

  expect(fs.existsSync(ctx.clipboardFile)).toBe(false);
});

test('Busy clipboard without an owner does not record a write', async () => {
  ctx = await startSandboxWeb('', { SSH_EASY_LINK_FAKE_CLIPBOARD_FAIL: '1' });
  const { json } = await ctx.request('/api/clipboard', {
    body: { purpose: 'final', text: 'ssh fixture' },
  });
  expect(json.ok).toBe(false);
  expect(json.reason).toBe('busy');
  expect(json.process).toBe(undefined);
  expect(fs.existsSync(ctx.clipboardFile)).toBe(false);
});
