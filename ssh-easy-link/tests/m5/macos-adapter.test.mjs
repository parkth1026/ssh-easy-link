import { afterEach, expect, test } from '../m1/harness.mjs';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { managedBlock, run } from '../m1/helpers.mjs';
import { ensureBuiltExe, startSandboxWeb } from '../m2/helpers.mjs';

let ctx;
let tcpServer;
const tempDirs = [];

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

const FORBIDDEN_MAC_WRITE_COMMANDS = new Set([
  'systemsetup',
  'pfctl',
  'defaults',
  'dscl',
  'scutil',
  'sudo',
  'pkexec',
  'osascript',
]);

const FORBIDDEN_LAUNCHCTL_SUBCOMMANDS = new Set([
  'load',
  'unload',
  'enable',
  'disable',
  'bootstrap',
  'bootout',
  'kickstart',
  'start',
  'stop',
]);

function readCommandLog(logFile) {
  if (!fs.existsSync(logFile)) return [];
  return fs
    .readFileSync(logFile, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map(line => JSON.parse(line));
}

function assertZeroMacSystemWrites(commands) {
  for (const entry of commands) {
    expect(FORBIDDEN_MAC_WRITE_COMMANDS.has(entry.program)).toBe(false);
    if (entry.program === 'launchctl') {
      expect(FORBIDDEN_LAUNCHCTL_SUBCOMMANDS.has(entry.args[0] || '')).toBe(false);
    }
  }
}

function writeMacFakePlatform(sandboxDir, state = {}) {
  fs.mkdirSync(sandboxDir, { recursive: true });
  fs.writeFileSync(
    path.join(sandboxDir, 'fake-platform.json'),
    JSON.stringify(
      {
        computer: 'MacBook-Pro',
        user: 'xiaoming',
        ips: [{ addr: '192.168.1.66', label: '局域网 · 推荐', preferred: true }],
        tools: ['launchctl', 'open', 'chmod'],
        installed: true,
        running: false,
        ...state,
      },
      null,
      2,
    ),
  );
}

afterEach(async () => {
  if (tcpServer) {
    await new Promise(resolve => tcpServer.close(() => resolve()));
    tcpServer = null;
  }
  await ctx?.cleanup();
  ctx = null;
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

test('AC-003 macOS 本机状态返回 managedBy:"system-settings"，所有改服务类操作只返回引导且零写系统设置命令', async () => {
  const exe = ensureBuiltExe();
  const scratch = makeTempDir('sel-m5-mac-local-');
  const localSandbox = path.join(scratch, 'macos-local');
  const commandLog = path.join(scratch, 'macos-commands.jsonl');
  writeMacFakePlatform(localSandbox, { running: false });

  const macEnv = {
    SSH_EASY_LINK_LOCAL_SANDBOX: localSandbox,
    SSH_EASY_LINK_SANDBOX_PLATFORM: 'macos',
    SSH_EASY_LINK_COMMAND_LOG: commandLog,
    SSH_EASY_LINK_FAKE_ADMIN: '0',
  };

  ctx = await startSandboxWeb('', macEnv);

  const statusRes = await ctx.request('/api/local');
  expect(statusRes.status).toBe(200);
  expect(statusRes.json.platform).toBe('macos');
  expect(statusRes.json.service.managedBy).toBe('system-settings');
  expect(statusRes.json.service.installed).toBe(true);
  expect(statusRes.json.service.running).toBe(false);

  writeMacFakePlatform(localSandbox, { running: true });
  const refreshedRes = await ctx.request('/api/local');
  expect(refreshedRes.status).toBe(200);
  expect(refreshedRes.json.service.managedBy).toBe('system-settings');
  expect(refreshedRes.json.service.running).toBe(true);

  const webMutations = [
    ['/api/local/service', { enabled: true, apply: false }],
    ['/api/local/service', { enabled: true, apply: true }],
    ['/api/local/service', { enabled: false, apply: true }],
    ['/api/local/autostart', { enabled: true, apply: true }],
    ['/api/local/password-login', { enabled: false, apply: true }],
    ['/api/local/peers', { peers: ['192.168.1.27'], apply: true }],
    ['/api/local/port', { port: 2222, apply: true }],
  ];

  for (const [endpoint, body] of webMutations) {
    const beforeCount = readCommandLog(commandLog).length;
    const res = await ctx.request(endpoint, { body });
    expect(res.status).toBe(200);
    expect(res.json.Executed).toBe(false);
    expect(res.json.Meta?.managedBy).toBe('system-settings');
    expect(JSON.stringify(res.json.Rows)).toContain('系统设置');
    expect(readCommandLog(commandLog).length).toBe(beforeCount);
  }

  const cliEnv = { ...ctx.box.env, ...macEnv };
  const cliMutations = [
    ['accept', 'serve', '--json'],
    ['accept', 'serve', '--apply', '--json'],
    ['accept', 'stop', '--apply', '--json'],
    ['accept', 'autostart', '--enabled', 'true', '--apply', '--json'],
    ['accept', 'password-login', '--enabled', 'false', '--apply', '--json'],
    ['accept', 'firewall', '--peer-ip', '192.168.1.27', '--apply', '--json'],
    ['accept', 'port', '--port', '2222', '--apply', '--json'],
  ];

  for (const args of cliMutations) {
    const beforeCount = readCommandLog(commandLog).length;
    const r = run(args, { exe, env: cliEnv });
    expect(r.json.Executed).toBe(false);
    expect(r.json.Meta?.managedBy).toBe('system-settings');
    expect(JSON.stringify(r.json.Rows)).toContain('系统设置');
    expect(readCommandLog(commandLog).length).toBe(beforeCount);
  }

  const openRes = await ctx.request('/api/local/system-settings', { method: 'POST' });
  expect(openRes.status).toBe(200);
  expect(openRes.json.ok).toBe(true);

  const allCommands = readCommandLog(commandLog);
  assertZeroMacSystemWrites(allCommands);
  expect(
    allCommands.some(
      c =>
        c.program === 'open' &&
        c.args.includes('x-apple.systempreferences:com.apple.Sharing-Settings.extension'),
    ),
  ).toBe(true);
});

test('AC-003 macOS 作为发起端时受管连接改名、编辑、接管、删除、快速检查与 v2 备份恢复全部通过', async () => {
  const exe = ensureBuiltExe();
  tcpServer = net.createServer(socket => {
    socket.on('error', () => {});
    socket.write('SSH-2.0-OpenSSH_9.5\r\n');
    socket.end();
  });
  await new Promise(resolve => tcpServer.listen(0, '127.0.0.1', resolve));
  const mockPort = tcpServer.address().port;

  const initialConfig = [
    managedBlock('office-win', { ip: '192.0.2.10', port: 22, user: 'xiaoming', os: 'windows' }),
    `Host legacy-dev\n    HostName 127.0.0.1\n    Port ${mockPort}\n    User devops\n`,
  ].join('\n');

  const scratch = makeTempDir('sel-m5-mac-init-');
  const localSandbox = path.join(scratch, 'macos-initiator');
  const commandLog = path.join(scratch, 'macos-initiator.jsonl');
  writeMacFakePlatform(localSandbox, { running: false });

  const macEnv = {
    SSH_EASY_LINK_LOCAL_SANDBOX: localSandbox,
    SSH_EASY_LINK_SANDBOX_PLATFORM: 'macos',
    SSH_EASY_LINK_COMMAND_LOG: commandLog,
  };
  ctx = await startSandboxWeb(initialConfig, macEnv);
  const cliEnv = { ...ctx.box.env, ...macEnv };

  const keygenPlan = run(['connect', 'keygen', '--no-passphrase', '--json'], { exe, env: cliEnv });
  expect(keygenPlan.code).toBe(2);
  const keygenApply = run(['connect', 'keygen', '--no-passphrase', '--apply', '--json'], { exe, env: cliEnv });
  expect(keygenApply.code).toBe(0);
  expect(keygenApply.json.Executed).toBe(true);
  expect(keygenApply.json.Success).toBe(true);

  const listRes = await ctx.request('/api/hosts');
  expect(listRes.status).toBe(200);
  expect(listRes.json.hosts.map(h => h.alias)).toEqual(['office-win', 'legacy-dev']);

  const quickRes = await ctx.request('/api/hosts/quick-check', { method: 'POST' });
  expect(quickRes.status).toBe(200);
  const legacyQuick = quickRes.json.results.find(r => r.alias === 'legacy-dev');
  expect(legacyQuick.state).toBe('port_open');

  const renameRes = await ctx.request('/api/hosts/office-win/rename', {
    body: { newAlias: 'Mac连办公室', apply: true },
  });
  expect(renameRes.status).toBe(200);
  expect(renameRes.json.Executed).toBe(true);
  expect(renameRes.json.Success).toBe(true);

  const adoptRes = await ctx.request('/api/hosts/legacy-dev/adopt', {
    body: { apply: true },
  });
  expect(adoptRes.status).toBe(200);
  expect(adoptRes.json.Executed).toBe(true);
  expect(adoptRes.json.Success).toBe(true);

  const removeRes = await ctx.request(`/api/hosts/${encodeURIComponent('Mac连办公室')}/remove`, {
    body: { revokeRemote: false, apply: true },
  });
  expect(removeRes.status).toBe(200);
  expect(removeRes.json.Executed).toBe(true);
  expect(removeRes.json.Success).toBe(true);

  const backupsRes = await ctx.request('/api/backups');
  expect(backupsRes.status).toBe(200);
  expect(backupsRes.json.backups.length).toBeGreaterThanOrEqual(3);
  const latestBackup = backupsRes.json.backups[0];
  expect(latestBackup.restorable).toBe(true);

  const restoreRes = await ctx.request(`/api/backups/${encodeURIComponent(latestBackup.id)}/restore`, {
    body: { apply: true },
  });
  expect(restoreRes.status).toBe(200);
  expect(restoreRes.json.Executed).toBe(true);
  expect(restoreRes.json.Success).toBe(true);

  const afterRestore = await ctx.request('/api/hosts');
  expect(afterRestore.json.hosts.some(h => h.alias === 'Mac连办公室')).toBe(true);
  assertZeroMacSystemWrites(readCommandLog(commandLog));
});
