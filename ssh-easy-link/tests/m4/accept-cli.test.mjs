import { afterEach, expect, test } from '../m1/harness.mjs';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fingerprintOf, firstFail, makeKey, planRows, run, sandbox } from '../m1/helpers.mjs';
import { ensureBuiltExe, startSandboxWeb } from '../m2/helpers.mjs';

let box;
let webCtx;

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

afterEach(async () => {
  if (box) {
    unlockAdminKeys(path.join(box.root, 'local-sandbox'));
  }
  await webCtx?.cleanup();
  webCtx = null;
  box?.cleanup();
  box = null;
});

test('AC-006 accept 子命令全量先计划后执行、零钥匙拦截 NO_AUTHORIZED_KEYS、非管理员 --apply 直接拒绝且不自行提权', () => {
  const exe = ensureBuiltExe();
  box = sandbox();
  const localSandbox = path.join(box.root, 'local-sandbox');
  const keyDir = path.join(box.root, 'keys');
  fs.mkdirSync(localSandbox, { recursive: true });
  fs.mkdirSync(keyDir, { recursive: true });

  const key1 = makeKey(keyDir, 'cli_key');
  const fp1 = fingerprintOf(key1.pub);

  const nonAdminEnv = {
    ...box.env,
    SSH_EASY_LINK_LOCAL_SANDBOX: localSandbox,
    SSH_EASY_LINK_FAKE_ADMIN: '0',
    SSH_EASY_LINK_FAKE_ELEVATE: 'allow',
  };
  const adminEnv = {
    ...box.env,
    SSH_EASY_LINK_LOCAL_SANDBOX: localSandbox,
    SSH_EASY_LINK_FAKE_ADMIN: '1',
  };

  const zeroKeyPlan = run(['accept', 'password-login', '--enabled', 'false', '--json'], {
    env: nonAdminEnv,
    exe,
  });
  expect(zeroKeyPlan.code).toBe(1);
  expect(zeroKeyPlan.json.Success).toBe(false);
  expect(zeroKeyPlan.json.Meta?.reason).toBe('NO_AUTHORIZED_KEYS');

  const zeroKeyApply = run(['accept', 'password-login', '--enabled', 'false', '--apply', '--json'], {
    env: adminEnv,
    exe,
  });
  expect(zeroKeyApply.code).toBe(1);
  expect(zeroKeyApply.json.Success).toBe(false);
  expect(zeroKeyApply.json.Meta?.reason).toBe('NO_AUTHORIZED_KEYS');

  const addKeyApply = run(['accept', 'setup', '--public-key-file', key1.pub, '--apply', '--json'], {
    env: adminEnv,
    exe,
  });
  expect(addKeyApply.code).toBe(0);
  expect(addKeyApply.json.Success).toBe(true);

  const sshdConfigPath = path.join(localSandbox, 'sshd_config');
  const statePath = path.join(localSandbox, 'local-state.json');
  const snapConfig = fs.readFileSync(sshdConfigPath);
  const snapState = fs.readFileSync(statePath);

  const planCommands = [
    ['accept', 'stop', '--json'],
    ['accept', 'autostart', '--enabled', 'false', '--json'],
    ['accept', 'password-login', '--enabled', 'false', '--json'],
    ['accept', 'firewall', '--peer-ip', '192.0.2.27,192.0.2.40', '--json'],
    ['accept', 'port', '--port', '2222', '--json'],
    ['accept', 'revoke', '--fingerprint', fp1, '--json'],
  ];

  for (const args of planCommands) {
    const res = run(args, { env: nonAdminEnv, exe });
    expect(res.code).toBe(2);
    expect(res.json.SchemaVersion).toBe(2);
    expect(res.json.Executed).toBe(false);
    expect(res.json.Success).toBe(true);
    expect(res.json.Meta?.needsAdmin).toBe(true);
    expect(planRows(res.json).length >= 1).toBe(true);
  }

  expect(Buffer.compare(snapConfig, fs.readFileSync(sshdConfigPath))).toBe(0);
  expect(Buffer.compare(snapState, fs.readFileSync(statePath))).toBe(0);

  for (const args of [
    ['accept', 'stop', '--apply', '--json'],
    ['accept', 'autostart', '--enabled', 'false', '--apply', '--json'],
    ['accept', 'password-login', '--enabled', 'false', '--apply', '--json'],
    ['accept', 'firewall', '--peer-ip', '192.0.2.27', '--apply', '--json'],
    ['accept', 'port', '--port', '2222', '--apply', '--json'],
    ['accept', 'revoke', '--fingerprint', fp1, '--apply', '--json'],
  ]) {
    const denied = run(args, { env: nonAdminEnv, exe });
    expect(denied.code).toBe(1);
    expect(denied.json.Success).toBe(false);
    expect(firstFail(denied.json)?.Detail.includes('需要管理员权限')).toBe(true);
  }

  expect(Buffer.compare(snapConfig, fs.readFileSync(sshdConfigPath))).toBe(0);
  expect(Buffer.compare(snapState, fs.readFileSync(statePath))).toBe(0);
});

