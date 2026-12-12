import { afterEach, expect, test } from '../m1/harness.mjs';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startSandboxWeb } from '../m2/helpers.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEB_SRC_DIR = path.resolve(THIS_DIR, '../../web');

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

function parsePowerShellAst(shellExe, scriptText) {
  return spawnSync(shellExe, [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    '$t=$null;$e=$null;[void][System.Management.Automation.Language.Parser]::ParseInput($env:SEL_BOOT_INNER,[ref]$t,[ref]$e);if($e.Count -gt 0){$e| Out-String|Write-Error;exit 1}',
  ], {
    env: { ...process.env, SEL_BOOT_INNER: scriptText },
    encoding: 'utf8',
    windowsHide: true,
  });
}

function extractWindowsInner(fullCommand) {
  const match = /^powershell -nop -ep Bypass -c "([^"]+)"$/.exec(fullCommand);
  expect(match !== null).toBe(true);
  return match[1];
}

function evalExtractedWindowsAddressTail(fullCommand, mockPrelude) {
  const inner = extractWindowsInner(fullCommand);
  const markerIdx = inner.indexOf('sv i @(gip -ea 0);');
  expect(markerIdx > 0).toBe(true);
  const realTail = inner.slice(markerIdx);
  const harness = [
    '[Console]::OutputEncoding=[Text.Encoding]::UTF8',
    'function g{echo (gv args -v|gv -v)}',
    'function Write-Host([Parameter(Position=0)]$Object,$ForegroundColor,$f){Write-Output $Object}',
    'sal p Write-Host',
    mockPrelude,
    realTail,
  ].join(';');
  const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', harness], {
    encoding: 'utf8',
    windowsHide: true,
  });
  expect(res.status).toBe(0);
  return res.stdout.trim();
}

function evalExtractedLinuxAddressTail(fullCommand, mockPrelude) {
  const match = /^sudo sh -c '([^']+)'$/.exec(fullCommand);
  expect(match !== null).toBe(true);
  const inner = match[1];
  const markerIdx = inner.indexOf('ips="";');
  expect(markerIdx > 0).toBe(true);
  const realTail = inner.slice(markerIdx);
  const script = `set -e; ${mockPrelude}; SUDO_USER=ubuntu; ${realTail}`;
  const res = spawnSync('sh', ['-c', script], {
    encoding: 'utf8',
    windowsHide: true,
  });
  expect(res.status).toBe(0);
  return res.stdout.replace(/\x1b\[[0-9;]*m/g, '').trim();
}

