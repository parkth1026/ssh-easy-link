import { afterEach, expect, test } from '../m1/harness.mjs';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startSandboxWeb } from '../m2/helpers.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEB_SRC_DIR = path.resolve(THIS_DIR, '../../web');

const WINDOWS_INSTALL_STEP_ID = 'install';
const WINDOWS_CONFIG_STEP_ID = 'config';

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

function stepById(steps, id) {
  expect(Array.isArray(steps)).toBe(true);
  const step = steps.find(item => item?.id === id);
  expect(step !== undefined && step !== null).toBe(true);
  return step;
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

const INSTALL_MOCK_PRELUDE = String.raw`
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$OutputEncoding = [Text.Encoding]::UTF8
$ErrorActionPreference = 'Continue'
function Write-Host { param([Parameter(Position=0)]$Object,$ForegroundColor,$f) Write-Output ("MSG:" + $Object) }
function Log([string]$line) { Add-Content -Path $env:SEL_MOCK_LOG -Value $line -Encoding UTF8 }
function Get-Service {
  [CmdletBinding()] param([Parameter(Position=0)]$Name)
  if ($Name -eq 'sshd') {
    if ((Test-Path (Join-Path $env:SEL_MOCK_DIR 'sshd-present')) -or $env:SEL_MOCK_SSHD -eq '1') {
      return [pscustomobject]@{ Name = 'sshd' }
    }
  }
  return $null
}
function Get-Command {
  [CmdletBinding()] param([Parameter(Position=0)]$Name)
  if ($Name -eq 'winget' -and $env:SEL_MOCK_WINGET_PRESENT -eq '1') {
    return [pscustomobject]@{ Name = 'winget' }
  }
  return $null
}
function curl.exe {
  Log ("curl:" + ($args -join '|'))
  if ($env:SEL_MOCK_CURL -eq 'ok') {
    for ($i = 0; $i -lt $args.Count; $i++) {
      if ($args[$i] -eq '-o' -and ($i + 1) -lt $args.Count) {
        Set-Content -Path ([string]$args[$i + 1]) -Value 'fake-msi' -NoNewline -Encoding ASCII
      }
    }
  }
}
function Get-FileHash {
  [CmdletBinding()] param([Parameter(Position=0)]$Path,[string]$Algorithm)
  if ($env:SEL_MOCK_HASH -eq 'ok') {
    return [pscustomobject]@{ Hash = '788D8643464A01EB63640A2FD746F9ED23D106B5A901A35F88DC8CD40E446AC9' }
  }
  return [pscustomobject]@{ Hash = ('0' * 64) }
}
function Get-AuthenticodeSignature {
  [CmdletBinding()] param([Parameter(Position=0)]$Path)
  return [pscustomobject]@{
    Status = $env:SEL_MOCK_SIG_STATUS
    SignerCertificate = [pscustomobject]@{ Subject = $env:SEL_MOCK_SIG_SUBJECT }
  }
}
function Start-Process {
  $exe = [string]$args[0]
  $flatArgs = $args | ForEach-Object { if ($_ -is [array]) { $_ -join ' ' } else { [string]$_ } }
  Log ("start:" + $exe + ":" + ($flatArgs -join '|'))
  if ($exe -eq 'winget') {
    if ($env:SEL_MOCK_WINGET_MAKES_SSHD -eq '1') {
      Set-Content -Path (Join-Path $env:SEL_MOCK_DIR 'sshd-present') -Value '1'
    }
    $proc = New-Object psobject
    $proc | Add-Member -MemberType ScriptMethod -Name WaitForExit -Value {
      param([int]$ms)
      Add-Content -Path $env:SEL_MOCK_LOG -Value ("wait:" + $ms)
      return -not ($env:SEL_MOCK_WINGET_TIMEOUT -eq '1')
    }
    return $proc
  }
  if ($exe -eq 'msiexec.exe') {
    if ($env:SEL_MOCK_MSI_MAKES_SSHD -eq '1') {
      Set-Content -Path (Join-Path $env:SEL_MOCK_DIR 'sshd-present') -Value '1'
    }
    return [pscustomobject]@{ ExitCode = [int]$env:SEL_MOCK_MSI_EXIT }
  }
  if ($exe -eq 'dism.exe') {
    if ($env:SEL_MOCK_DISM_MAKES_SSHD -eq '1') {
      Set-Content -Path (Join-Path $env:SEL_MOCK_DIR 'sshd-present') -Value '1'
    }
    return [pscustomobject]@{ ExitCode = [int]$env:SEL_MOCK_DISM_EXIT }
  }
  throw "unexpected Start-Process $exe"
}
`;

function runExtractedInstall(fullCommand, scenario = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sel-install-'));
  const logFile = path.join(dir, 'mock.log');
  fs.writeFileSync(logFile, '');
  const envValues = {
    SEL_MOCK_SSHD: '0',
    SEL_MOCK_WINGET_PRESENT: '0',
    SEL_MOCK_WINGET_TIMEOUT: '0',
    SEL_MOCK_WINGET_MAKES_SSHD: '0',
    SEL_MOCK_CURL: 'fail',
    SEL_MOCK_HASH: 'ok',
    SEL_MOCK_SIG_STATUS: 'Valid',
    SEL_MOCK_SIG_SUBJECT: 'CN=Microsoft Corporation, O=Microsoft Corporation, L=Redmond, S=Washington, C=US',
    SEL_MOCK_MSI_EXIT: '1603',
    SEL_MOCK_MSI_MAKES_SSHD: '0',
    SEL_MOCK_DISM_EXIT: '1',
    SEL_MOCK_DISM_MAKES_SSHD: '0',
    ...scenario,
  };
  const env = {
    ...process.env,
    TEMP: dir,
    TMP: dir,
    SEL_MOCK_DIR: dir,
    SEL_MOCK_LOG: logFile,
  };
  for (const [key, value] of Object.entries(envValues)) {
    env[key] = String(value);
  }
  const inner = extractWindowsInner(fullCommand);
  const adminGuard = "if(!([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(544)){p '需管理员';exit 1};";
  expect(inner.includes(adminGuard)).toBe(true);
  // 测试机可能不是管理员：只移除管理员守卫这一句，其余提取出的真实脚本原样执行。
  const testableInner = inner.replace(adminGuard, '');
  const res = spawnSync('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    `${INSTALL_MOCK_PRELUDE};${testableInner}`,
  ], {
    env,
    encoding: 'utf8',
    windowsHide: true,
  });
  const lines = fs.existsSync(logFile)
    ? fs.readFileSync(logFile, 'utf8')
      .replace(/^\uFEFF/, '')
      .split(/\r?\n/)
      .filter(Boolean)
    : [];
  return {
    status: res.status,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
    lines,
    msiPath: path.join(dir, 'sel-openssh.msi'),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

test('AC-001 Windows 两条引导命令在端口 1/22/2222/65535 均少于 2000 字符、单行零禁符、双 PowerShell 零语法错并回显地址账号', async () => {
  ctx = await startSandboxWeb('');
  const hasPwsh = spawnSync('pwsh.exe', ['-NoProfile', '-Command', 'exit 0'], { windowsHide: true }).status === 0;

  for (const port of [1, 22, 2222, 65535]) {
    const res = await ctx.request(`/api/pair/bootstrap?os=windows&port=${port}`);
    expect(res.status).toBe(200);
    expect(res.json.kind).toBe('command');
    expect(res.json.shell).toBe('windows');
    expect(res.json.steps.length).toBe(2);
    expect(res.json.steps.map(step => step.id)).toEqual([WINDOWS_INSTALL_STEP_ID, WINDOWS_CONFIG_STEP_ID]);
    expect(res.json.steps.map(step => step.label)).toEqual(['安装 OpenSSH', '配置并开启 SSH']);

    for (const step of res.json.steps) {
      const cmd = step.text;
      expect(typeof cmd).toBe('string');
      expect(step.length).toBe(cmd.length);
      expect(step.length).toBeLessThan(2000);
      expect(Buffer.byteLength(cmd, 'utf8')).toBeLessThan(2000);
      expect(/[\r\n]/.test(cmd)).toBe(false);

      const match = /^powershell -nop -ep Bypass -c "([^"]+)"$/.exec(cmd);
      expect(match !== null).toBe(true);
      const inner = match[1];
      expect(/[$`%"]/.test(inner)).toBe(false);

      if (step.id === WINDOWS_INSTALL_STEP_ID) {
        for (const token of [
          'IsInRole(544)',
          'Microsoft.OpenSSH.Preview',
          '--version',
          '10.4.0.0',
          '--accept-package-agreements',
          '--accept-source-agreements',
          '--disable-interactivity',
          'WaitForExit(180000)',
          'curl.exe',
          'https://github.com/PowerShell/Win32-OpenSSH/releases/download/10.4.0.0p1-Preview/OpenSSH-Win64-v10.4.0.0.msi',
          '788d8643464a01eb63640a2fd746f9ed23d106b5a901a35f88dc8cd40e446ac9',
          'Get-AuthenticodeSignature',
          'Microsoft Corporation',
          'msiexec.exe',
          'ADDLOCAL=Client,Server',
          'dism.exe',
          'OpenSSH.Server~~~~0.0.1.0',
          'UseWUServer',
          'RepairContentServerSource=2',
          '/LimitAccess',
        ]) {
          expect(inner).toContain(token);
        }
      } else {
        expect(inner).toContain(`Port ${port}`);
        expect(inner).toContain(`WindowsSshLink-Any-${port}`);
        expect(inner).toContain('IPv4DefaultGateway');
        expect(inner).toContain('IPv4Address');
        expect(inner).toContain('[Environment]::UserName');
        expect(inner).toContain('请先运行第一条安装命令');
      }

      const ps51 = parsePowerShellAst('powershell.exe', inner);
      expect(ps51.status).toBe(0);
      if (hasPwsh) {
        const ps7 = parsePowerShellAst('pwsh.exe', inner);
        expect(ps7.status).toBe(0);
      }
    }
  }

  // 真实提取配置命令尾段执行多拓扑行为验证（禁止测试自造脚本副本）：
  // 拓扑 1：单物理网卡双静态 IP（网关在副网段）+ WSL 虚拟交换机 + 169.254 链路本地地址，内核路由命中发起端同网段 IP 排第一并剔除 WSL
  const win22 = await ctx.request('/api/pair/bootstrap?os=windows&port=22');
  const config22 = stepById(win22.json.steps, WINDOWS_CONFIG_STEP_ID).text;
  const outDualAndWsl = evalExtractedWindowsAddressTail(
    config22,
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
    config22,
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
  const config2222 = stepById(win2222.json.steps, WINDOWS_CONFIG_STEP_ID).text;
  const outExternalVSwitch = evalExtractedWindowsAddressTail(
    config2222,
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
    const inner22 = extractWindowsInner(config22);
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

test('AC-001 Windows 安装命令按 winget -> 官方 MSI -> DISM 顺序兜底且校验/失败路径不越权执行', async () => {
  ctx = await startSandboxWeb('');
  const boot = await ctx.request('/api/pair/bootstrap?os=windows&port=22');
  const installText = stepById(boot.json.steps, WINDOWS_INSTALL_STEP_ID).text;

  const runs = [];
  const run = (scenario) => {
    const result = runExtractedInstall(installText, scenario);
    runs.push(result);
    return result;
  };
  try {
    // 已存在 sshd：直接跳过安装，退出码 0，不调用任何安装器
    const existing = run({ SEL_MOCK_SSHD: '1' });
    expect(existing.status).toBe(0);
    expect(existing.stdout).toContain('OpenSSH 已装');
    expect(existing.lines.some(line => line.startsWith('start:') || line.startsWith('curl:'))).toBe(false);

    // winget 存在且成功：不进入 curl/MSI/DISM
    const wingetOk = run({
      SEL_MOCK_WINGET_PRESENT: '1',
      SEL_MOCK_WINGET_MAKES_SSHD: '1',
    });
    expect(wingetOk.status).toBe(0);
    expect(wingetOk.stdout).toContain('winget 安装中');
    expect(wingetOk.stdout).toContain('安装完成');
    expect(wingetOk.lines.some(line => line.startsWith('wait:180000'))).toBe(true);
    const wingetCall = wingetOk.lines.find(line => line.startsWith('start:winget:'));
    expect(wingetCall).toContain('Microsoft.OpenSSH.Preview');
    expect(wingetCall).toContain('--version');
    expect(wingetCall).toContain('10.4.0.0');
    expect(wingetOk.lines.some(line => line.startsWith('curl:') || line.startsWith('start:msiexec') || line.startsWith('start:dism'))).toBe(false);

    // winget 超时：立即失败退出，绝不落到 MSI/DISM
    const wingetTimeout = run({
      SEL_MOCK_WINGET_PRESENT: '1',
      SEL_MOCK_WINGET_TIMEOUT: '1',
    });
    expect(wingetTimeout.status).toBe(1);
    expect(wingetTimeout.stdout).toContain('winget 超时');
    expect(wingetTimeout.lines.some(line => line.startsWith('curl:') || line.startsWith('start:msiexec') || line.startsWith('start:dism'))).toBe(false);

    // winget 缺失 + MSI 下载失败：落到 DISM 并成功
    const downloadFail = run({
      SEL_MOCK_CURL: 'fail',
      SEL_MOCK_DISM_EXIT: '0',
      SEL_MOCK_DISM_MAKES_SSHD: '1',
    });
    expect(downloadFail.status).toBe(0);
    expect(downloadFail.stdout).toContain('MSI 下载失败');
    expect(downloadFail.stdout).toContain('DISM 安装中');
    expect(downloadFail.stdout).toContain('安装完成');
    expect(downloadFail.lines.some(line => line.startsWith('start:winget'))).toBe(false);
    expect(downloadFail.lines.some(line => line.startsWith('start:msiexec'))).toBe(false);
    const curlCall = downloadFail.lines.find(line => line.startsWith('curl:'));
    expect(curlCall).toContain('https://github.com/PowerShell/Win32-OpenSSH/releases/download/10.4.0.0p1-Preview/OpenSSH-Win64-v10.4.0.0.msi');
    expect(curlCall).toContain('--max-time|180');
    expect(downloadFail.lines.some(line => line.startsWith('start:dism'))).toBe(true);
    expect(fs.existsSync(downloadFail.msiPath)).toBe(false);

    // MSI 哈希失败：删除临时文件、绝不运行 msiexec，落到 DISM
    const hashFail = run({
      SEL_MOCK_CURL: 'ok',
      SEL_MOCK_HASH: 'bad',
      SEL_MOCK_DISM_EXIT: '0',
      SEL_MOCK_DISM_MAKES_SSHD: '1',
    });
    expect(hashFail.status).toBe(0);
    expect(hashFail.stdout).toContain('MSI 校验失败');
    expect(hashFail.lines.some(line => line.startsWith('start:msiexec'))).toBe(false);
    expect(hashFail.lines.some(line => line.startsWith('start:dism'))).toBe(true);
    expect(fs.existsSync(hashFail.msiPath)).toBe(false);

    // 签名状态或签名主体任一不符：绝不运行 msiexec，落到 DISM
    for (const scenario of [
      { SEL_MOCK_CURL: 'ok', SEL_MOCK_SIG_STATUS: 'NotSigned' },
      { SEL_MOCK_CURL: 'ok', SEL_MOCK_SIG_SUBJECT: 'CN=Example Corp' },
    ]) {
      const signatureFail = run({
        ...scenario,
        SEL_MOCK_DISM_EXIT: '0',
        SEL_MOCK_DISM_MAKES_SSHD: '1',
      });
      expect(signatureFail.status).toBe(0);
      expect(signatureFail.stdout).toContain('MSI 校验失败');
      expect(signatureFail.lines.some(line => line.startsWith('start:msiexec'))).toBe(false);
      expect(signatureFail.lines.some(line => line.startsWith('start:dism'))).toBe(true);
      expect(fs.existsSync(signatureFail.msiPath)).toBe(false);
    }

    // MSI 校验通过且 msiexec 非成功退出码：清理临时文件、直接失败，绝不落 DISM
    const msiFail = run({
      SEL_MOCK_CURL: 'ok',
      SEL_MOCK_MSI_EXIT: '1603',
      SEL_MOCK_DISM_EXIT: '0',
      SEL_MOCK_DISM_MAKES_SSHD: '1',
    });
    expect(msiFail.status).toBe(1);
    expect(msiFail.stdout).toContain('MSI 安装失败');
    expect(msiFail.lines.some(line => line.startsWith('start:msiexec'))).toBe(true);
    expect(msiFail.lines.some(line => line.startsWith('start:dism'))).toBe(false);
    expect(msiFail.stdout).not.toContain('DISM 安装中');
    expect(fs.existsSync(msiFail.msiPath)).toBe(false);

    // MSI 成功：退出码 0 与 3010 都算成功，3010 打印需重启，均不落 DISM
    const msiOk = run({
      SEL_MOCK_CURL: 'ok',
      SEL_MOCK_MSI_EXIT: '0',
      SEL_MOCK_MSI_MAKES_SSHD: '1',
      SEL_MOCK_DISM_EXIT: '0',
    });
    expect(msiOk.status).toBe(0);
    const features = msiOk.lines
      .filter(line => line.startsWith('start:msiexec.exe:'))
      .flatMap(line => line.split(/[\s|]+/).filter(arg => arg.startsWith('ADDLOCAL=')));
    expect(features).toEqual(['ADDLOCAL=Client,Server']);
    expect(msiOk.stdout).toContain('安装完成');
    expect(msiOk.lines.some(line => line.startsWith('start:dism'))).toBe(false);
    expect(fs.existsSync(msiOk.msiPath)).toBe(false);

    const msiReboot = run({
      SEL_MOCK_CURL: 'ok',
      SEL_MOCK_MSI_EXIT: '3010',
      SEL_MOCK_MSI_MAKES_SSHD: '1',
      SEL_MOCK_DISM_EXIT: '0',
    });
    expect(msiReboot.status).toBe(0);
    expect(msiReboot.stdout).toContain('需重启');
    expect(msiReboot.stdout).toContain('安装完成');
    expect(msiReboot.lines.some(line => line.startsWith('start:dism'))).toBe(false);

    // DISM 失败：打印 WSUS 排障提示并退出非零，不宣称成功
    const dismFail = run({
      SEL_MOCK_CURL: 'fail',
      SEL_MOCK_DISM_EXIT: '1',
    });
    expect(dismFail.status).toBe(1);
    expect(dismFail.stdout).toContain('UseWUServer=0');
    expect(dismFail.stdout).toContain('RepairContentServerSource=2');
    expect(dismFail.stdout).toContain('/LimitAccess');
    expect(dismFail.stdout).not.toContain('安装完成');
  } finally {
    for (const item of runs) {
      item.cleanup();
    }
  }
});

test('AC-001 Linux 引导脚本通过 sh -n 校验，macOS 返回 manual，bootstrap 剪贴板按 step 精确复制且拒收外部 text', async () => {
  ctx = await startSandboxWeb('');

  const linuxRes = await ctx.request('/api/pair/bootstrap?os=linux&port=2222');
  expect(linuxRes.status).toBe(200);
  expect(linuxRes.json.kind).toBe('command');
  expect(linuxRes.json.shell).toBe('linux');
  expect(linuxRes.json.steps.length).toBe(1);
  expect(linuxRes.json.steps[0].id).toBe('setup');
  expect(linuxRes.json.steps[0].label).toBe('安装并开启 SSH');
  expect(linuxRes.json.steps[0].length).toBe(linuxRes.json.steps[0].text.length);
  const linuxText = linuxRes.json.steps[0].text;
  expect(linuxText.startsWith('sudo sh -c ')).toBe(true);

  const shCheck = spawnSync('sh', ['-n'], {
    input: linuxText,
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

  const unknownStepClip = await ctx.request('/api/clipboard', {
    body: { purpose: 'bootstrap', os: 'windows', port: 2222, step: 'bogus' },
  });
  expect(unknownStepClip.status).toBe(400);
  expect(unknownStepClip.json.error.code).toBe('INVALID_FIELD');
  expect(typeof unknownStepClip.json.error.fields?.step).toBe('string');

  const winBoot = await ctx.request('/api/pair/bootstrap?os=windows&port=2222');
  const installText = stepById(winBoot.json.steps, WINDOWS_INSTALL_STEP_ID).text;
  const configText = stepById(winBoot.json.steps, WINDOWS_CONFIG_STEP_ID).text;

  const configClip = await ctx.request('/api/clipboard', {
    body: { purpose: 'bootstrap', os: 'windows', port: 2222, step: WINDOWS_CONFIG_STEP_ID },
  });
  expect(configClip.status).toBe(200);
  expect(configClip.json).toEqual({ ok: true });

  const defaultClip = await ctx.request('/api/clipboard', {
    body: { purpose: 'bootstrap', os: 'windows', port: 2222 },
  });
  expect(defaultClip.status).toBe(200);
  expect(defaultClip.json).toEqual({ ok: true });

  const linuxClip = await ctx.request('/api/clipboard', {
    body: { purpose: 'bootstrap', os: 'linux', port: 2222, step: 'setup' },
  });
  expect(linuxClip.status).toBe(200);
  expect(linuxClip.json).toEqual({ ok: true });

  const entries = readRecordedClipboard(ctx.clipboardFile);
  expect(entries.length).toBe(3);
  for (const entry of entries) {
    expect(entry.purpose).toBe('bootstrap');
    expect(entry.formats).toContain('CanIncludeInClipboardHistory');
    expect(entry.formats).toContain('CanUploadToCloudClipboard');
    expect(entry.formats.includes('ExcludeClipboardContentFromMonitorProcessing')).toBe(false);
  }
  expect(entries[0].text).toBe(configText);
  expect(entries[1].text).toBe(installText);
  expect(entries[2].text).toBe(linuxText);

  // 真实提取 Linux 引导尾段在 sh 下验证路由优先 + docker0/virbr0/veth 过滤
  const linuxOut = evalExtractedLinuxAddressTail(
    linuxText,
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
