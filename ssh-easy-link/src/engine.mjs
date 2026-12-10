// The engine both entry points share (CLI now, local web page from M2). Behaviour of the C# v2.1 actions is ported
// from windows-ssh-link/src/SshLink/Engine.cs; new management actions live in manage.mjs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Report, machineName, userName } from './report.mjs';
import { UsageError } from './errors.mjs';
import { ALL_NAMES } from './options.mjs';
import * as acl from './acl.mjs';
import { native } from './platform/index.mjs';
import { setTimeout as sleep } from 'node:timers/promises';
import { atomicWrite, createNew, hex32, isFile, noLinks, readText, readTextOr, samePath } from './fsutil.mjs';
import { findTool, isV4, localIps, tcp } from './network.mjs';
import { QUICK_CHECK_SECONDS, requireSuccess } from './runner.mjs';
import { PublicKey } from './publickey.mjs';
import { Target, clientConfig, loadTarget, matchEffective, sshMap, validateTarget } from './sshconfig.mjs';
import { hostLine, knownHostsWith } from './knownhosts.mjs';
import { Snapshot, readManifest, restoreFiles, validateManifest } from './backup.mjs';
import * as sshd from './sshdconfig.mjs';
import { encodedCommand, remoteResult, remoteScript, restoreScript } from './remote-scripts.mjs';
import * as manage from './manage.mjs';

const MUTATING = new Set(['serve', 'link', 'setup', 'trust', 'keygen', 'agent', 'restore', 'rename', 'edit', 'retrust', 'repair', 'remove', 'adopt']);
export const isMutating = action => MUTATING.has(action);
const CONNECT_ONLY = new Set(['link', 'trust', 'test', 'keygen', 'agent', 'list', 'rename', 'edit', 'retrust', 'repair', 'remove', 'adopt']);
const ALLOWED = {
  'accept serve': ['port', 'peer-ip'],
  'connect link': ['host', 'user', 'alias', 'port', 'key-path', 'fingerprint'],
  'accept check': ['peer-ip', 'user', 'port', 'public-key-file'],
  'accept setup': ['peer-ip', 'user', 'port', 'public-key-file'],
  'accept export': ['peer-ip', 'user', 'port', 'local-ip', 'alias', 'out-file'],
  'connect check': ['key-path'],
  'connect setup': ['target-file', 'key-path'],
  'connect test': ['target-file', 'alias', 'key-path', 'check-codex'],
  'connect trust': ['target-file', 'fingerprint'],
  'connect keygen': ['key-path', 'no-passphrase'],
  'connect agent': [],
  'connect list': ['check'],
  'connect rename': ['alias', 'new-alias'],
  'connect edit': ['alias', 'host', 'port', 'user', 'fingerprint'],
  'connect retrust': ['alias', 'fingerprint'],
  'connect repair': ['alias', 'key-path'],
  'connect remove': ['alias', 'revoke-remote'],
  'connect adopt': ['alias'],
  'connect restore': ['manifest'],
  'accept restore': ['manifest'],
  ' backups': [],
};
const STRICT_OPTIONS = ['BatchMode=yes', 'StrictHostKeyChecking=yes', 'ConnectTimeout=5', 'ConnectionAttempts=1', 'PreferredAuthentications=publickey',
  'PasswordAuthentication=no', 'KbdInteractiveAuthentication=no', 'IdentitiesOnly=yes', 'UpdateHostKeys=no', 'ForwardAgent=no', 'ClearAllForwardings=yes',
  'PermitLocalCommand=no', 'ControlMaster=no', 'ControlPath=none', 'ProxyCommand=none', 'ProxyJump=none'];
const quotePath = file => `"${file.replaceAll('\\', '/')}"`;

export class Engine {
  constructor(paths, runner, host) {
    this.paths = paths;
    this.runner = runner;
    this.host = host;
    this.report = new Report();
    this.snapshot = null;
    this.needsAdmin = false;
    // Data object printed instead of the report by `connect list` / `backups` (same shape as the web API).
    this.payload = null;
  }

  // ---------- shared helpers ----------
  key(o) { return path.resolve(o.get('key-path', this.paths.defaultKey)); }
  static port(o) {
    const text = o.get('port', '22'), port = Number(text);
    if (!/^\d+$/.test(text) || port < 1 || port > 65535) throw new UsageError('端口范围 1–65535。', { field: 'port' });
    return port;
  }
  static privatePath(file) {
    if (!isFile(file) || file.toLowerCase().endsWith('.pub')) throw new UsageError('需要现有私钥路径，不能是 .pub。', { field: 'keyPath' });
    noLinks(file);
  }
  begin(purpose, what = null) {
    this.snapshot = new Snapshot(this.paths, purpose, what);
    this.report.Backup = this.snapshot.directory;
  }
  configText() { return readTextOr(this.paths.config); }
  tool(name) { return findTool(name); }
  sshEnv() { return { SSH_ASKPASS_REQUIRE: 'never', DISPLAY: '' }; }
  ssh(args, timeout = 20) { return this.runner.run(this.tool('ssh'), args, { timeout, env: this.sshEnv() }); }
  quickCheckArgs(alias) { return [...this.strictArgs(alias, null, { connectTimeout: QUICK_CHECK_SECONDS }), 'exit']; }
  sshQuickCheck(alias, deadline) {
    return this.runner.runQuickCheck(alias, this.tool('ssh'), this.quickCheckArgs(alias), {
      deadline, env: { ...this.sshEnv(), SSH_EASY_LINK_HOME: this.paths.home, SSH_EASY_LINK_DATA: this.paths.data },
    });
  }
  /** Non-interactive, strict host key, public-key only, no proxy/forwarding — the only way tests and checks log in. */
  strictArgs(alias, key, { connectTimeout = 5 } = {}) {
    const args = ['-F', this.paths.config, '-o', `UserKnownHostsFile=${quotePath(this.paths.knownHosts)}`];
    for (const option of STRICT_OPTIONS) {
      if (option === 'IdentitiesOnly=yes' && !key) continue;
      args.push('-o', option.startsWith('ConnectTimeout=') ? `ConnectTimeout=${connectTimeout}` : option);
    }
    if (key) args.push('-i', key);
    args.push(alias);
    return args;
  }

