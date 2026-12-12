// AC-005: `connect list --check` and `connect test --alias` report real states without hanging or asking for a
// password. Real cases use the local sshd on 127.0.0.1 with the nonexistent account golden-nobody; `ok` uses the fake
// ssh program. Every ssh call goes through fake-ssh.mjs, which logs its arguments, so the test can prove each one
// carried BatchMode=yes, a 3-second ConnectTimeout and ProxyJump=none.
import { afterAll, afterEach, beforeAll, describe, expect, test } from './harness.mjs';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { FAKE_SSH, localHostKey, makeKey, managedBlock, run, runAsync, sandbox } from './helpers.mjs';

const WRONG_KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
let box, hostKey, server, openPort;

beforeAll(async () => {
  hostKey = localHostKey();
  // A plain TCP listener standing in for a reachable target in the `ok` case (the fake ssh answers for it).
  server = net.createServer(socket => socket.destroy());
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  openPort = server.address().port;
});
afterAll(() => server?.close());
afterEach(() => box?.cleanup());

function setup(config, { known = `127.0.0.1 ${hostKey.line}\n`, mode = 'delegate' } = {}) {
  box = sandbox();
  const { key } = makeKey(box.ssh, 'id_ed25519_ssh_link');
  fs.writeFileSync(box.config, config(key));
  fs.writeFileSync(box.knownHosts, known);
  box.log = path.join(box.root, 'ssh-calls.jsonl');
  box.env = { ...box.env, SSH_EASY_LINK_SSH: FAKE_SSH, FAKE_SSH_MODE: mode, FAKE_SSH_LOG: box.log };
  return box;
}
const calls = () => (fs.existsSync(box.log) ? fs.readFileSync(box.log, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);
const optionValues = args => args.flatMap((a, i) => (a === '-o' ? [args[i + 1]] : []));

/** Each login attempt must be non-interactive, time out in 3 s and never jump through a proxy. */
function expectSafeCalls() {
  const logins = calls().filter(args => !args.includes('-G'));
  for (const args of logins) {
    const o = optionValues(args);
    expect(o).toContain('BatchMode=yes');
    expect(o).toContain('ConnectTimeout=3');
    expect(o).toContain('ProxyJump=none');
    expect(o).toContain('StrictHostKeyChecking=yes');
    expect(o).toContain('PasswordAuthentication=no');
  }
  return logins;
}
function expectNoPrompt(r) {
  expect(r.stderr).not.toMatch(/password|passphrase|口令/i);
  expect(r.stdout).not.toMatch(/password:/i);
}

describe('connect list --check', () => {
  test('unreachable / auth_failed / port_open，受管主机走公钥、手写只探 TCP', () => {
    setup(key => managedBlock('authfail', { ip: '127.0.0.1', user: 'golden-nobody', key }) + managedBlock('down', { ip: '127.0.0.1', port: 1, user: 'golden-nobody', key }) +
      '\nHost handup\n    HostName 127.0.0.1\n    Port 22\n\nHost handdown\n    HostName 127.0.0.1\n    Port 1\n');
    const started = Date.now();
    const r = run(['connect', 'list', '--check', '--json'], { env: box.env, timeout: 60000 });
    expect(r.code).toBe(0);
    expect(Date.now() - started).toBeLessThan(30000);
    expectNoPrompt(r);
    expect(r.json.results).toEqual([
      { alias: 'authfail', mode: 'pubkey', state: 'auth_failed', why: '对方不认钥匙了' },
      { alias: 'down', mode: 'pubkey', state: 'unreachable', why: '连不上：可能关机或换了 IP' },
      { alias: 'handup', mode: 'tcp', state: 'port_open' },
      { alias: 'handdown', mode: 'tcp', state: 'unreachable', why: '连不上：可能关机或换了 IP' },
    ]);
    expect(r.json.hosts.map(h => h.alias)).toEqual(['authfail', 'down', 'handup', 'handdown']);
    // Only the reachable managed host gets an ssh login attempt; hand-written entries never do.
    const logins = expectSafeCalls();
    expect(logins.length).toBe(1);
    expect(logins[0].at(-2)).toBe('authfail');
  });

  test('hostkey_changed：known_hosts 里记的钥匙与对方不同', () => {
    setup(key => managedBlock('changed', { ip: '127.0.0.1', user: 'golden-nobody', key }), { known: `127.0.0.1 ${WRONG_KEY}\n` });
    const r = run(['connect', 'list', '--check', '--json'], { env: box.env, timeout: 60000 });
    expect(r.json.results).toEqual([{ alias: 'changed', mode: 'pubkey', state: 'hostkey_changed', why: '对方电脑的身份变了（可能重装过系统）' }]);
    expectNoPrompt(r);
    expect(expectSafeCalls().length).toBe(1);
  });

  test('ok：用假 ssh 程序模拟一台正常的主机', async () => {
    setup(key => managedBlock('okhost', { ip: '127.0.0.1', port: openPort, user: 'xiaoming', key }), { mode: 'ok' });
    const r = await runAsync(['connect', 'list', '--check', '--json'], { env: box.env, timeout: 60000 });
    expect(r.code).toBe(0);
    expect(r.json.results).toEqual([{ alias: 'okhost', mode: 'pubkey', state: 'ok' }]);
    expect(expectSafeCalls().length).toBe(1);
  });

  test('单台快检在 3 秒后不再接受成功结果', async () => {
    setup(key => managedBlock('slowhost', { ip: '127.0.0.1', port: openPort, user: 'xiaoming', key }), { mode: 'slow' });
    const started = performance.now();
    const r = await runAsync(['connect', 'list', '--check', '--json'], { env: box.env, timeout: 60000 });
    const elapsed = performance.now() - started;
    expect(r.code).toBe(0);
    expect(expectSafeCalls().length).toBe(1);
    expectNoPrompt(r);
    expect(r.json.results).toEqual([{ alias: 'slowhost', mode: 'pubkey', state: 'unreachable', why: '连不上：可能关机或换了 IP' }]);
    // The 3 s active budget excludes CLI startup and Windows process-tree cleanup.
    expect(elapsed).toBeLessThan(6000);
  });

  test('快检 3 秒截止，返回时假 ssh 与其子进程均已退出', async () => {
    let acceptedAt;
    const probe = net.createServer(socket => {
      acceptedAt ??= performance.now();
      socket.destroy();
    });
    await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
    let r;
    try {
      setup(key => managedBlock('hung', { ip: '127.0.0.1', port: probe.address().port, user: 'xiaoming', key }), { mode: 'hanging-tree' });
      r = await runAsync(['connect', 'list', '--check', '--json'], { env: box.env, timeout: 6000 });
    } finally {
      probe.close();
    }
    expect(r.code).toBe(0);
    expectNoPrompt(r);
    expect(r.json.results).toMatchObject([{ alias: 'hung', mode: 'pubkey', state: 'unreachable' }]);
    for (const suffix of ['', '.grandchild']) {
      const pid = Number(fs.readFileSync(box.log + suffix + '.pid', 'utf8'));
      expect(() => process.kill(pid, 0)).toThrow('ESRCH');
      expect(fs.existsSync(box.log + suffix + '.completed')).toBe(false);
    }
    expect(expectSafeCalls().length).toBe(1);
    expect(acceptedAt).toBeGreaterThan(0);
    const elapsed = r.lastStdoutAt - acceptedAt;
    expect(elapsed).toBeGreaterThan(0);
    expect(elapsed).toBeLessThan(3500);
  });
});

describe('connect test --alias', () => {
  const stages = report => report.Rows.map(r => `${r.Stage}:${r.State}`);

  test('ok：5 项检查（ssh -G、TCP、主机校验、公钥认证、whoami/hostname）全部通过，并记下 lastTest', async () => {
    setup(key => managedBlock('okhost', { ip: '127.0.0.1', port: openPort, user: 'xiaoming', key }), { mode: 'ok' });
    const r = await runAsync(['connect', 'test', '--alias', 'okhost', '--json'], { env: box.env, timeout: 60000 });
    expect(r.code).toBe(0);
    expect(stages(r.json)).toEqual(['ssh -G:PASS', 'TCP:PASS', '主机校验:PASS', '公钥认证:PASS', 'whoami:PASS', 'hostname:PASS']);
    expect(r.json.Meta.Alias).toBe('okhost');
    expectSafeCalls();
    const list = run(['connect', 'list', '--json'], { env: box.env });
    expect(list.json.hosts[0].lastTest).toMatchObject({ success: true });
  });

  test('unreachable：停在 TCP，后面两项 SKIP', () => {
    setup(key => managedBlock('down', { ip: '127.0.0.1', port: 1, user: 'golden-nobody', key }));
    const r = run(['connect', 'test', '--alias', 'down', '--json'], { env: box.env, timeout: 60000 });
    expect(r.code).toBe(1);
    expect(stages(r.json)).toEqual(['ssh -G:PASS', 'TCP:FAIL', '主机校验:SKIP', '公钥认证:SKIP']);
    expectNoPrompt(r);
    const list = run(['connect', 'list', '--json'], { env: box.env });
    expect(list.json.hosts[0].lastTest).toMatchObject({ success: false, firstFail: { Stage: 'TCP' } });
  });

  test('auth_failed：主机校验通过，公钥认证失败，不弹密码', () => {
    setup(key => managedBlock('authfail', { ip: '127.0.0.1', user: 'golden-nobody', key }));
    const r = run(['connect', 'test', '--alias', 'authfail', '--json'], { env: box.env, timeout: 60000 });
    expect(r.code).toBe(1);
    expect(stages(r.json)).toEqual(['ssh -G:PASS', 'TCP:PASS', '主机校验:PASS', '公钥认证:FAIL']);
    expectNoPrompt(r);
    expect(expectSafeCalls().length).toBe(1);
  });

  test('hostkey_changed：主机校验失败，不发送钥匙', () => {
    setup(key => managedBlock('changed', { ip: '127.0.0.1', user: 'golden-nobody', key }), { known: `127.0.0.1 ${WRONG_KEY}\n` });
    const r = run(['connect', 'test', '--alias', 'changed', '--json'], { env: box.env, timeout: 60000 });
    expect(r.code).toBe(1);
    expect(stages(r.json)).toEqual(['ssh -G:PASS', 'TCP:PASS', '主机校验:FAIL', '公钥认证:SKIP']);
    expect(r.json.Rows[2].Remedy).toContain('retrust');
    expectNoPrompt(r);
  });

  test('别名不存在：NO_SUCH_HOST', () => {
    setup(() => '');
    const r = run(['connect', 'test', '--alias', 'nobody-here', '--json'], { env: box.env });
    expect(r.code).toBe(1);
    expect(r.json.Meta.code).toBe('NO_SUCH_HOST');
  });
});
