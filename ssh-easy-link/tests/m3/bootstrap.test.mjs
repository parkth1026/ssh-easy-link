import { afterEach, expect, test } from '../m1/harness.mjs';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { startSandboxWeb } from '../m2/helpers.mjs';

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
  const check = spawnSync(shellExe, [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    '$t=$null;$e=$null;[void][System.Management.Automation.Language.Parser]::ParseInput($env:SEL_BOOT_INNER,[ref]$t,[ref]$e);if($e.Count -gt 0){$e| Out-String|Write-Error;exit 1}',
  ], {
    env: { ...process.env, SEL_BOOT_INNER: scriptText },
    encoding: 'utf8',
    windowsHide: true,
  });
  return check;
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
});