  // ---------- entry ----------
  async execute(o) {
    const r = this.report;
    r.Role = o.role;
    r.Action = o.action;
    this.validateRole(o);
    const target = o.has('target-file') ? loadTarget(o.need('target-file')) : null;
    if (target && ['peer-ip', 'local-ip', 'user', 'alias', 'port'].some(k => o.has(k))) throw new UsageError('目标文件不能与手填地址/账号/端口混用。');
    // Validate every input before exposing an actionable plan.
    const steps = await this.plan(o, target);
    if (isMutating(o.action) && !o.has('apply')) {
      r.plan(steps);
      r.Meta.needsAdmin = this.needsAdmin;
      return;
    }
    const release = isMutating(o.action) ? native.tryAcquireMutex('Global\\WindowsSshWizardMutation') : null;
    if (release === null && isMutating(o.action)) throw new UsageError('其他实例正在修改 SSH，请等待它完成后再试。', { code: 'BUSY' });
    try {
      r.Executed = true;
      await this.dispatch(o, target);
    } finally { release?.(); }
  }

  async dispatch(o, target) {
    switch (o.action) {
      case 'serve': return this.serve(o);
      case 'link': return this.link(o);
      case 'check': return o.role === 'connect' ? this.clientCheck(o) : this.serverCheck(o);
      case 'keygen': return this.generate(o);
      case 'agent': return this.agent();
      case 'setup': return o.role === 'connect' ? this.clientSetup(o, target) : this.serverSetup(o);
      case 'trust': return this.trust(o, target);
      case 'export': return this.exportTarget(o);
      case 'test': return target ? this.test(o, target, this.key(o)) : manage.testAlias(this, o);
      case 'restore': return this.restore(o);
      default: return manage.apply(this, o);
    }
  }

  validateRole(o) {
    if (o.role === 'accept' && CONNECT_ONLY.has(o.action)) throw new UsageError('该操作仅用于 connect 发起端。');
    if (o.role === 'connect' && ['export', 'serve'].includes(o.action)) throw new UsageError(`${o.action} 仅在 accept 被连接端运行。`);
    if (o.role === 'accept' && o.has('target-file')) throw new UsageError('目标 JSON 仅供 connect 端使用。');
    const common = new Set(['json', 'report-file']);
    if (isMutating(o.action)) common.add('apply');
    const allowed = ALLOWED[`${o.role} ${o.action}`];
    if (!allowed) throw new UsageError('不支持的角色/操作。');
    for (const name of ALL_NAMES.filter(n => o.has(n)))
      if (!common.has(name) && !allowed.includes(name)) throw new UsageError(`${o.role} ${o.action} 不接受 --${name}。`.trim());
  }

  async plan(o, t) {
    if (o.role === 'accept') {
      Engine.port(o);
      if (o.has('peer-ip') && !isV4(o.get('peer-ip'))) throw new UsageError('--peer-ip 必须为单一有效 IPv4。', { field: 'peerIp' });
    }
    switch (o.action) {
      case 'serve': {
        this.needsAdmin = true;
        const port = Engine.port(o), peer = o.has('peer-ip') ? o.get('peer-ip') : null;
        return [
          `安装（未装时）并启用系统 OpenSSH Server：端口 ${port}，开机自动启动`,
          '注释掉不属于本机网卡的 ListenAddress（克隆镜像或换 IP 后常见，否则 sshd 起不来）',
          `防火墙允许 ${peer ?? '任意来源'} 连入端口 ${port}（规则 ${sshd.ruleName(peer, port)}）`,
          '保留密码登录，供发起端用账号密码首次连接；原本禁用时临时开启，connect link 成功后自动关回',
          '改 sshd_config 前先备份并做语法校验，失败自动回退',
        ];
      }
      case 'link': {
        const lt = this.linkTarget(o), lk = this.key(o);
        if (isFile(lk)) { Engine.privatePath(lk); if (!isFile(lk + '.pub')) throw new Error('私钥旁缺少 .pub 公钥。'); }
        else if (isFile(lk + '.pub')) throw new Error('发现同名公钥但没有私钥，请先找回密钥或换 --key-path。');
        clientConfig(this.configText(), lt, lk);
        return [
          isFile(lk) ? `使用密钥 ${lk}` : `创建无口令专用密钥 ${lk}`,
          `读取 ${lt.HostId} 主机指纹（${o.has('fingerprint') ? '须匹配 ' + o.get('fingerprint') : '首次信任并显示指纹'}）`,
          `用 ${lt.User} 的密码登录一次（只在 OpenSSH 自己的提示里输入），写入远端授权公钥与 ACL`,
          `本机写 known_hosts 与别名 ${lt.Alias}（改之前备份）`,
          '用公钥免密复测；对方临时开启的密码登录自动关回',
        ];
      }
      case 'setup':
        if (o.role === 'connect') {
          if (!t) throw new UsageError('需要 --target-file。');
          Engine.privatePath(this.key(o));
          clientConfig(this.configText(), t, this.key(o));
          return [`本机 ~/.ssh/config 更新单个别名 ${t.Alias} → ${t.User}@${t.Ip}:${t.Port}，其他连接保留`, '改之前备份 ~/.ssh/config 与它的 ACL', '用 ssh -G 复核生效配置'];
        } else {
          this.needsAdmin = true;
          o.need('peer-ip'); o.need('user');
          const pub = PublicKey.parse(readText(o.need('public-key-file')));
          await pub.validate(this.runner);
          return [
            `为本地账号 ${o.get('user')} 配置 sshd：端口 ${Engine.port(o)}，启用公钥认证`,
            `部署公钥 ${pub.fingerprint} 并收紧授权文件 ACL`,
            `防火墙规则只允许 ${o.get('peer-ip')}`,
            '校验配置后重启 sshd，并复核真正的 sshd 进程在监听',
            '改之前备份 sshd_config 与授权文件',
          ];
        }
      case 'trust':
        if (!t) throw new UsageError('需要 --target-file。');
        Engine.confirmed(o, t);
        return [`信任目标 ${t.Computer} / ${t.HostId}，只写入已核对的指纹 ${o.get('fingerprint')}；已有不同指纹时停止`, '改之前备份 ~/.ssh/known_hosts'];
      case 'test':
        if (t) Engine.privatePath(this.key(o));
        else if (!o.has('alias')) throw new UsageError('需要 --target-file 或 --alias。');
        else manage.resolveHost(this, o.need('alias'));
        return [];
      case 'keygen':
        if (!o.has('no-passphrase')) throw new UsageError('推荐用户交互 ssh-keygen 创建带口令密钥。无人值守无口令方案需明确 --no-passphrase。');
        if (isFile(this.key(o)) || isFile(this.key(o) + '.pub')) throw new Error('密钥已存在，不覆盖。');
        return [`创建无口令 Ed25519 专用密钥 ${this.key(o)}`, '私钥留在本机，只允许你自己、管理员组和 SYSTEM 访问'];
      case 'agent':
        this.needsAdmin = true;
        return ['把 ssh-agent 服务设为自动启动并启动它', '之后由你在同一个 Windows 账号的终端里运行 ssh-add 加载私钥；口令不交给本工具'];
      case 'export': {
        o.need('out-file'); o.need('peer-ip');
        const endpoint = new Target({ Ip: o.need('local-ip'), User: o.need('user'), Alias: o.need('alias'), Port: Engine.port(o) });
        validateTarget(endpoint);
        if (!localIps().includes(endpoint.Ip)) throw new UsageError('--local-ip 不是本机网卡地址，请核对方向。', { field: 'localIp' });
        if (fs.existsSync(o.get('out-file'))) throw new Error('导出文件已存在，不覆盖。');
        return [];
      }
      case 'restore': {
        const { m } = this.loadRestore(o.need('manifest'));
        return [
          `恢复备份 ${o.get('manifest')} 里记录的 ${m.Files.length} 个文件（原始字节与权限）`,
          ...m.CreatedRules.map(rule => `删除该次新建的防火墙规则 ${rule}`),
          '恢复前先把当前文件另存一份备份',
          '只恢复文件，不卸载系统组件、不回退服务启动类型，不等于系统完整回滚',
        ];
      }
      case 'check':
        return [];
      default:
        return manage.plan(this, o);
    }
  }

