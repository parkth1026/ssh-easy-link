// Issue #16: CLI interactive password login must distinguish remote LoginGraceTime disconnect from wrong password
// while keeping ssh's stderr visible on the user's terminal.
import { afterEach, expect, test } from './harness.mjs';
import path from 'node:path';
import { FAKE_SSH, firstFail, makeKey, run, sandbox } from './helpers.mjs';

let box;
afterEach(() => {
  box?.cleanup();
  box = null;
});

test('#16 远端在输入密码前超时断开时报告「等待输入密码超时」而非密码错误，且终端仍可见 ssh stderr 输出', () => {
  box = sandbox('');
  const key = makeKey(box.ssh, 'id_ed25519_ssh_link');
  const log = path.join(box.root, 'fake-ssh.log');

  const r = run(
    [
      'connect',
      'link',
      '--host',
      '127.0.0.1',
      '--user',
      'sel_nonexistent_user',
      '--alias',
      'timeout-fixture',
      '--key-path',
      key.key,
      '--apply',
      '--json',
    ],
    {
      env: {
        ...box.env,
        SSH_EASY_LINK_SSH: FAKE_SSH,
        FAKE_SSH_LOG: log,
        FAKE_SSH_MODE: 'login-grace-timeout',
      },
    },
  );

  expect(r.code).toBe(1);
  expect(r.json).not.toBeNull();
  expect(r.json.Success).toBe(false);
  const fail = firstFail(r.json);
  expect(fail).not.toBeNull();
  expect(fail.Detail.includes('等待输入密码超时')).toBe(true);
  expect(fail.Detail.includes('密码验证未通过')).toBe(false);
  // Terminal stderr must still receive both the prompt notice and OpenSSH's stderr output (not swallowed).
  expect(r.stderr.includes('请输入 sel_nonexistent_user@127.0.0.1')).toBe(true);
  expect(r.stderr.includes('Connection closed by authenticating user')).toBe(true);
});

test('#16 真实输错密码返回 Permission denied 时仍准确报告「密码验证未通过」且保留终端 stderr', () => {
  box = sandbox('');
  const key = makeKey(box.ssh, 'id_ed25519_ssh_link');
  const log = path.join(box.root, 'fake-ssh.log');

  const r = run(
    [
      'connect',
      'link',
      '--host',
      '127.0.0.1',
      '--user',
      'sel_nonexistent_user',
      '--alias',
      'wrongpw-fixture',
      '--key-path',
      key.key,
      '--apply',
      '--json',
    ],
    {
      env: {
        ...box.env,
        SSH_EASY_LINK_SSH: FAKE_SSH,
        FAKE_SSH_LOG: log,
        FAKE_SSH_MODE: 'wrong-password',
      },
    },
  );

  expect(r.code).toBe(1);
  expect(r.json).not.toBeNull();
  expect(r.json.Success).toBe(false);
  const fail = firstFail(r.json);
  expect(fail).not.toBeNull();
  expect(fail.Detail.includes('密码验证未通过')).toBe(true);
  expect(fail.Detail.includes('等待输入密码超时')).toBe(false);
  expect(r.stderr.includes('Permission denied')).toBe(true);
});

test('#16 本机交互等待定时器到期时同样报告「等待输入密码超时」并终止挂起的 ssh 子进程树', () => {
  box = sandbox('');
  const key = makeKey(box.ssh, 'id_ed25519_ssh_link');
  const log = path.join(box.root, 'fake-ssh.log');

  const r = run(
    [
      'connect',
      'link',
      '--host',
      '127.0.0.1',
      '--user',
      'sel_nonexistent_user',
      '--alias',
      'local-timeout-fixture',
      '--key-path',
      key.key,
      '--apply',
      '--json',
    ],
    {
      env: {
        ...box.env,
        SSH_EASY_LINK_SSH: FAKE_SSH,
        SSH_EASY_LINK_INTERACTIVE_TIMEOUT_MS: '350',
        FAKE_SSH_LOG: log,
        FAKE_SSH_MODE: 'hanging-interactive',
      },
    },
  );

  expect(r.code).toBe(1);
  expect(r.json).not.toBeNull();
  expect(r.json.Success).toBe(false);
  const fail = firstFail(r.json);
  expect(fail).not.toBeNull();
  expect(fail.Detail.includes('等待输入密码超时')).toBe(true);
  expect(fail.Detail.includes('密码验证未通过')).toBe(false);
});