test('AC-001 Windows 引导命令在端口 1/22/2222/65535 均少于 2000 字符、单行零禁符、双 PowerShell 零语法错并回显地址账号', async () => {
  ctx = await startSandboxWeb('');
  const hasPwsh = spawnSync('pwsh.exe', ['-NoProfile', '-Command', 'exit 0'], { windowsHide: true }).status === 0;

  for (const port of [1, 22, 2222, 65535]) {
    const res = await ctx.request(`/api/pair/bootstrap?os=windows&port=${port}`);
    expect(res.status).toBe(200);
    expect(res.json.kind).toBe('command');
    expect(res.json.shell).toBe('windows');

    const cmd = res.json.text;
    expect(typeof cmd).toBe('string');
    expect(res.json.length).toBe(cmd.length);
    expect(cmd.length).toBeLessThan(2000);
    expect(/[\r\n]/.test(cmd)).toBe(false);

    const match = /^powershell -nop -ep Bypass -c "([^"]+)"$/.exec(cmd);
    expect(match !== null).toBe(true);
    const inner = match[1];
    expect(/[$`%"]/.test(inner)).toBe(false);
    expect(inner).toContain(`Port ${port}`);
    expect(inner).toContain(`WindowsSshLink-Any-${port}`);
    expect(inner).toContain('IPv4DefaultGateway');
    expect(inner).toContain('IPv4Address');
    expect(inner).toContain('[Environment]::UserName');

    const ps51 = parsePowerShellAst('powershell.exe', inner);
    expect(ps51.status).toBe(0);
    if (hasPwsh) {
      const ps7 = parsePowerShellAst('pwsh.exe', inner);
      expect(ps7.status).toBe(0);
    }
  }

  // 真实提取引导命令尾段执行多拓扑行为验证（禁止测试自造脚本副本）：
  // 拓扑 1：单物理网卡双静态 IP（网关在副网段）+ WSL 虚拟交换机 + 169.254 链路本地地址，内核路由命中发起端同网段 IP 排第一并剔除 WSL
  const win22 = await ctx.request('/api/pair/bootstrap?os=windows&port=22');
  const outDualAndWsl = evalExtractedWindowsAddressTail(
    win22.json.text,
    [
      'function Find-NetRoute{[CmdletBinding()]param($RemoteIPAddress)[pscustomobject]@{IPAddress="192.0.2.220"}}',
      'function gip{[CmdletBinding()]param()' +
        '@(' +
        '[pscustomobject]@{InterfaceAlias="vEthernet (WSL (Hyper-V firewall))";IPv4DefaultGateway=$null;IPv4Address=@([pscustomobject]@{IPAddress="172.24.16.1"})},' +
        '[pscustomobject]@{InterfaceAlias="以太网";IPv4DefaultGateway="198.51.100.254";IPv4Address=@([pscustomobject]@{IPAddress="198.51.100.243"},[pscustomobject]@{IPAddress="192.0.2.220"},[pscustomobject]@{IPAddress="169.254.9.9"})}' +
      ')}',
    ].join(';'),
  );
  expect(outDualAndWsl.startsWith('地址: 192.0.2.220 / 198.51.100.243 账号: ')).toBe(true);
  expect(outDualAndWsl.includes('172.24.16.1')).toBe(false);
  expect(outDualAndWsl.includes('169.254.')).toBe(false);

  // 拓扑 2：单物理 IP + WSL + Docker + VMnet 仅主机网桥 -> 仅回显唯一物理局域网地址
  const outWslFiltered = evalExtractedWindowsAddressTail(
    win22.json.text,
    [
      'function Find-NetRoute{[CmdletBinding()]param($RemoteIPAddress)$null}',
      'function gip{[CmdletBinding()]param()@(' +
        '[pscustomobject]@{InterfaceAlias="vEthernet (WSL)";IPv4DefaultGateway=$null;IPv4Address=@([pscustomobject]@{IPAddress="172.24.16.1"})},' +
        '[pscustomobject]@{InterfaceAlias="DockerNAT";IPv4DefaultGateway=$null;IPv4Address=@([pscustomobject]@{IPAddress="10.0.75.1"})},' +
        '[pscustomobject]@{InterfaceAlias="VMware Network Adapter VMnet8";IPv4DefaultGateway=$null;IPv4Address=@([pscustomobject]@{IPAddress="198.18.0.1"})},' +
        '[pscustomobject]@{InterfaceAlias="以太网";IPv4DefaultGateway="192.0.2.1";IPv4Address=@([pscustomobject]@{IPAddress="192.0.2.223"})}' +
      ')}',
    ].join(';'),
  );
  expect(outWslFiltered.startsWith('地址: 192.0.2.223 账号: ')).toBe(true);

  // 拓扑 3：Hyper-V 外部桥接虚拟交换机（带默认网关）+ WSL 内部交换机（无默认网关）+ 自定义端口 2222
  const win2222 = await ctx.request('/api/pair/bootstrap?os=windows&port=2222');
  const outExternalVSwitch = evalExtractedWindowsAddressTail(
    win2222.json.text,
    [
      'function Find-NetRoute{[CmdletBinding()]param($RemoteIPAddress)$null}',
      'function gip{[CmdletBinding()]param()@(' +
        '[pscustomobject]@{InterfaceAlias="vEthernet (WSL)";IPv4DefaultGateway=$null;IPv4Address=@([pscustomobject]@{IPAddress="172.24.16.1"})},' +
        '[pscustomobject]@{InterfaceAlias="vEthernet (External)";IPv4DefaultGateway="192.0.2.1";IPv4Address=@([pscustomobject]@{IPAddress="192.0.2.88"})}' +
      ')}',
    ].join(';'),
  );
  expect(outExternalVSwitch.startsWith('地址: 192.0.2.88:2222 账号: ')).toBe(true);

  // 真实提取 sshd_config 改写段，连续执行两次验证幂等与无 BOM UTF-8
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sel-win-boot-'));
  try {
    const sshDir = path.join(tmpDir, 'ssh');
    fs.mkdirSync(sshDir, { recursive: true });
    const cfgPath = path.join(sshDir, 'sshd_config');
    fs.writeFileSync(cfgPath, 'PasswordAuthentication no\r\nSubsystem sftp sftp-server.exe\r\n', 'utf8');
    const inner22 = extractWindowsInner(win22.json.text);
    const envStart = inner22.indexOf('sv n ');
    const writeEnd = inner22.indexOf(';sv r WindowsSshLink-Any-');
    expect(envStart > 0 && writeEnd > envStart).toBe(true);
    const rewriteSegment = inner22
      .slice(envStart, writeEnd)
      .replace('(gc env:ProgramData)', `'${tmpDir.replace(/'/g, "''")}'`);
    for (let pass = 0; pass < 2; pass += 1) {
      const runRewrite = spawnSync('powershell.exe', [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `sv ErrorActionPreference 1;function g{echo (gv args -v|gv -v)};${rewriteSegment}`,
      ], { encoding: 'utf8', windowsHide: true });
      expect(runRewrite.status).toBe(0);
    }
    const rawBytes = fs.readFileSync(cfgPath);
    expect(rawBytes[0] === 0xef && rawBytes[1] === 0xbb && rawBytes[2] === 0xbf).toBe(false);
    const rewritten = rawBytes.toString('utf8');
    expect(rewritten).toContain('# BEGIN WINDOWS-SSH-LINK\r\nPort 22\r\nPubkeyAuthentication yes\r\n# END WINDOWS-SSH-LINK');
    expect(rewritten).toContain('# ssh-link temp-password: auto\r\nPasswordAuthentication yes\r\nAuthenticationMethods any');
    expect(rewritten).toContain('# ssh-link temp-disabled: PasswordAuthentication no');
    expect(rewritten.split('# BEGIN WINDOWS-SSH-LINK').length - 1).toBe(1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('AC-001 Linux 引导脚本通过 sh -n 校验，macOS 返回 manual，bootstrap 剪贴板由引擎自填且拒收外部 text', async () => {
  ctx = await startSandboxWeb('');

  const linuxRes = await ctx.request('/api/pair/bootstrap?os=linux&port=2222');
  expect(linuxRes.status).toBe(200);
  expect(linuxRes.json.kind).toBe('command');
  expect(linuxRes.json.shell).toBe('linux');
  expect(linuxRes.json.text.startsWith('sudo sh -c ')).toBe(true);

  const shCheck = spawnSync('sh', ['-n'], {
    input: linuxRes.json.text,
    encoding: 'utf8',
    windowsHide: true,
  });
  expect(shCheck.status).toBe(0);

  const macRes = await ctx.request('/api/pair/bootstrap?os=macos&port=22');
  expect(macRes.status).toBe(200);
  expect(macRes.json).toEqual({ kind: 'manual', shell: 'macos' });

  const badBootClip = await ctx.request('/api/clipboard', {
    body: { purpose: 'bootstrap', os: 'windows', port: 22, text: 'echo injected' },
  });
  expect(badBootClip.status).toBe(400);
  expect(badBootClip.json.error.code).toBe('INVALID_FIELD');

  const winBoot = await ctx.request('/api/pair/bootstrap?os=windows&port=2222');
  const okBootClip = await ctx.request('/api/clipboard', {
    body: { purpose: 'bootstrap', os: 'windows', port: 2222 },
  });
  expect(okBootClip.status).toBe(200);
  expect(okBootClip.json).toEqual({ ok: true });

  const entries = readRecordedClipboard(ctx.clipboardFile);
  expect(entries.length).toBe(1);
  expect(entries[0].purpose).toBe('bootstrap');
  expect(entries[0].text).toBe(winBoot.json.text);
  expect(entries[0].formats).toContain('CanIncludeInClipboardHistory');
  expect(entries[0].formats).toContain('CanUploadToCloudClipboard');
  expect(entries[0].formats.includes('ExcludeClipboardContentFromMonitorProcessing')).toBe(false);

  // 真实提取 Linux 引导尾段在 sh 下验证路由优先 + docker0/virbr0/veth 过滤
  const linuxOut = evalExtractedLinuxAddressTail(
    linuxRes.json.text,
    [
      'ip() {',
      '  if [ "$1" = "-4" ] && [ "$2" = "route" ] && [ "$3" = "get" ]; then',
      '    echo "192.0.2.10 dev eth0 src 192.0.2.220 uid 0";',
      '  elif [ "$1" = "-4" ] && [ "$2" = "route" ] && [ "$3" = "show" ]; then',
      '    echo "default via 198.51.100.254 dev eth0";',
      '  elif [ "$1" = "-4" ] && [ "$2" = "-o" ] && [ "$3" = "addr" ]; then',
      '    if [ "$5" = "dev" ]; then',
      '      printf "%s\\n" "2: eth0    inet 198.51.100.243/24 brd 198.51.100.255 scope global eth0" "2: eth0    inet 192.0.2.220/23 brd 192.0.3.255 scope global eth0";',
      '    else',
      '      printf "%s\\n" "2: eth0    inet 198.51.100.243/24 scope global eth0" "2: eth0    inet 192.0.2.220/23 scope global eth0" "3: docker0    inet 172.17.0.1/16 scope global docker0" "4: virbr0    inet 198.18.122.1/24 scope global virbr0" "5: veth9a    inet 169.254.3.4/16 scope global veth9a";',
      '    fi;',
      '  fi;',
      '};',
      'hostname() { echo "172.17.0.1 198.51.100.243 192.0.2.220"; }',
    ].join(' '),
  );
  expect(linuxOut).toBe('地址: 192.0.2.220:2222 / 198.51.100.243:2222 账号: ubuntu');
});

test('源码静态不变量门禁：生产前端组件禁止硬编码原型假 IP 192.168.*', () => {
  const files = fs.readdirSync(WEB_SRC_DIR).filter(name => /\.(ts|tsx)$/.test(name));
  expect(files.length > 0).toBe(true);
  const offenders = [];
  for (const name of files) {
    const content = fs.readFileSync(path.join(WEB_SRC_DIR, name), 'utf8');
    if (/192\.168\./.test(content)) {
      offenders.push(name);
    }
  }
  expect(offenders).toEqual([]);
});