  // ---------- connect: local client ----------
  async clientCheck(o) {
    const r = this.report;
    r.add('本机身份', 'INFO', `${r.Machine} / ${r.User}`);
    r.add('SSH 客户端', 'PASS', this.tool('ssh'));
    const key = this.key(o);
    if (!isFile(key)) r.add('私钥', 'WARN', '尚无专用私钥。', '选择已有 --key-path 或用户交互运行 ssh-keygen。');
    else {
      const problems = acl.issues(key, [acl.me(), acl.ADMIN, acl.SYSTEM], []);
      r.add('私钥 ACL', problems.length ? 'FAIL' : 'PASS', problems.length ? problems.join('；') : key, problems.length ? '先备份，再修复私钥所有者和 ACL，不要传出私钥。' : null);
    }
    if (isFile(key + '.pub')) {
      const pub = PublicKey.parse(readText(key + '.pub'));
      await pub.validate(this.runner);
      r.Meta.PublicKey = pub.line;
      r.add('用户公钥', 'INFO', pub.fingerprint);
    }
    r.add('ssh-agent', 'INFO', this.host.sshAgentRegistered() ? '服务已注册；使用 ssh-add -l 检查实际加载身份。服务存在不证明已加载密钥。' : '服务未安装；直接无口令密钥不依赖 agent。');
  }
  async generate(o) {
    const key = this.key(o);
    noLinks(key);
    if (isFile(key) || isFile(key + '.pub')) throw new Error('密钥已存在，不覆盖。');
    await this.createKey(key);
    this.report.add('专用密钥', 'PASS', '已生成无口令 Ed25519 密钥并复核私钥 ACL；私钥不导出。');
    await this.clientCheck(o);
  }
  async createKey(key) {
    noLinks(key);
    fs.mkdirSync(path.dirname(key), { recursive: true });
    if (isFile(key) || isFile(key + '.pub')) throw new Error('密钥已存在，不覆盖。');
    requireSuccess(await this.runner.run(this.tool('ssh-keygen'), ['-q', '-t', 'ed25519', '-f', key, '-N', '', '-C', 'ssh-link-' + machineName()]), '生成密钥');
    acl.ownerOnly(key);
  }
  async agent() {
    this.host.requireAdmin();
    const sc = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'sc.exe');
    requireSuccess(await this.runner.run(sc, ['config', 'ssh-agent', 'start=', 'auto']), 'agent 启动类型');
    const start = await this.runner.run(sc, ['start', 'ssh-agent']);
    if (start.exitCode !== 0 && start.exitCode !== 1056) requireSuccess(start, '启动 agent');
    this.report.add('ssh-agent', 'PASS', '自动启动已配置；请回到实际发起用户的交互终端运行 ssh-add，工具不接受口令。');
  }
  async verifyAlias(t) {
    const g = requireSuccess(await this.ssh(['-G', '-F', this.paths.config, t.Alias]), 'ssh -G');
    matchEffective(sshMap(g.stdout), t);
  }
  async clientSetup(o, t) {
    const key = this.key(o), updated = clientConfig(this.configText(), t, key);
    this.begin('单目标客户端配置', `写入连接「${t.Alias}」`);
    this.snapshot.track(this.paths.config);
    try {
      atomicWrite(this.paths.config, updated);
      await this.verifyAlias(t);
      acl.ownerOnly(this.paths.config);
      this.report.add('标准 config', 'PASS', `${this.paths.config}；已保存单个目标 ${t.Alias}，其他连接保留。`);
    } catch (error) { await this.rollback(false); throw error; }
  }
  static confirmed(o, t) {
    const fp = o.need('fingerprint'), selected = t.HostKeys.filter(k => k.Fingerprint === fp);
    if (selected.length !== 1) throw new UsageError('指纹必须唯一匹配目标文件中的一把主机公钥；请在目标本机核对完整 SHA256 指纹。', { field: 'fingerprint' });
    return selected;
  }
  async writeKnownHosts(text) {
    atomicWrite(this.paths.knownHosts, text);
    acl.ownerOnly(this.paths.knownHosts);
  }
  async trust(o, t) {
    const keys = Engine.confirmed(o, t);
    for (const k of keys) await PublicKey.parse(k.Line).validate(this.runner);
    const text = await knownHostsWith(this.runner, this.paths.knownHosts, t.HostId, t.HostKeys, keys);
    this.begin('核对单台主机信任', `信任 ${t.HostId} 的指纹`);
    this.snapshot.track(this.paths.knownHosts);
    try { await this.writeKnownHosts(text); } catch (error) { await this.rollback(false); throw error; }
    this.report.add('主机信任', 'PASS', `${t.HostId} / ${o.get('fingerprint')}；只写入已核对密钥。`);
  }

  /** C# Engine.Test: effective config, TCP, strict key login, whoami, hostname (+ optional codex). */
  async test(o, t, key) {
    const r = this.report;
    await this.verifyAlias(t);
    r.add('有效配置', 'PASS', `${t.User}@${t.Ip}:${t.Port}`);
    const reach = await tcp(t.Ip, t.Port);
    r.add('TCP', reach.ok ? 'PASS' : 'FAIL', reach.detail, reach.ok ? null : '先查目标网卡地址、实际服务监听、睡眠/VPN/防火墙/网络隔离。');
    if (!reach.ok) { r.add('SSH 认证', 'SKIP', 'TCP 未通过，不尝试认证。'); return; }
    const args = this.strictArgs(t.Alias, key);
    const identity = await this.ssh([...args, 'whoami'], 25);
    r.add('严格主机校验与公钥登录', identity.exitCode === 0 ? 'PASS' : 'FAIL', identity.exitCode === 0 ? '已通过严格主机校验，并使用公钥完成非交互登录。' : identity.stderr,
      identity.exitCode === 0 ? null : '先查主机指纹，再查账号、公钥路径/ACL、密钥助手与服务日志。');
    if (identity.exitCode !== 0) return;
    await this.identityRows(o, t, args, identity);
  }
  async identityRows(o, t, args, identity) {
    const r = this.report;
    const remoteUser = identity.stdout.split('\\').pop(), expectedUser = t.User.split('\\').pop();
    const userMatches = remoteUser.toLowerCase() === expectedUser.toLowerCase();
    r.add('whoami', userMatches ? 'PASS' : 'FAIL', identity.stdout, userMatches ? null : `登录账号与预期的 ${t.User} 不一致。`);
    const machine = await this.ssh([...args, 'hostname'], 25);
    const machineMatches = machine.exitCode === 0 && (!t.Computer || machine.stdout.toLowerCase() === t.Computer.toLowerCase());
    r.add('hostname', machineMatches ? 'PASS' : 'FAIL', machine.exitCode === 0 ? machine.stdout : machine.stderr, machineMatches ? null : '确认目标电脑名与导出连接文件一致。');
    if (o.has('check-codex') && userMatches && machineMatches) {
      const result = await this.ssh([...args, 'codex --version'], 25);
      r.add('codex --version', result.exitCode === 0 ? 'PASS' : 'FAIL', result.exitCode === 0 ? result.stdout : result.stderr,
        result.exitCode === 0 ? null : 'SSH 已通过，检查远端登录用户安装和非交互 PATH。');
    }
  }

  // ---------- accept: local server ----------
  async effective(s, account = null, peer = null) {
    const result = requireSuccess(await this.runner.run(s.exe, ['-T', '-f', s.config, '-C', `user=${account?.name ?? userName()},host=${machineName()},addr=${peer ?? '127.0.0.1'}`]), 'sshd 有效配置');
    return sshMap(result.stdout);
  }
  keyFile(map, account) {
    const programData = process.env.ProgramData || 'C:\\ProgramData';
    const raw = (map.get('authorizedkeysfile') ?? '').replace(/^"|"$/g, '').replace(/__PROGRAMDATA__/gi, programData).replaceAll('/', '\\');
    if (samePath(raw, this.host.adminKeysFile)) return this.host.adminKeysFile;
    if (['.ssh\\authorized_keys', '%h\\.ssh\\authorized_keys', '.ssh\\authorized_keys .ssh\\authorized_keys2', '%h\\.ssh\\authorized_keys %h\\.ssh\\authorized_keys2'].includes(raw) && account.profile)
      return path.join(account.profile, '.ssh', 'authorized_keys');
    throw new Error(`非标准/多路径 AuthorizedKeysFile，停止自动写入：${raw}`);
  }
  static keyAllowed(file, account) {
    return path.basename(file).toLowerCase() === 'administrators_authorized_keys' ? [acl.ADMIN, acl.SYSTEM] : [account.sid, acl.ADMIN, acl.SYSTEM];
  }
  async deploy(service, account, peer, key) {
    const map = await this.effective(service, account, peer), file = this.keyFile(map, account), allowed = Engine.keyAllowed(file, account);
    this.snapshot.track(file);
    atomicWrite(file, PublicKey.merge(readTextOr(file), key));
    acl.set(file, allowed[0], allowed);
    this.report.add('授权公钥与 ACL', 'PASS', `${file} / ${key.fingerprint}`);
  }
  async serverCheck(o) {
    const r = this.report;
    r.add('本机身份', 'INFO', `${r.Machine} / ${r.User}`);
    r.Meta.LocalIps = localIps();
    const elevated = acl.elevated();
    r.add('管理员权限', elevated ? 'PASS' : 'WARN', elevated ? '可读取受保护配置。' : '只读检查；受保护信息 UNKNOWN，配置需管理员。');
    const s = this.host.service();
    if (!s) { r.add('sshd', 'FAIL', '未安装服务。', '目标端管理员运行 accept setup 的计划与配置。'); return; }
    const port = Engine.port(o);
    r.add('sshd', s.state === 4 ? 'PASS' : 'FAIL', `State=${s.state} PID=${s.pid} StartType=${s.startType} / ${s.exe}`);
    r.add('IPv4 监听', this.host.listens(s, port) ? 'PASS' : 'FAIL', `需由当前 sshd 服务 PID 对外监听 IPv4:${port}。`);
    if (elevated) {
      const syntax = await this.runner.run(s.exe, ['-t', '-f', s.config]);
      r.add('sshd 配置语法', syntax.exitCode === 0 ? 'PASS' : 'FAIL', syntax.exitCode === 0 ? s.config : syntax.stderr);
      if (syntax.exitCode === 0 && o.has('user') && o.has('peer-ip')) {
        const account = this.host.account(o.get('user')), map = await this.effective(s, account, o.get('peer-ip'));
        const file = this.keyFile(map, account);
        r.add('目标账号', 'PASS', `${account.name} / 管理员=${account.admin} / ${file}`);
        if (isFile(file)) {
          const allowed = Engine.keyAllowed(file, account), problems = acl.issues(file, allowed, allowed);
          r.add('授权文件 ACL', problems.length ? 'FAIL' : 'PASS', problems.length ? problems.join('；') : '复核通过。');
          if (o.has('public-key-file')) {
            const key = PublicKey.parse(readText(o.get('public-key-file')));
            r.add('控制端公钥', key.presentIn(readText(file)) ? 'PASS' : 'FAIL', key.fingerprint);
          }
        } else r.add('授权文件', 'FAIL', '尚不存在。');
        if (map.get('pubkeyauthentication') !== 'yes') r.add('公钥认证策略', 'FAIL', '有效配置没有启用公钥认证。');
        if (map.get('forcecommand') !== 'none') r.add('ForceCommand', 'WARN', '检测到强制命令策略，可能无法运行通用命令。');
      }
    } else r.add('服务配置/公钥 ACL', 'UNKNOWN', '需要管理员读取受保护配置，不能据此判断密钥缺失。');
    try { r.add('防火墙规则', 'INFO', await this.host.firewallSummary()); } catch (error) { r.add('防火墙', 'UNKNOWN', error.message); }
    r.add('端到端可达性', 'UNKNOWN', '本机监听/规则不是 A→B 的连通证据，需在发起端 test。');
    r.Meta.DefaultShell = this.host.defaultShell();
  }
  async validateAndWrite(s, text) {
    const candidate = `${s.config}.ssh-link-check-${hex32()}`;
    try {
      createNew(candidate, text);
      requireSuccess(await this.runner.run(s.exe, ['-t', '-f', candidate]), '候选 sshd 配置校验');
    } finally { fs.rmSync(candidate, { force: true }); }
    atomicWrite(s.config, text);
  }
  async ensureService() {
    let s = this.host.service();
    if (!s) {
      this.snapshot.manifest.Notes.push('可能安装系统 OpenSSH 功能；恢复不会卸载。');
      this.snapshot.save();
      await this.host.install();
      s = this.host.service();
      if (!s) throw new Error('安装后未发现 sshd。');
    }
    if (!isFile(s.config)) { await this.host.start(false, false); s = this.host.service(); }
    return s;
  }
  async serverSetup(o) {
    this.host.requireAdmin();
    const peer = o.need('peer-ip'), port = Engine.port(o), account = this.host.account(o.need('user'));
    const key = PublicKey.parse(readText(o.need('public-key-file')));
    await key.validate(this.runner);
    this.begin('本机 SSH 服务与单个控制端公钥', `允许 ${peer} 用公钥登录本机账号 ${account.name}`);
    let s = this.host.service();
    const wasRunning = s?.state === 4;
    this.snapshot.manifest.Notes.push(`原服务状态=${s?.state ?? ''}，启动类型=${s?.startType ?? ''}；文件恢复不卸载组件或恢复启动类型。`);
    this.snapshot.save();
    try {
      s = await this.ensureService();
      this.snapshot.track(s.config);
      const updated = sshd.serverConfig(sshd.dropStaleListen(readText(s.config), localIps()), port);
      await this.validateAndWrite(s, updated);
      const effective = await this.effective(s, account, peer);
      if (effective.get('pubkeyauthentication') !== 'yes' || effective.get('forcecommand') !== 'none') throw new Error('Match/Include 公钥认证或 ForceCommand 策略阻止自动配置；保留策略并停止。');
      await this.deploy(s, account, peer, key);
      const rule = sshd.ruleName(peer, port);
      if (await this.host.ensureRule(rule, peer, port)) { this.snapshot.manifest.CreatedRules.push(rule); this.snapshot.save(); }
      await this.host.start(true, true);
      s = this.host.service();
      if (s.state !== 4 || !this.host.listens(s, port)) throw new Error('重启后未发现实际 sshd PID 对外监听预期 IPv4 端口。');
      this.report.add('本机配置', 'PASS', `sshd 自动启动，IPv4:${port} 正在监听；仅部署当前公钥。`);
      this.report.add('防火墙与账号策略', 'WARN', '新增专用规则仅允许指定 PeerIp；旧宽泛规则/组织策略保持原样，不代表已限制全部来源。最终需发起端认证验证。');
    } catch (error) { await this.rollback(wasRunning); throw error; }
  }
  async serviceHostKeys(s) {
    // Keep every hostkey line; always pass -C for OpenSSH 7.7/8.1 Match Group compatibility.
    const raw = requireSuccess(await this.runner.run(s.exe, ['-T', '-f', s.config, '-C', `user=${userName()},host=${machineName()},addr=127.0.0.1`]), '读取有效主机密钥路径');
    const keys = [];
    for (const line of raw.stdout.split('\n').filter(l => l.startsWith('hostkey '))) {
      const file = line.slice(8).trim().replace(/^"|"$/g, '').replace(/__PROGRAMDATA__/gi, process.env.ProgramData || 'C:\\ProgramData') + '.pub';
      if (!isFile(file)) continue;
      const text = readText(file).trimStart();
      if (text.startsWith('ssh-dss ')) continue;
      const pub = PublicKey.parse(text);
      await pub.validate(this.runner);
      keys.push({ Line: pub.line, Fingerprint: pub.fingerprint });
    }
    if (!keys.length) throw new Error('未读取到有效主机公钥。');
    return keys;
  }
  /** Which auth methods does the server offer before any credential is sent? (`-v` + PreferredAuthentications=none) */
  async probeAuthMethods(ip, port, user, knownHosts = null) {
    let ssh;
    try { ssh = this.tool('ssh'); } catch { return null; }
    const args = ['-v', '-F', 'none', '-o', 'BatchMode=yes', '-o', 'PreferredAuthentications=none', '-o', 'ConnectTimeout=5', '-o', 'UpdateHostKeys=no'];
    if (knownHosts) args.push('-o', 'StrictHostKeyChecking=yes', '-o', 'UserKnownHostsFile=' + knownHosts, '-o', 'GlobalKnownHostsFile=' + knownHosts);
    else args.push('-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=NUL', '-o', 'GlobalKnownHostsFile=NUL');
    args.push('-p', String(port), '-l', user, ip, 'exit');
    const probe = await this.runner.run(ssh, args, { timeout: 15, env: this.sshEnv() });
    return sshd.authMethodsFrom(probe.stderr);
  }
  async serve(o) {
    this.host.requireAdmin();
    const r = this.report, port = Engine.port(o), peer = o.has('peer-ip') ? o.get('peer-ip') : null;
    this.begin('启动本机 SSH 服务', `开启本机 SSH 服务（端口 ${port}）`);
    let s = this.host.service();
    const wasRunning = s?.state === 4;
    this.snapshot.manifest.Notes.push(`原服务状态=${s?.state ?? ''}，启动类型=${s?.startType ?? ''}；文件恢复不卸载组件或恢复启动类型。`);
    this.snapshot.save();
    try {
      s = await this.ensureService();
      this.snapshot.track(s.config);
      const original = readText(s.config), listen = sshd.dropStaleListen(original, localIps());
      if (listen !== original) r.add('ListenAddress', 'WARN', '已注释不属于本机网卡的监听地址（常见于克隆镜像或换 IP），否则 sshd 无法启动。');
      const hadTemp = sshd.hasTempPassword(listen);
      const updated = sshd.serverConfig(sshd.dropTempPassword(listen), port);
      await this.validateAndWrite(s, updated);
      let effective = await this.effective(s);
      if (effective.get('pubkeyauthentication') !== 'yes') throw new Error('Match/Include 策略关闭了公钥认证；保留策略并停止。');
      let password = 'on';
      if (hadTemp || !sshd.effectiveAllowsPassword(effective) || sshd.hasPasswordRestriction(updated)) {
        await this.validateAndWrite(s, sshd.enableTempPassword(updated));
        effective = await this.effective(s);
        if (sshd.effectiveAllowsPassword(effective)) password = 'temp';
        else { await this.validateAndWrite(s, updated); password = 'off'; }
      }
      const rule = sshd.ruleName(peer, port);
      if (await this.host.ensureRule(rule, peer ?? 'Any', port)) { this.snapshot.manifest.CreatedRules.push(rule); this.snapshot.save(); }
      await this.host.start(true, true);
      s = this.host.service();
      if (s.state !== 4 || !this.host.listens(s, port)) throw new Error('重启后未发现实际 sshd PID 对外监听预期 IPv4 端口。');
      let liveMethods = null;
      if (s.exe !== 'fixture-sshd') {
        const probeIp = (await tcp('127.0.0.1', port)).ok ? '127.0.0.1' : (localIps()[0] ?? '127.0.0.1');
        liveMethods = await this.probeAuthMethods(probeIp, port, userName());
        if (liveMethods != null && !sshd.supportsPassword(liveMethods) && password === 'on') {
          await this.validateAndWrite(s, sshd.enableTempPassword(updated));
          await this.host.start(true, true);
          s = this.host.service();
          liveMethods = await this.probeAuthMethods(probeIp, port, userName());
          password = liveMethods != null && sshd.supportsPassword(liveMethods) ? 'temp' : 'off';
        } else if (liveMethods != null && !sshd.supportsPassword(liveMethods)) password = 'off';
      }
      r.add('SSH 服务', 'PASS', `sshd 自动启动，IPv4:${port} 正在监听；防火墙允许 ${peer ?? '任意来源'}。`);
      const suffix = liveMethods == null ? '' : `（本机握手实测开放认证：${liveMethods}）`;
      if (password === 'temp') r.add('密码登录', 'WARN', '本机 sshd 原本限制了密码登录（含顶层、Match 段或 AuthenticationMethods），已临时开启，供发起端输入一次密码；connect link 装好公钥后会自动关回。' + suffix);
      else if (password === 'on') r.add('密码登录', 'PASS', '服务端允许密码与公钥认证。' + suffix);
      else r.add('密码登录', 'FAIL', `sshd 启动后仍拒绝密码登录${liveMethods == null ? '' : `（实测仅允许：${liveMethods}）`}，发起端无法用密码首次连接。`,
        `检查 ${s.config} 及其 Include 子配置文件中的 Match / AuthenticationMethods 策略，或改用 accept setup/export 公钥交接流程。`);
      const filters = ['allowusers', 'denyusers', 'allowgroups', 'denygroups'].filter(k => effective.get(k) && effective.get(k).trim() && effective.get(k) !== 'none').map(k => `${k}=${effective.get(k)}`);
      if (filters.length) r.add('账号访问限制', 'WARN', '当前 sshd 配置了账号白名单/黑名单：' + filters.join('；'), '确认待登录的 Windows 账号在允许范围内。');
      for (const k of await this.serviceHostKeys(s)) r.add('主机指纹', 'INFO', `${PublicKey.parse(k.Line).type} ${k.Fingerprint}`);
      const next = `ssh-easy-link connect link --host <${localIps().join(' / ')}> --user ${userName()} --apply`;
      r.Meta.NextCommand = next;
      r.add('下一步', 'INFO', `在发起端运行 ${next}，输入一次密码。`);
    } catch (error) { await this.rollback(wasRunning); throw error; }
  }
  async exportTarget(o) {
    this.host.requireAdmin();
    const s = this.host.service();
    if (!s) throw new Error('未发现 sshd。');
    const account = this.host.account(o.need('user'));
    const map = await this.effective(s, account, o.need('peer-ip'));
    const t = new Target({ Computer: machineName(), Alias: o.get('alias'), User: account.name, Ip: o.get('local-ip'), Port: Engine.port(o), Created: new Date().toISOString() });
    for (const k of await this.serviceHostKeys(s)) { t.HostKeys.push(k); this.report.add('主机指纹', 'INFO', `${PublicKey.parse(k.Line).type} ${k.Fingerprint}`); }
    if (s.state !== 4 || !this.host.listens(s, t.Port) || map.get('pubkeyauthentication') !== 'yes') throw new Error('服务、监听或公钥策略不满足导出条件；先完成本机配置。');
    createNew(o.need('out-file'), JSON.stringify(t, null, 2));
    this.report.Meta.ExportFile = path.resolve(o.get('out-file'));
    this.report.add('目标导出', 'PASS', '已导出主机公钥与单个目标参数；在发起端从可信渠道核对指纹。');
  }

  // ---------- connect link (password once, then key only) ----------
  linkTarget(o) {
    const ip = o.need('host');
    const t = new Target({ Ip: ip, User: o.need('user'), Port: Engine.port(o), Alias: o.get('alias', 'win-' + ip.replaceAll('.', '-')) });
    validateTarget(t);
    return t;
  }
  async scanHostKeys(t) {
    const scan = await this.runner.run(this.tool('ssh-keyscan'), ['-p', String(t.Port), '-T', '5', t.Ip], { timeout: 30 });
    const keys = [];
    for (const line of scan.stdout.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'))) {
      const cols = line.split(/\s+/);
      if (cols.length < 3 || cols[1] === 'ssh-dss') continue;
      const hk = PublicKey.parse(`${cols[1]} ${cols[2]}`);
      if (!keys.some(k => k.Fingerprint === hk.fingerprint)) keys.push({ Line: hk.line, Fingerprint: hk.fingerprint });
    }
    if (!keys.length) throw new Error('未读取到目标主机公钥：' + scan.stderr);
    return keys;
  }
  /** Ensures the key pair exists (creating a passphrase-less one if missing) and returns the public key. */
  async ensureKey(key) {
    if (!isFile(key)) { await this.createKey(key); this.report.add('专用密钥', 'PASS', '已生成无口令 Ed25519 密钥并限制私钥 ACL；私钥不导出。'); }
    const pub = PublicKey.parse(readText(key + '.pub'));
    await pub.validate(this.runner);
    return pub;
  }
  /**
   * The single password login: OpenSSH prompts on its own console (AC-7), the remote script installs our key and
   * tightens the ACL. Returns the parsed remote result, or null after adding the FAIL row.
   */
  async passwordInstall(t, key, pub, { stage = '密码登录并写入公钥' } = {}) {
    const r = this.report, temp = path.join(os.tmpdir(), 'ssh-link-known-' + hex32());
    let login;
    try {
      createNew(temp, t.HostKeys.map(k => hostLine(t.HostId, k.Line) + '\n').join(''));
      const known = quotePath(temp);
      const offered = await this.probeAuthMethods(t.Ip, t.Port, t.User, known);
      if (offered != null && !sshd.supportsPassword(offered)) {
        r.add('远端密码登录检查', 'FAIL', `目标电脑 ${t.HostId} 当前拒绝密码登录（服务端仅允许：${offered}），无法通过输入密码打通。`,
          '请先在目标电脑管理员终端运行 ssh-easy-link accept serve --apply 临时开启密码登录；若组织严禁密码登录，请改用公钥交接流程。');
        return null;
      }
      if (offered != null) r.add('远端密码登录检查', 'PASS', `服务端已开放密码登录（${offered}）。`);
      process.stderr.write(`\n>>> 请输入 ${t.User}@${t.Ip} 的 Windows 登录密码（输入时不显示字符，输完按回车，全程只需这一次）：\n`);
      login = await this.runner.runInteractive(this.tool('ssh'), ['-F', 'none', '-o', 'UserKnownHostsFile=' + known, '-o', 'GlobalKnownHostsFile=' + known,
        '-o', 'StrictHostKeyChecking=yes', '-o', 'UpdateHostKeys=no', '-o', 'ConnectTimeout=10', '-o', 'NumberOfPasswordPrompts=3',
        '-o', 'IdentitiesOnly=yes', '-o', 'PreferredAuthentications=publickey,keyboard-interactive,password', '-i', key, '-p', String(t.Port), '-l', t.User, t.Ip,
        encodedCommand(remoteScript(pub))], { timeout: 300 });
    } finally { fs.rmSync(temp, { force: true }); }
    const { result: remote, error: remoteError } = remoteResult(login.stdout);
    if (login.exitCode !== 0 || !remote) {
      const stderr = login.stderr ?? '';
      if (remoteError) r.add(stage, 'FAIL', `密码验证已通过，但远端写入公钥或权限失败：${remoteError}`,
        '确认目标账号具有修改其授权公钥文件的权限，并查看目标机 C:\\ProgramData\\ssh\\sshd_config 的 AuthorizedKeysFile 配置。');
      else if (!/Permission denied/i.test(stderr) && /Connection closed|timed out|Connection reset/i.test(stderr))
        r.add(stage, 'FAIL', `等待输入密码超时，远端已断开本次连接（尚未验证密码，ssh 退出码 ${login.exitCode}）。`, '重新运行同一条命令，再输入一次目标电脑的 Windows 登录密码即可。');
      else r.add(stage, 'FAIL', `密码验证未通过（ssh 退出码 ${login.exitCode}）：目标电脑 ${t.Ip} 拒绝了账号 ${t.User} 的登录密码。`,
        `1) 核对 ${t.User} 在目标电脑 ${t.Ip} 上的 Windows 登录密码；2) 确认 ${t.User} 是该机有效登录账号（域账号请写 域名\\账号 或 账号@域名）。`);
      return null;
    }
    r.add(stage, 'PASS', `${remote.User} / 管理员=${remote.Admin} / ${remote.File} / ${remote.Added ? '已追加公钥' : '公钥已存在'}；ACL 已收紧。`);
    return remote;
  }
  async link(o) {
    const r = this.report, t = this.linkTarget(o), key = this.key(o);
    const pub = await this.ensureKey(key);
    const reach = await tcp(t.Ip, t.Port);
    r.add('TCP', reach.ok ? 'PASS' : 'FAIL', reach.detail, reach.ok ? null : '先在目标电脑用管理员运行 ssh-easy-link accept serve --apply 启动 SSH 服务，再核对 IP 与网络。');
    if (!reach.ok) return;
    t.HostKeys = await this.scanHostKeys(t);
    const shown = t.HostKeys.map(k => `${PublicKey.parse(k.Line).type} ${k.Fingerprint}`).join(' / ');
    if (o.has('fingerprint')) { t.HostKeys = Engine.confirmed(o, t); r.add('主机指纹', 'PASS', `与指定指纹一致：${o.get('fingerprint')}`); }
    else r.add('主机指纹', 'WARN', '首次信任：' + shown, '要防中间人，在目标电脑核对该指纹，或下次带 --fingerprint。');
    await knownHostsWith(this.runner, this.paths.knownHosts, t.HostId, t.HostKeys, t.HostKeys);
    const remote = await this.passwordInstall(t, key, pub);
    if (!remote) return;
    t.Computer = remote.Computer ?? '';
    const knownText = await knownHostsWith(this.runner, this.paths.knownHosts, t.HostId, t.HostKeys, t.HostKeys);
    const config = clientConfig(this.configText(), t, key);
    this.begin('账号密码一键打通', `配对「${t.Alias}」`);
    this.snapshot.track(this.paths.knownHosts);
    this.snapshot.track(this.paths.config);
    try {
      await this.writeKnownHosts(knownText);
      atomicWrite(this.paths.config, config);
      await this.verifyAlias(t);
      acl.ownerOnly(this.paths.config);
    } catch (error) { await this.rollback(false); throw error; }
    r.add('本机信任与别名', 'PASS', `已写入 known_hosts 与 config；之后直接 ssh ${t.Alias}。`);
    r.Meta.Alias = t.Alias;
    r.Meta.TargetEndpoint = `${t.Computer} (${t.Ip}:${t.Port})`;
    await this.test(o, t, key);
    await this.closeTempPassword(t, key, remote);
  }
  async closeTempPassword(t, key, remote) {
    const r = this.report, stage = '关闭临时密码登录';
    if (!remote.Admin) {
      r.add(stage, 'WARN', '目标账号不是管理员，无法检查或关闭 accept serve 临时开启的密码登录。', '在目标电脑管理员终端删除 sshd_config 顶部 ssh-link temp-password 两行并重启 sshd。');
      return;
    }
    if (!remote.TempPassword) return;
    if (r.Rows.some(row => row.State === 'FAIL')) { r.add(stage, 'WARN', '公钥登录未通过，暂时保留密码登录以便排查。', '修复后重跑 connect link。'); return; }
    const restore = await this.ssh([...this.strictArgs(t.Alias, key), encodedCommand(restoreScript())], 60);
    if (restore.exitCode !== 0 || !remoteResult(restore.stdout).result) {
      r.add(stage, 'WARN', `恢复脚本失败（退出码 ${restore.exitCode}）：${restore.stderr}`.trim(), '在目标电脑管理员终端删除 sshd_config 顶部 ssh-link temp-password 两行并重启 sshd。');
      return;
    }
    // sshd restarts asynchronously; wait until it advertises key-only auth, then prove the key still works.
    for (let i = 0; i < 10; i++) {
      await sleep(3000);
      const probe = await this.ssh(['-F', this.paths.config, '-o', `UserKnownHostsFile=${quotePath(this.paths.knownHosts)}`, '-v', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
        '-o', 'PreferredAuthentications=none', '-o', 'ConnectTimeout=5', t.Alias, 'exit']);
      // keyboard-interactive is the password prompt on Windows, so it counts as "still open" too.
      const methods = sshd.authMethodsFrom(probe.stderr);
      if (methods == null || sshd.supportsPassword(methods)) continue;
      const who = await this.ssh([...this.strictArgs(t.Alias, key), 'whoami'], 25);
      r.add(stage, who.exitCode === 0 ? 'PASS' : 'FAIL', who.exitCode === 0 ? 'sshd 已重启，只接受公钥，公钥登录复测通过。' : 'sshd 重启后公钥登录失败：' + who.stderr,
        who.exitCode === 0 ? null : '在目标电脑查看 OpenSSH/Operational 日志与 sshd_config。');
      return;
    }
    r.add(stage, 'WARN', '30 秒内未确认 sshd 已停止提供密码登录。', `稍后运行 ssh -v ${t.Alias} 查看 Authentications that can continue；仍含 password 时在目标电脑重启 sshd。`);
  }

  // ---------- rollback / restore ----------
  async rollback(restart) {
    if (!this.snapshot) return;
    try {
      restoreFiles(this.snapshot.manifest, this.snapshot.directory);
      for (const rule of this.snapshot.manifest.CreatedRules) await this.host.removeRule(rule);
      if (restart) await this.host.start(true, false);
      this.report.add('文件回退', 'WARN', '已恢复记录文件/ACL及新增规则；系统功能/启动类型不自动回退，新目录可能保留。');
    } catch (error) { this.report.add('回退失败', 'FAIL', error.message, '检查备份 manifest 和实际服务/规则，不要假定已恢复。'); }
  }
  loadRestore(manifest) {
    const full = path.resolve(manifest), root = path.resolve(this.paths.backups) + path.sep;
    if (!full.toLowerCase().startsWith(root.toLowerCase()) || path.basename(full) !== 'manifest.json') throw new UsageError('只恢复当前操作员的本工具备份 manifest。', { field: 'manifest' });
    noLinks(full);
    const m = readManifest(full), dir = path.dirname(full);
    validateManifest(m, dir);
    const serviceConfig = this.host.service()?.config;
    let profileFiles = null;
    for (const f of m.Files) {
      const client = samePath(f.Path, this.paths.config) || samePath(f.Path, this.paths.knownHosts);
      let server = samePath(f.Path, serviceConfig) || samePath(f.Path, this.host.adminKeysFile);
      if (!client && !server) server = (profileFiles ??= this.host.profileKeyFiles()).some(p => samePath(f.Path, p));
      if (!client && !server) throw new Error('备份包含非受管路径，拒绝恢复。');
      if (server) { this.needsAdmin = true; acl.requireAdmin(); }
    }
    for (const rule of m.CreatedRules ?? []) {
      if (!sshd.RULE_PATTERN.test(rule)) throw new Error('备份含未知规则。');
      this.needsAdmin = true;
      acl.requireAdmin();
    }
    return { m, dir };
  }
  async restore(o) {
    const { m, dir } = this.loadRestore(o.need('manifest'));
    this.begin('恢复之前的现状', `恢复备份 ${path.basename(dir)}`);
    for (const f of m.Files) this.snapshot.track(f.Path);
    restoreFiles(m, dir);
    for (const rule of m.CreatedRules ?? []) await this.host.removeRule(rule);
    const service = this.host.service();
    if (service && m.Files.some(f => samePath(f.Path, service.config))) {
      requireSuccess(await this.runner.run(service.exe, ['-t', '-f', service.config]), '已恢复文件，但 sshd 配置校验失败');
      await this.host.start(true, false);
    }
    this.report.add('恢复', 'PASS', '文件/ACL及该次新增规则已恢复；恢复前状态已另存。未卸载功能或恢复启动类型。');
  }
}
