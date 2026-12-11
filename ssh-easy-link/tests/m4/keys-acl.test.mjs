import { afterEach, expect, test } from '../m1/harness.mjs';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fingerprintOf, icacls, makeKey } from '../m1/helpers.mjs';
import { ensureBuiltExe, startSandboxWeb } from '../m2/helpers.mjs';

let ctx;
let localSandbox;

function currentUserSid() {
  const out = spawnSync('whoami.exe', ['/user', '/fo', 'csv', '/nh'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  const parts = (out.stdout || '').trim().split(',');
  return (parts[1] || '').replaceAll('"', '').trim();
}

function unlockForInspection(file) {
  if (!file || !fs.existsSync(file)) return;
  const sid = currentUserSid();
  if (!sid) return;
  spawnSync(
    path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'icacls.exe'),
    [file, '/grant', `*${sid}:(F)`],
    { encoding: 'utf8', windowsHide: true },
  );
}

function relockAdminOnly(file) {
  spawnSync(
    path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'icacls.exe'),
    [file, '/inheritance:r', '/grant:r', '*S-1-5-18:(F)', '*S-1-5-32-544:(F)'],
    { encoding: 'utf8', windowsHide: true },
  );
}

afterEach(async () => {
  if (localSandbox) {
    unlockForInspection(path.join(localSandbox, 'administrators_authorized_keys'));
  }
  await ctx?.cleanup();
  ctx = null;
  localSandbox = null;
});

test('AC-003 授权钥匙增删均先计划后执行，沙箱文件内容正确且 icacls 只剩 SYSTEM 与 Administrators', async () => {
  ensureBuiltExe();
  ctx = await startSandboxWeb('', {});
  localSandbox = path.join(ctx.box.root, 'local-sandbox');
  fs.mkdirSync(localSandbox, { recursive: true });
  await ctx.cleanup();

  ctx = await startSandboxWeb('', {
    SSH_EASY_LINK_LOCAL_SANDBOX: localSandbox,
    SSH_EASY_LINK_FAKE_ADMIN: '0',
    SSH_EASY_LINK_FAKE_ELEVATE: 'allow',
  });

  const keyDir = path.join(ctx.box.root, 'keys');
  fs.mkdirSync(keyDir, { recursive: true });
  const key1 = makeKey(keyDir, 'laptop_one');
  const key2 = makeKey(keyDir, 'workstation_two');
  const fp1 = fingerprintOf(key1.pub);
  const fp2 = fingerprintOf(key2.pub);
  const adminKeysFile = path.join(localSandbox, 'administrators_authorized_keys');

  const addPlan = await ctx.request('/api/local/keys', {
    body: { publicKey: key1.line, apply: false },
  });
  expect(addPlan.status).toBe(200);
  expect(addPlan.json.Executed).toBe(false);
  expect(addPlan.json.Success).toBe(true);
  expect(addPlan.json.Meta?.needsAdmin).toBe(true);
  expect(addPlan.json.Rows.some(r => r.State === 'PLAN')).toBe(true);
  expect(fs.existsSync(adminKeysFile)).toBe(false);

  const addApply1 = await ctx.request('/api/local/keys', {
    body: { publicKey: key1.line, apply: true },
  });
  expect(addApply1.status).toBe(200);
  expect(addApply1.json.Executed).toBe(true);
  expect(addApply1.json.Success).toBe(true);

  const addApply2 = await ctx.request('/api/local/keys', {
    body: { publicKey: key2.line, apply: true },
  });
  expect(addApply2.status).toBe(200);
  expect(addApply2.json.Executed).toBe(true);
  expect(addApply2.json.Success).toBe(true);

  const aclAfterAdd = icacls(adminKeysFile).split('\n').filter(Boolean);
  expect(aclAfterAdd.length).toBe(2);
  expect(aclAfterAdd.some(line => /Administrators:\(F\)|S-1-5-32-544:\(F\)/i.test(line))).toBe(true);
  expect(aclAfterAdd.some(line => /SYSTEM:\(F\)|S-1-5-18:\(F\)/i.test(line))).toBe(true);

  unlockForInspection(adminKeysFile);
  const textAfterAdd = fs.readFileSync(adminKeysFile, 'utf8');
  expect(textAfterAdd).toContain(key1.line.split(' ')[1]);
  expect(textAfterAdd).toContain(key2.line.split(' ')[1]);
  relockAdminOnly(adminKeysFile);

  const localAfterAdd = await ctx.request('/api/local');
  expect(localAfterAdd.status).toBe(200);
  expect(localAfterAdd.json.keys.map(k => k.fingerprint)).toEqual([fp1, fp2]);

  const delPath = `/api/local/keys/${encodeURIComponent(fp1)}`;
  const delPlan = await ctx.request(delPath, {
    method: 'DELETE',
    body: { apply: false },
  });
  expect(delPlan.status).toBe(200);
  expect(delPlan.json.Executed).toBe(false);
  expect(delPlan.json.Success).toBe(true);
  expect(delPlan.json.Rows.some(r => r.State === 'PLAN')).toBe(true);

  const delApply = await ctx.request(delPath, {
    method: 'DELETE',
    body: { apply: true },
  });
  expect(delApply.status).toBe(200);
  expect(delApply.json.Executed).toBe(true);
  expect(delApply.json.Success).toBe(true);

  const aclAfterDel = icacls(adminKeysFile).split('\n').filter(Boolean);
  expect(aclAfterDel.length).toBe(2);
  expect(aclAfterDel.some(line => /Administrators:\(F\)|S-1-5-32-544:\(F\)/i.test(line))).toBe(true);
  expect(aclAfterDel.some(line => /SYSTEM:\(F\)|S-1-5-18:\(F\)/i.test(line))).toBe(true);

  unlockForInspection(adminKeysFile);
  const textAfterDel = fs.readFileSync(adminKeysFile, 'utf8');
  expect(textAfterDel.includes(key1.line.split(' ')[1])).toBe(false);
  expect(textAfterDel).toContain(key2.line.split(' ')[1]);
});
