import { afterEach, expect, test } from '../m1/harness.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeKey, run } from '../m1/helpers.mjs';
import { ensureBuiltExe, startSandboxWeb } from '../m2/helpers.mjs';

let ctx;
const tempDirs = [];

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}
function readCommandLog(logFile) {
  if (!fs.existsSync(logFile)) return [];
  return fs
    .readFileSync(logFile, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map(line => JSON.parse(line));
}

function writeFakePlatform(sandboxDir, state) {
  fs.mkdirSync(sandboxDir, { recursive: true });
  fs.writeFileSync(
    path.join(sandboxDir, 'fake-platform.json'),
    JSON.stringify(
      {
        computer: 'linux-host',
        user: 'xiaoming',
        ips: [{ addr: '192.168.1.50', label: '局域网 · 推荐', preferred: true }],
        tools: ['systemctl', 'pkexec', 'sudo', 'ufw', 'chmod', 'sshd'],
        unit: 'sshd',
        installed: true,
        running: false,
        autostart: false,
        firewallBackend: 'ufw',
        firewallActive: true,
        peers: [],
        display: true,
        elevate: 'allow',
        ...state,
      },
      null,
      2,
    ),
  );
}

afterEach(async () => {
  await ctx?.cleanup();
  ctx = null;
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

test('AC-002 Linux 图形环境通过 pkexec 提权执行开关服务、开机自启、改端口、ufw 放行与授权钥匙 chmod 600', async () => {
  const exe = ensureBuiltExe();
  const scratch = makeTempDir('sel-m5-linux-ufw-');
  const localSandbox = path.join(scratch, 'linux-ufw');
  const commandLog = path.join(scratch, 'linux-ufw-commands.jsonl');
  const keyDir = path.join(scratch, 'keys');
  fs.mkdirSync(keyDir, { recursive: true });
  const key1 = makeKey(keyDir, 'laptop_ed25519');
  writeFakePlatform(localSandbox, {});
  ctx = await startSandboxWeb('', {
    SSH_EASY_LINK_LOCAL_SANDBOX: localSandbox,
    SSH_EASY_LINK_SANDBOX_PLATFORM: 'linux',
    SSH_EASY_LINK_COMMAND_LOG: commandLog,
    SSH_EASY_LINK_FAKE_ADMIN: '0',
  });

  const initialRes = await ctx.request('/api/local');
  expect(initialRes.status).toBe(200);
  expect(initialRes.json.platform).toBe('linux');
  expect(initialRes.json.service.running).toBe(false);
  expect(initialRes.json.service.autostart).toBe(false);
  expect(initialRes.json.service.port).toBe(22);

  let offset = readCommandLog(commandLog).length;
  const startRes = await ctx.request('/api/local/service', {
    body: { enabled: true, apply: true },
  });
  expect(startRes.status).toBe(200);
  expect(startRes.json.Executed).toBe(true);
  expect(startRes.json.Success).toBe(true);
  let slice = readCommandLog(commandLog).slice(offset);
  expect(slice.some(c => c.program === 'pkexec')).toBe(true);
  expect(slice.some(c => c.program === 'systemctl' && c.args[0] === 'start' && c.args[1] === 'sshd')).toBe(true);

  offset = readCommandLog(commandLog).length;
  const autoOnRes = await ctx.request('/api/local/autostart', {
    body: { enabled: true, apply: true },
  });
  expect(autoOnRes.status).toBe(200);
  expect(autoOnRes.json.Success).toBe(true);
  slice = readCommandLog(commandLog).slice(offset);
  expect(slice.some(c => c.program === 'pkexec')).toBe(true);
  expect(slice.some(c => c.program === 'systemctl' && c.args[0] === 'enable' && c.args[1] === 'sshd')).toBe(true);

  offset = readCommandLog(commandLog).length;
  const portRes = await ctx.request('/api/local/port', {
    body: { port: 2222, apply: true },
  });
  expect(portRes.status).toBe(200);
  expect(portRes.json.Executed).toBe(true);
  expect(portRes.json.Success).toBe(true);
  slice = readCommandLog(commandLog).slice(offset);
  expect(slice.some(c => c.program === 'pkexec')).toBe(true);
  expect(slice.some(c => c.program === 'sshd' && c.args.includes('-t'))).toBe(true);
  expect(slice.some(c => c.program === 'ufw' && c.args.join(' ').includes('2222/tcp'))).toBe(true);
  expect(slice.some(c => c.program === 'systemctl' && c.args[0] === 'restart' && c.args[1] === 'sshd')).toBe(true);

  offset = readCommandLog(commandLog).length;
  const peersRes = await ctx.request('/api/local/peers', {
    body: { peers: ['192.168.1.27'], apply: true },
  });
  expect(peersRes.status).toBe(200);
  expect(peersRes.json.Executed).toBe(true);
  expect(peersRes.json.Success).toBe(true);
  slice = readCommandLog(commandLog).slice(offset);
  expect(slice.some(c => c.program === 'ufw' && c.args.includes('192.168.1.27') && c.args.includes('2222'))).toBe(true);

  offset = readCommandLog(commandLog).length;
  const addKeyRes = await ctx.request('/api/local/keys', {
    body: { publicKey: key1.line, apply: true },
  });
  expect(addKeyRes.status).toBe(200);
  expect(addKeyRes.json.Executed).toBe(true);
  expect(addKeyRes.json.Success).toBe(true);
  slice = readCommandLog(commandLog).slice(offset);
  expect(slice.some(c => c.program === 'chmod' && c.args[0] === '600' && c.args[1].endsWith('authorized_keys'))).toBe(true);

  const afterAddStatus = await ctx.request('/api/local');
  expect(afterAddStatus.status).toBe(200);
  expect(afterAddStatus.json.service.running).toBe(true);
  expect(afterAddStatus.json.service.autostart).toBe(true);
  expect(afterAddStatus.json.service.port).toBe(2222);
  expect(afterAddStatus.json.peers).toEqual(['192.168.1.27']);
  expect(afterAddStatus.json.keys.length).toBe(1);
  const fp = afterAddStatus.json.keys[0].fingerprint;

  offset = readCommandLog(commandLog).length;
  const delKeyRes = await ctx.request(`/api/local/keys/${encodeURIComponent(fp)}`, {
    method: 'DELETE',
    body: { apply: true },
  });
  expect(delKeyRes.status).toBe(200);
  expect(delKeyRes.json.Executed).toBe(true);
  expect(delKeyRes.json.Success).toBe(true);
  slice = readCommandLog(commandLog).slice(offset);
  expect(slice.some(c => c.program === 'chmod' && c.args[0] === '600' && c.args[1].endsWith('authorized_keys'))).toBe(true);

  offset = readCommandLog(commandLog).length;
  const stopRes = await ctx.request('/api/local/service', {
    body: { enabled: false, apply: true },
  });
  expect(stopRes.status).toBe(200);
  expect(stopRes.json.Success).toBe(true);
  slice = readCommandLog(commandLog).slice(offset);
  expect(slice.some(c => c.program === 'systemctl' && c.args[0] === 'stop' && c.args[1] === 'sshd')).toBe(true);

  const cliStatus = run(['accept', 'status', '--json'], {
    exe,
    env: {
      ...ctx.box.env,
      SSH_EASY_LINK_LOCAL_SANDBOX: localSandbox,
      SSH_EASY_LINK_SANDBOX_PLATFORM: 'linux',
      SSH_EASY_LINK_COMMAND_LOG: commandLog,
    },
  });
  expect(cliStatus.code).toBe(0);
  expect(cliStatus.json.platform).toBe('linux');
  expect(cliStatus.json.service.running).toBe(false);
  expect(cliStatus.json.keys).toEqual([]);
});

test('AC-002 Linux 无图形环境回退 sudo、支持 Ubuntu ssh 单元名与 firewalld 规则放行', async () => {
  ensureBuiltExe();
  const scratch = makeTempDir('sel-m5-linux-fwd-');
  const localSandbox = path.join(scratch, 'linux-firewalld');
  const commandLog = path.join(scratch, 'linux-firewalld-commands.jsonl');
  writeFakePlatform(localSandbox, {
    tools: ['systemctl', 'sudo', 'firewall-cmd', 'chmod', 'sshd'],
    unit: 'ssh',
    running: true,
    firewallBackend: 'firewalld',
    firewallActive: true,
    display: false,
    elevate: 'allow',
  });

  ctx = await startSandboxWeb('', {
    SSH_EASY_LINK_LOCAL_SANDBOX: localSandbox,
    SSH_EASY_LINK_SANDBOX_PLATFORM: 'linux',
    SSH_EASY_LINK_COMMAND_LOG: commandLog,
    SSH_EASY_LINK_FAKE_ADMIN: '0',
  });

  const offset = readCommandLog(commandLog).length;
  const peersRes = await ctx.request('/api/local/peers', {
    body: { peers: ['192.168.1.88'], apply: true },
  });
  expect(peersRes.status).toBe(200);
  expect(peersRes.json.Executed).toBe(true);
  expect(peersRes.json.Success).toBe(true);

  const slice = readCommandLog(commandLog).slice(offset);
  expect(slice.some(c => c.program === 'sudo')).toBe(true);
  expect(slice.some(c => c.program === 'pkexec')).toBe(false);
  expect(slice.some(c => c.program === 'firewall-cmd' && c.args.some(a => a.includes('192.168.1.88')))).toBe(true);
  expect(slice.some(c => c.program === 'firewall-cmd' && c.args.includes('--reload'))).toBe(true);

  const portOffset = readCommandLog(commandLog).length;
  const portRes = await ctx.request('/api/local/port', {
    body: { port: 2200, apply: true },
  });
  expect(portRes.status).toBe(200);
  expect(portRes.json.Success).toBe(true);
  const portSlice = readCommandLog(commandLog).slice(portOffset);
  expect(portSlice.some(c => c.program === 'systemctl' && c.args[0] === 'restart' && c.args[1] === 'ssh')).toBe(true);
});

test('AC-002 Linux 提权被拒绝时（pkexec 与 sudo）返回 FAIL 且配置文件、服务状态与备份零改动', async () => {
  ensureBuiltExe();
  for (const mode of [
    { label: 'pkexec', display: true, expectedProgram: 'pkexec' },
    { label: 'sudo', display: false, expectedProgram: 'sudo' },
  ]) {
    const scratch = makeTempDir(`sel-m5-linux-deny-${mode.label}-`);
    const localSandbox = path.join(scratch, `linux-deny-${mode.label}`);
    const commandLog = path.join(scratch, `linux-deny-${mode.label}.jsonl`);
    writeFakePlatform(localSandbox, {
      display: mode.display,
      elevate: 'deny',
      running: false,
    });

    ctx = await startSandboxWeb('', {
      SSH_EASY_LINK_LOCAL_SANDBOX: localSandbox,
      SSH_EASY_LINK_SANDBOX_PLATFORM: 'linux',
      SSH_EASY_LINK_COMMAND_LOG: commandLog,
      SSH_EASY_LINK_FAKE_ADMIN: '0',
    });

    const initial = await ctx.request('/api/local');
    expect(initial.status).toBe(200);
    const sshdConfigPath = path.join(localSandbox, 'sshd_config');
    const statePath = path.join(localSandbox, 'fake-platform.json');
    const backupsDir = path.join(ctx.box.data, 'backups');
    const beforeConfig = fs.readFileSync(sshdConfigPath, 'utf8');
    const beforeState = fs.readFileSync(statePath, 'utf8');
    const beforeBackups = fs.existsSync(backupsDir) ? fs.readdirSync(backupsDir) : [];

    const offset = readCommandLog(commandLog).length;
    const portRes = await ctx.request('/api/local/port', {
      body: { port: 2299, apply: true },
    });
    expect(portRes.status).toBe(200);
    expect(portRes.json.Executed).toBe(false);
    expect(portRes.json.Success).toBe(false);
    expect(portRes.json.Rows.some(r => r.State === 'FAIL')).toBe(true);

    const slice = readCommandLog(commandLog).slice(offset);
    expect(slice.some(c => c.program === mode.expectedProgram)).toBe(true);
    expect(slice.some(c => ['systemctl', 'ufw', 'firewall-cmd', 'chmod'].includes(c.program))).toBe(false);
    expect(fs.readFileSync(sshdConfigPath, 'utf8')).toBe(beforeConfig);
    expect(fs.readFileSync(statePath, 'utf8')).toBe(beforeState);
    const afterBackups = fs.existsSync(backupsDir) ? fs.readdirSync(backupsDir) : [];
    expect(afterBackups).toEqual(beforeBackups);

    await ctx.cleanup();
    ctx = null;
  }
});
