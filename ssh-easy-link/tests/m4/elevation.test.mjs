import { afterEach, expect, test } from '../m1/harness.mjs';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { makeKey } from '../m1/helpers.mjs';
import { ensureBuiltExe, startSandboxWeb } from '../m2/helpers.mjs';

let ctx;
let localSandbox;

function unlockAdminKeys(sandboxDir) {
  if (!sandboxDir) return;
  const file = path.join(sandboxDir, 'administrators_authorized_keys');
  if (!fs.existsSync(file)) return;
  const out = spawnSync('whoami.exe', ['/user', '/fo', 'csv', '/nh'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  const sid = ((out.stdout || '').trim().split(',')[1] || '').replaceAll('"', '').trim();
  if (!sid) return;
  spawnSync(
    path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'icacls.exe'),
    [file, '/grant', `*${sid}:(F)`],
    { encoding: 'utf8', windowsHide: true },
  );
}

function readElevateLog(file) {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map(line => JSON.parse(line));
}

afterEach(async () => {
  unlockAdminKeys(localSandbox);
  await ctx?.cleanup();
  ctx = null;
  localSandbox = null;
});

test('AC-004 普通用户主进程经提权适配器单次拉起 accept … --apply --json 并原样返回其 Report', async () => {
  ensureBuiltExe();
  ctx = await startSandboxWeb('', {});
  localSandbox = path.join(ctx.box.root, 'local-allow');
  const elevateLog = path.join(ctx.box.root, 'elevate-allow.jsonl');
  const keyDir = path.join(ctx.box.root, 'keys');
  fs.mkdirSync(localSandbox, { recursive: true });
  fs.mkdirSync(keyDir, { recursive: true });
  const key1 = makeKey(keyDir, 'admin_key');
  await ctx.cleanup();

  ctx = await startSandboxWeb('', {
    SSH_EASY_LINK_LOCAL_SANDBOX: localSandbox,
    SSH_EASY_LINK_FAKE_ADMIN: '0',
    SSH_EASY_LINK_FAKE_ELEVATE: 'allow',
    SSH_EASY_LINK_ELEVATE_LOG: elevateLog,
  });

  const addRes = await ctx.request('/api/local/keys', {
    body: { publicKey: key1.line, apply: true },
  });
  expect(addRes.status).toBe(200);
  expect(addRes.json.Success).toBe(true);

  const logBeforePlan = readElevateLog(elevateLog).length;
  const planRes = await ctx.request('/api/local/password-login', {
    body: { enabled: false, apply: false },
  });
  expect(planRes.status).toBe(200);
  expect(planRes.json.Executed).toBe(false);
  expect(readElevateLog(elevateLog).length).toBe(logBeforePlan);

  const applyRes = await ctx.request('/api/local/password-login', {
    body: { enabled: false, apply: true },
  });
  expect(applyRes.status).toBe(200);
  expect(applyRes.json.SchemaVersion).toBe(2);
  expect(applyRes.json.Role).toBe('accept');
  expect(applyRes.json.Action).toBe('password-login');
  expect(applyRes.json.Executed).toBe(true);
  expect(applyRes.json.Success).toBe(true);

  const entries = readElevateLog(elevateLog);
  expect(entries.length).toBe(logBeforePlan + 1);
  const lastArgs = entries.at(-1).args;
  expect(lastArgs.slice(0, 4)).toEqual(['accept', 'password-login', '--enabled', 'false']);
  expect(lastArgs).toContain('--apply');
  expect(lastArgs).toContain('--json');

  const statusRes = await ctx.request('/api/local');
  expect(statusRes.status).toBe(200);
  expect(statusRes.json.passwordLogin).toBe(false);
});

test('AC-004 假提权适配器模拟用户取消 UAC 时返回明确 FAIL 且沙箱文件与备份零改动', async () => {
  ensureBuiltExe();
  ctx = await startSandboxWeb('', {});
  localSandbox = path.join(ctx.box.root, 'local-cancel');
  const elevateLog = path.join(ctx.box.root, 'elevate-cancel.jsonl');
  fs.mkdirSync(localSandbox, { recursive: true });
  await ctx.cleanup();

  ctx = await startSandboxWeb('', {
    SSH_EASY_LINK_LOCAL_SANDBOX: localSandbox,
    SSH_EASY_LINK_FAKE_ADMIN: '0',
    SSH_EASY_LINK_FAKE_ELEVATE: 'cancel',
    SSH_EASY_LINK_ELEVATE_LOG: elevateLog,
  });

  const initialLocal = await ctx.request('/api/local');
  expect(initialLocal.status).toBe(200);

  const sshdConfigPath = path.join(localSandbox, 'sshd_config');
  const statePath = path.join(localSandbox, 'local-state.json');
  const backupsDir = path.join(ctx.box.data, 'backups');

  const beforeConfig = fs.readFileSync(sshdConfigPath);
  const beforeState = fs.readFileSync(statePath);
  const beforeBackups = fs.existsSync(backupsDir) ? fs.readdirSync(backupsDir) : [];

  const cancelPort = await ctx.request('/api/local/port', {
    body: { port: 2222, apply: true },
  });
  expect(cancelPort.status).toBe(200);
  expect(cancelPort.json.SchemaVersion).toBe(2);
  expect(cancelPort.json.Executed).toBe(false);
  expect(cancelPort.json.Success).toBe(false);
  expect(cancelPort.json.Rows).toEqual([
    {
      Stage: '提权',
      State: 'FAIL',
      Detail: '你取消了管理员确认，什么都没有改。',
    },
  ]);

  const cancelStop = await ctx.request('/api/local/service', {
    body: { enabled: false, apply: true },
  });
  expect(cancelStop.status).toBe(200);
  expect(cancelStop.json.Executed).toBe(false);
  expect(cancelStop.json.Success).toBe(false);
  expect(cancelStop.json.Rows[0].Detail).toBe('你取消了管理员确认，什么都没有改。');

  const afterConfig = fs.readFileSync(sshdConfigPath);
  const afterState = fs.readFileSync(statePath);
  const afterBackups = fs.existsSync(backupsDir) ? fs.readdirSync(backupsDir) : [];

  expect(Buffer.compare(beforeConfig, afterConfig)).toBe(0);
  expect(Buffer.compare(beforeState, afterState)).toBe(0);
  expect(afterBackups).toEqual(beforeBackups);
});