test('AC-006 accept 子命令管理员 --apply 生效且 accept status --json 与 GET /api/local 逐字段一致', async () => {
  const exe = ensureBuiltExe();
  webCtx = await startSandboxWeb('', {});
  box = webCtx.box;
  const localSandbox = path.join(box.root, 'local-sandbox');
  const keyDir = path.join(box.root, 'keys');
  fs.mkdirSync(localSandbox, { recursive: true });
  fs.mkdirSync(keyDir, { recursive: true });
  await webCtx.proc.stop().catch(() => {});
  webCtx = null;

  const key1 = makeKey(keyDir, 'parity_key');
  const fp1 = fingerprintOf(key1.pub);
  const adminEnv = {
    ...box.env,
    SSH_EASY_LINK_LOCAL_SANDBOX: localSandbox,
    SSH_EASY_LINK_FAKE_ADMIN: '1',
  };

  expect(run(['accept', 'setup', '--public-key-file', key1.pub, '--apply', '--json'], { env: adminEnv, exe }).code).toBe(0);
  expect(run(['accept', 'password-login', '--enabled', 'false', '--apply', '--json'], { env: adminEnv, exe }).code).toBe(0);
  expect(run(['accept', 'firewall', '--peer-ip', '192.0.2.27,192.0.2.40', '--apply', '--json'], { env: adminEnv, exe }).code).toBe(0);
  expect(run(['accept', 'port', '--port', '2222', '--apply', '--json'], { env: adminEnv, exe }).code).toBe(0);
  expect(run(['accept', 'autostart', '--enabled', 'false', '--apply', '--json'], { env: adminEnv, exe }).code).toBe(0);
  expect(run(['accept', 'stop', '--apply', '--json'], { env: adminEnv, exe }).code).toBe(0);

  const cliStatus = run(['accept', 'status', '--json'], { env: adminEnv, exe });
  expect(cliStatus.code).toBe(0);
  expect(cliStatus.json.service).toMatchObject({
    installed: true,
    running: false,
    autostart: false,
    port: 2222,
  });
  expect(cliStatus.json.passwordLogin).toBe(false);
  expect(cliStatus.json.peers).toEqual(['192.0.2.27', '192.0.2.40']);
  expect(cliStatus.json.keys.map(k => k.fingerprint)).toEqual([fp1]);

  webCtx = await startSandboxWeb('', {
    SSH_EASY_LINK_LOCAL_SANDBOX: localSandbox,
    SSH_EASY_LINK_FAKE_ADMIN: '0',
    SSH_EASY_LINK_FAKE_ELEVATE: 'allow',
  });
  const cliOnWebBox = run(['accept', 'status', '--json'], {
    env: {
      ...webCtx.env,
      SSH_EASY_LINK_LOCAL_SANDBOX: localSandbox,
      SSH_EASY_LINK_FAKE_ADMIN: '0',
    },
    exe,
  });
  const webStatus = await webCtx.request('/api/local');
  expect(cliOnWebBox.code).toBe(0);
  expect(webStatus.status).toBe(200);
  expect(cliOnWebBox.json).toEqual(webStatus.json);

  const blockedRevoke = run(['accept', 'revoke', '--fingerprint', fp1, '--apply', '--json'], {
    env: {
      ...webCtx.env,
      SSH_EASY_LINK_LOCAL_SANDBOX: localSandbox,
      SSH_EASY_LINK_FAKE_ADMIN: '1',
    },
    exe,
  });
  expect(blockedRevoke.code).toBe(1);
  expect(blockedRevoke.json.Success).toBe(false);
  expect(blockedRevoke.json.Meta?.reason).toBe('NO_AUTHORIZED_KEYS');

  const reopenPw = run(['accept', 'password-login', '--enabled', 'true', '--apply', '--json'], {
    env: {
      ...webCtx.env,
      SSH_EASY_LINK_LOCAL_SANDBOX: localSandbox,
      SSH_EASY_LINK_FAKE_ADMIN: '1',
    },
    exe,
  });
  expect(reopenPw.code).toBe(0);

  const revokeRes = run(['accept', 'revoke', '--fingerprint', fp1, '--apply', '--json'], {
    env: {
      ...webCtx.env,
      SSH_EASY_LINK_LOCAL_SANDBOX: localSandbox,
      SSH_EASY_LINK_FAKE_ADMIN: '1',
    },
    exe,
  });
  expect(revokeRes.code).toBe(0);
  const afterRevoke = await webCtx.request('/api/local');
  expect(afterRevoke.json.keys).toEqual([]);
});
