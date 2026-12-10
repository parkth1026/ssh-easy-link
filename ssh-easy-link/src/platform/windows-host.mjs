// Windows host adapter (C# WindowsHost): sshd service, local accounts, listeners, firewall, OpenSSH install.
// Read-only queries go through bun:ffi; changes use the same system tools as the C# version (sc.exe, DISM, fixed
// PowerShell firewall script).
import fs from 'node:fs';
import path from 'node:path';
import { native } from './index.mjs';
import * as acl from '../acl.mjs';
import { requireSuccess } from '../runner.mjs';
import { FIREWALL_SCRIPT, encodePowerShell } from '../remote-scripts.mjs';
import { setTimeout as sleep } from 'node:timers/promises';
import { FIREWALL_PATTERN } from '../sshdconfig.mjs';
import { findTool } from '../network.mjs';

const SERVICE_KEY = 'SYSTEM\\CurrentControlSet\\Services\\sshd';
const PROFILE_LIST = 'SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\ProfileList';
const expand = text => text.replace(/%([^%]+)%/g, (whole, name) => {
  const key = Object.keys(process.env).find(k => k.toLowerCase() === name.toLowerCase());
  return key ? process.env[key] : whole;
});
const programData = () => process.env.ProgramData || 'C:\\ProgramData';
const system32 = () => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');

export class WindowsHost {
  constructor(runner) { this.runner = runner; }
  requireAdmin() { acl.requireAdmin(); }
  get adminKeysFile() { return path.join(programData(), 'ssh', 'administrators_authorized_keys'); }

  /** { exe, config, state, pid, startType } of the registered sshd service, or null when not installed. */
  service() {
    if (!native.registryKeyExists(SERVICE_KEY)) return null;
    const image = expand(native.registryString(SERVICE_KEY, 'ImagePath') ?? '');
    const m = /^(?:"([^"]+)"|(.+?\.exe))(?:\s|$)/i.exec(image);
    if (!m) throw new Error('无法解析 sshd ImagePath。');
    const exe = m[1] ?? m[2];
    if (!path.isAbsolute(exe) || !fs.existsSync(exe)) throw new Error(`sshd 服务程序不存在：${exe}`);
    const f = /(?:^|\s)-f\s+(?:"([^"]+)"|(\S+))/.exec(image);
    const config = f ? (f[1] ?? f[2]) : path.join(programData(), 'ssh', 'sshd_config');
    if (!path.isAbsolute(config)) throw new Error('sshd 自定义配置必须是绝对路径。');
    const status = native.serviceStatus('sshd');
    if (!status) return null;
    return { exe, config, state: status.state, pid: status.pid, startType: native.registryDword(SERVICE_KEY, 'Start') ?? 0 };
  }

  /** Local account → { name, sid, admin, profile }. Only local accounts are configured automatically. */
  account(user) {
    let name = user;
    if (user.includes('\\')) {
      const split = user.split('\\');
      const machine = process.env.COMPUTERNAME ?? '';
      if (split.length !== 2 || (split[0] !== '.' && split[0].toLowerCase() !== machine.toLowerCase())) throw new Error('自动配置仅支持本地 Windows 账号。');
      name = split[1];
    }
    if (!/^[\p{L}\p{N}_.-]+$/u.test(name)) throw new Error('本地用户名不支持。');
    const info = native.localUser(name);
    if (info.flags & 2) throw new Error('目标账号已禁用。');
    const adminGroup = native.lookupAccountName(acl.ADMIN);
    const admin = info.groups.some(g => g.toLowerCase() === adminGroup.toLowerCase());
    const rawProfile = native.registryString(`${PROFILE_LIST}\\${info.sid}`, 'ProfileImagePath');
    const profile = rawProfile ? expand(rawProfile) : null;
    if (!admin && (!profile || !fs.existsSync(profile))) throw new Error('普通账号无真实 profile；请先在本机用该账号登录一次。');
    return { name: info.name, sid: info.sid, admin, profile };
  }

  /** authorized_keys paths of every local profile (restore accepts only files the tool could have written). */
  profileKeyFiles() {
    return native.registrySubkeys(PROFILE_LIST).flatMap(sid => {
      const profile = native.registryString(`${PROFILE_LIST}\\${sid}`, 'ProfileImagePath');
      return profile ? [path.join(expand(profile), '.ssh', 'authorized_keys')] : [];
    });
  }

  async start(restart, automatic) {
    acl.requireAdmin();
    const sc = path.join(system32(), 'sc.exe');
    if (automatic) requireSuccess(await this.runner.run(sc, ['config', 'sshd', 'start=', 'auto']), 'sshd 启动类型');
    if (restart && this.service().state !== 1) {
      const stop = await this.runner.run(sc, ['stop', 'sshd']);
      if (stop.exitCode !== 0 && stop.exitCode !== 1062) requireSuccess(stop, '停止 sshd');
      await this.waitState(1);
    }
    if (this.service().state !== 4) {
      const start = await this.runner.run(sc, ['start', 'sshd']);
      if (start.exitCode !== 0 && start.exitCode !== 1056) requireSuccess(start, '启动 sshd');
      await this.waitState(4);
    }
  }
  async waitState(wanted) {
    const deadline = Date.now() + 25000;
    while (this.service().state !== wanted) {
      if (Date.now() > deadline) throw new Error('sshd 状态转换超时。');
      await sleep(250);
    }
  }

  /** An IPv4 listener on the port owned by the running service's PID (not just "something listens"). */
  listens(service, port) {
    return service.state === 4 && native.tcpListeners().some(row => row.port === port && row.pid === service.pid && row.firstOctet !== 127);
  }

  async install() {
    acl.requireAdmin();
    let standalone = null;
    try { standalone = findTool('sshd'); } catch { /* none */ }
    if (standalone) throw new Error('已有独立版 sshd 但没有服务；先用对应安装包注册服务，避免叠装。');
    const result = await this.runner.run(path.join(system32(), 'dism.exe'), ['/Online', '/Add-Capability', '/CapabilityName:OpenSSH.Server~~~~0.0.1.0', '/NoRestart'], { timeout: 600 });
    if (result.exitCode === 3010) throw new Error('Windows 功能安装需要重启，请重启后重跑；文件回退不会卸载该功能。');
    requireSuccess(result, 'OpenSSH Server 安装');
  }

  async firewall(operation, name = '', ip = '', port = 0) {
    if (operation !== 'list' && !FIREWALL_PATTERN.test(name)) throw new Error('规则名不受本工具管理。');
    const result = await this.runner.run(path.join(system32(), 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShell(FIREWALL_SCRIPT)],
      { timeout: 45, env: { SSH_LINK_FIREWALL_INPUT: JSON.stringify({ Operation: operation, Name: name, Ip: ip, Port: port }) } });
    requireSuccess(result, '防火墙操作');
    return JSON.parse(result.stdout);
  }
  async ensureRule(name, ip, port) { return Boolean((await this.firewall('ensure', name, ip, port)).Created); }
  async removeRule(name) { await this.firewall('remove', name); }
  async firewallSummary() { return JSON.stringify(await this.firewall('list')); }

  sshAgentRegistered() { return native.registryKeyExists('SYSTEM\\CurrentControlSet\\Services\\ssh-agent'); }
  defaultShell() { return native.registryString('SOFTWARE\\OpenSSH', 'DefaultShell') ?? 'cmd.exe'; }
}
