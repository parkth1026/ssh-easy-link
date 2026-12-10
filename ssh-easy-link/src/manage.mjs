// Initiator-side management of saved connections (new in 3.0): list / quick check / full test by alias, and the
// plan-then-apply edits rename, edit, retrust, repair, remove, adopt, plus the backup list.
// Every edit works in place on ~/.ssh/config and never touches a hand-written Host unless it was adopted first.
import path from 'node:path';
import { UsageError } from './errors.mjs';
import { aliasProblem, sameAlias } from './alias.mjs';
import { atomicWrite, eolOf, isFile, readTextOr } from './fsutil.mjs';
import { tcp } from './network.mjs';
import { PublicKey } from './publickey.mjs';
import { Target, adoptHost, aliasTaken, editManaged, findHost, hostIdOf, listHosts, publicHost, removeManaged, renameManaged, sshMap, validateTarget } from './sshconfig.mjs';
import { entriesFor, hostLine, knownHostsWith, trustedKeys, withoutHost } from './knownhosts.mjs';
import { listBackups } from './backup.mjs';
import { allLastTests, forgetTest, moveTest, recordTest } from './state.mjs';
import { encodedCommand, remoteResult, revokeScript } from './remote-scripts.mjs';
import { QUICK_CHECK_SECONDS as QUICK_TIMEOUT } from './runner.mjs';

const WHY = {
  unreachable: '连不上：可能关机或换了 IP',
  auth_failed: '对方不认钥匙了',
  hostkey_changed: '对方电脑的身份变了（可能重装过系统）',
};
const HOSTKEY_FAILURE = /REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed|host key is known for|host key for .* has changed/i;
const AUTH_FAILURE = /Permission denied|Too many authentication failures|no more authentication methods/i;

// ssh -G prints HostName lower-cased, so a hand-written `HostName MyBox` must still match.
const sameHostName = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();
const lookup = engine => ({ sshDir: engine.paths.sshDir, home: engine.paths.home });

/** The Host entry for an alias (case-insensitive), or NO_SUCH_HOST. */
export function resolveHost(engine, alias) {
  const entry = findHost(engine.configText(), alias, lookup(engine));
  if (!entry) throw new UsageError(`没有这个别名：${alias}。`, { code: 'NO_SUCH_HOST', field: 'alias', remedy: '运行 connect list 查看已有连接。' });
  return entry;
}
function managedHost(engine, alias) {
  const entry = resolveHost(engine, alias);
  if (!entry.managed)
    throw new UsageError(`「${entry.alias}」是你自己手写的连接，先交给本程序管理。`, { code: 'NOT_MANAGED', field: 'alias', remedy: `先运行 connect adopt --alias ${entry.alias} --apply。` });
  return entry;
}
const targetOf = entry => new Target({ Alias: entry.alias, Ip: entry.ip, Port: entry.port, User: entry.user ?? '' });
const hostIdOfEntry = entry => hostIdOf(entry.ip, entry.port);
function identityOf(engine, entry) {
  if (!entry.identityFile) return engine.paths.defaultKey;
  const raw = entry.identityFile.replace(/^~(?=[\\/]|$)/, engine.paths.home);
  return path.resolve(raw);
}
function keyFor(engine, o, entry) { return o.has('key-path') ? engine.key(o) : identityOf(engine, entry); }
function newAliasOf(o) {
  if (!o.has('new-alias')) throw new UsageError('需要 --new-alias。', { field: 'newAlias' });
  const name = o.get('new-alias'), problem = aliasProblem(name);
  if (problem) throw new UsageError(problem, { field: 'newAlias' });
  return name;
}
function editTarget(o, entry) {
  if (!['host', 'port', 'user'].some(k => o.has(k))) throw new UsageError('至少要改一项：--host、--port 或 --user。');
  const t = new Target({ Alias: entry.alias, Ip: o.get('host', entry.ip), User: o.get('user', entry.user ?? ''), Port: o.has('port') ? Number(o.get('port')) : entry.port });
  if (o.has('port') && !/^\d+$/.test(o.get('port'))) throw new UsageError('端口范围 1–65535。', { field: 'port' });
  validateTarget(t);
  if (o.has('fingerprint') && t.HostId === hostIdOfEntry(entry)) throw new UsageError('--fingerprint 只在改了地址或端口时使用；只换指纹请用 connect retrust。', { field: 'fingerprint' });
  return t;
}
const usesHostId = (engine, hostId, exceptAlias) =>
  listHosts(engine.configText(), lookup(engine)).some(e => !sameAlias(e.alias, exceptAlias) && hostIdOfEntry(e) === hostId);

// ---------- plans (validate everything first; a wrong request fails here, before any PLAN row) ----------
export async function plan(engine, o) {
  switch (o.action) {
    case 'list':
    case 'backups':
      return [];
    case 'rename': {
      const entry = managedHost(engine, o.need('alias')), name = newAliasOf(o);
      if (aliasTaken(engine.configText(), name, { except: entry.alias, ...lookup(engine) }))
        throw new UsageError(`名字「${name}」已经被别的连接用了，换一个。`, { field: 'newAlias' });
      return [`~/.ssh/config：受管区块 ${entry.alias} 改名为 ${name}`, '改之前备份 ~/.ssh/config'];
    }
    case 'edit': {
      const entry = managedHost(engine, o.need('alias')), t = editTarget(o, entry);
      const changes = [];
      if (t.Ip !== entry.ip) changes.push(`地址 ${entry.ip} → ${t.Ip}`);
      if (t.Port !== entry.port) changes.push(`端口 ${entry.port} → ${t.Port}`);
      if (t.User !== (entry.user ?? '')) changes.push(`账号 ${entry.user ?? '（无）'} → ${t.User}`);
      if (!changes.length) throw new UsageError('新值和现在一样，没有要改的。');
      const steps = [`~/.ssh/config：受管区块 ${entry.alias} 的${changes.join('，')}`];
      const moved = t.HostId !== hostIdOfEntry(entry);
      if (moved) steps.push(`读取 ${t.HostId} 的主机指纹（${o.has('fingerprint') ? '须匹配 ' + o.get('fingerprint') : '首次信任并显示指纹'}），写入 ~/.ssh/known_hosts`);
      steps.push(moved ? '改之前备份 ~/.ssh/config 与 ~/.ssh/known_hosts' : '改之前备份 ~/.ssh/config', '用 ssh -G 复核生效配置');
      return steps;
    }
    case 'retrust': {
      const entry = resolveHost(engine, o.need('alias')), fp = o.need('fingerprint'), hostId = hostIdOfEntry(entry);
      if (!/^SHA256:[A-Za-z0-9+/]{43}$/.test(fp)) throw new UsageError('指纹格式应为 SHA256: 加 43 个字符。', { field: 'fingerprint' });
      return [`读取 ${hostId} 现在的主机指纹，必须与 ${fp} 一致，否则什么都不改`, `~/.ssh/known_hosts：删掉 ${hostId} 的旧指纹，写入新指纹`, '改之前备份 ~/.ssh/known_hosts'];
    }
    case 'repair': {
      const entry = managedHost(engine, o.need('alias')), key = keyFor(engine, o, entry), hostId = hostIdOfEntry(entry);
      if (!entry.user) throw new UsageError(`「${entry.alias}」没有写账号（User），无法重新配对。`, { field: 'user' });
      if (!trustedKeys(readTextOr(engine.paths.knownHosts), hostId).length)
        throw new UsageError(`~/.ssh/known_hosts 里没有 ${hostId} 的主机指纹，不能放心地输密码。`, { field: 'fingerprint', remedy: `先在对方电脑核对指纹，再运行 connect retrust --alias ${entry.alias} --fingerprint <指纹> --apply。` });
      if (isFile(key)) engine.constructor.privatePath(key);
      else if (isFile(key + '.pub')) throw new Error('发现同名公钥但没有私钥，请先找回密钥或换 --key-path。');
      return [
        isFile(key) ? `使用密钥 ${key}` : `创建无口令专用密钥 ${key}`,
        `用 ${entry.user} 的密码登录 ${hostId} 一次（只在 OpenSSH 自己的提示里输入），重新写入远端授权公钥并收紧权限`,
        '用公钥免密复测；对方临时开启的密码登录自动关回',
        '本机 ~/.ssh/config 与 ~/.ssh/known_hosts 不改',
      ];
    }
    case 'remove': {
      const entry = managedHost(engine, o.need('alias')), hostId = hostIdOfEntry(entry);
      const steps = [];
      if (o.has('revoke-remote')) steps.push(`先用钥匙登录 ${hostId}，收回这台电脑放在那边的公钥（收不回也继续删本机配置）`);
      steps.push(`~/.ssh/config：删除受管区块 ${entry.alias}`);
      const recorded = entriesFor(readTextOr(engine.paths.knownHosts), hostId).length > 0;
      if (recorded) steps.push(usesHostId(engine, hostId, entry.alias) ? `保留 ~/.ssh/known_hosts 里 ${hostId} 的指纹（还有别的连接在用）` : `~/.ssh/known_hosts：删除 ${hostId} 的主机指纹`);
      steps.push(recorded ? '改之前备份 ~/.ssh/config 与 ~/.ssh/known_hosts' : '改之前备份 ~/.ssh/config');
      return steps;
    }
    case 'adopt': {
      const entry = resolveHost(engine, o.need('alias'));
      if (entry.managed) throw new UsageError(`「${entry.alias}」已经由本程序管理。`, { field: 'alias' });
      if (entry.included) throw new UsageError(`「${entry.alias}」写在 Include 引入的文件 ${entry.file} 里，只读，不接管。`, { field: 'alias' });
      const problem = aliasProblem(entry.alias);
      if (problem) throw new UsageError(problem, { field: 'alias' });
      adoptHost(engine.configText(), entry.alias);
      return [`~/.ssh/config：给手写的 Host ${entry.alias} 加上受管标记，原有内容一行不改`, '改之前备份 ~/.ssh/config'];
    }
    default:
      throw new UsageError('未知 action。');
  }
}

// ---------- execution ----------
export async function apply(engine, o) {
  switch (o.action) {
    case 'list': return list(engine, o);
    case 'backups': engine.payload = { backups: listBackups(engine.paths) }; return;
    case 'rename': return rename(engine, o);
    case 'edit': return edit(engine, o);
    case 'retrust': return retrust(engine, o);
    case 'repair': return repair(engine, o);
    case 'remove': return remove(engine, o);
    case 'adopt': return adopt(engine, o);
    default: throw new UsageError('未知 action。');
  }
}

async function list(engine, o) {
  const hosts = listHosts(engine.configText(), lookup(engine)), tests = allLastTests(engine.paths);
  engine.payload = { hosts: hosts.map(e => publicHost(e, tests[e.alias.toLowerCase()] ?? null)) };
  if (!o.has('check')) return;
  engine.payload.results = await pool(hosts, 8, e => quickCheck(engine, e));
}

async function pool(items, limit, worker) {
  const out = new Array(items.length);
  let next = 0;
  const run = async () => { while (next < items.length) { const i = next++; out[i] = await worker(items[i], i); } };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return out;
}

/** Managed: TCP + strict known_hosts + BatchMode public-key login, no ProxyJump. Hand-written: TCP only. 3 s each. */
async function quickCheck(engine, e) {
  const mode = e.managed ? 'pubkey' : 'tcp';
  const done = state => ({ alias: e.alias, mode, state, ...(WHY[state] ? { why: WHY[state] } : {}) });
  const deadline = performance.now() + QUICK_TIMEOUT * 1000;
  const reach = await tcp(e.ip, e.port, QUICK_TIMEOUT * 1000);
  const remaining = (deadline - performance.now()) / 1000;
  if (!reach.ok || remaining <= 0) return done('unreachable');
  if (!e.managed) return done('port_open');
  const result = await engine.sshQuickCheck(e.alias, deadline)
    .catch(error => ({ exitCode: -1, stdout: '', stderr: error.message }));
  if (performance.now() >= deadline) return done('unreachable');
  return done(classify(result));
}
function classify(result) {
  if (result.exitCode === 0) return 'ok';
  if (HOSTKEY_FAILURE.test(result.stderr)) return 'hostkey_changed';
  if (AUTH_FAILURE.test(result.stderr)) return 'auth_failed';
  if (/timed out|超时|Connection refused|Connection reset|No route|unreachable|Could not resolve|closed by remote/i.test(result.stderr)) return 'unreachable';
  return 'auth_failed';
}

/** connect test --alias: ssh -G, TCP, host key, public-key login, whoami/hostname. Records the result for `list`. */
export async function testAlias(engine, o) {
  const r = engine.report, entry = resolveHost(engine, o.need('alias'));
  r.Meta.Alias = entry.alias;
  try { await runAliasTest(engine, o, entry); } finally { recordTest(engine.paths, entry.alias, r); }
}
async function runAliasTest(engine, o, entry) {
  const r = engine.report, alias = entry.alias;
  const g = await engine.ssh(['-G', '-F', engine.paths.config, alias]);
  if (g.exitCode !== 0) { r.add('ssh -G', 'FAIL', g.stderr || `ssh -G 退出码 ${g.exitCode}`, '检查 ~/.ssh/config 的语法。'); return; }
  const map = sshMap(g.stdout), ip = map.get('hostname'), port = Number(map.get('port') ?? 22), user = map.get('user') ?? '';
  const mismatch = entry.managed && (!sameHostName(ip, entry.ip) || port !== entry.port || user.toLowerCase() !== (entry.user ?? '').toLowerCase());
  r.add('ssh -G', mismatch ? 'FAIL' : 'PASS', `${user}@${ip}:${port}`, mismatch ? 'ssh -G 实际地址/账号/端口与受管区块不同；先核对 config 里的 Include/Match。' : null);
  if (mismatch) return;
  const reach = await tcp(ip, port, 4000);
  r.add('TCP', reach.ok ? 'PASS' : 'FAIL', `${ip}:${port} ${reach.detail}`, reach.ok ? null : '确认对方电脑开机、IP 没变。');
  if (!reach.ok) { r.add('主机校验', 'SKIP', 'TCP 未通过，不尝试登录。'); r.add('公钥认证', 'SKIP', 'TCP 未通过，不尝试登录。'); return; }
  const key = o.has('key-path') ? engine.key(o) : null, args = engine.strictArgs(alias, key, { connectTimeout: QUICK_TIMEOUT });
  const identity = await engine.ssh([...args, 'whoami'], 25);
  if (identity.exitCode !== 0 && HOSTKEY_FAILURE.test(identity.stderr)) {
    r.add('主机校验', 'FAIL', '对方电脑的身份（主机指纹）和记下的不一样：可能重装过系统，也可能有人冒充。',
      `在对方电脑核对指纹后运行 connect retrust --alias ${alias} --fingerprint <指纹> --apply。`);
    r.add('公钥认证', 'SKIP', '主机校验未通过，不发送钥匙。');
    return;
  }
  if (identity.exitCode !== 0 && classify(identity) === 'unreachable') {
    r.add('主机校验', 'FAIL', identity.stderr || `ssh 退出码 ${identity.exitCode}`, '端口通但 SSH 握手失败；确认对方运行的是 SSH 服务。');
    r.add('公钥认证', 'SKIP', '握手未完成。');
    return;
  }
  r.add('主机校验', 'PASS', '对方电脑的主机指纹与 known_hosts 记录一致。');
  r.add('公钥认证', identity.exitCode === 0 ? 'PASS' : 'FAIL', identity.exitCode === 0 ? '已用钥匙免密登录（BatchMode，不会弹密码）。' : `对方电脑不认这台电脑的钥匙了：${identity.stderr}`.trim(),
    identity.exitCode === 0 ? null : (entry.managed ? `运行 connect repair --alias ${alias} --apply 重新放一次钥匙。` : '检查 IdentityFile 和对方的 authorized_keys。'));
  if (identity.exitCode !== 0) return;
  const expected = (entry.user ?? '').split('\\').pop().toLowerCase(), remoteUser = identity.stdout.split('\\').pop().toLowerCase();
  const userOk = !expected || remoteUser === expected;
  r.add('whoami', userOk ? 'PASS' : 'FAIL', identity.stdout, userOk ? null : `登录账号与预期的 ${entry.user} 不一致。`);
  const machine = await engine.ssh([...args, 'hostname'], 25);
  r.add('hostname', machine.exitCode === 0 ? 'PASS' : 'FAIL', machine.exitCode === 0 ? machine.stdout : machine.stderr, machine.exitCode === 0 ? null : '公钥登录已通过，但读取对方电脑名失败。');
}

async function writeConfig(engine, text, verifyAlias, expected) {
  atomicWrite(engine.paths.config, text);
  const g = await engine.ssh(['-G', '-F', engine.paths.config, verifyAlias]);
  if (g.exitCode !== 0) throw new Error('改完后 ssh -G 读不了配置：' + g.stderr);
  if (expected) {
    const map = sshMap(g.stdout);
    if (!sameHostName(map.get('hostname'), expected.ip) || map.get('port') !== String(expected.port)) throw new Error('ssh -G 实际地址/端口与预期不同；先核对 config/Include/Match。');
  }
}

async function rename(engine, o) {
  const entry = managedHost(engine, o.need('alias')), name = newAliasOf(o);
  const updated = renameManaged(engine.configText(), entry.alias, name);
  engine.begin('改名', `把连接「${entry.alias}」改名为「${name}」`);
  engine.snapshot.track(engine.paths.config);
  try { await writeConfig(engine, updated, name, entry); } catch (error) { await engine.rollback(false); throw error; }
  moveTest(engine.paths, entry.alias, name);
  engine.report.Meta.Alias = name;
  engine.report.add('改名', 'PASS', `${entry.alias} → ${name}；之后用 ssh ${name} 连接。`);
}

async function edit(engine, o) {
  const r = engine.report, entry = managedHost(engine, o.need('alias')), t = editTarget(o, entry);
  const moved = t.HostId !== hostIdOfEntry(entry);
  let known = null;
  if (moved) {
    const reach = await tcp(t.Ip, t.Port);
    if (!reach.ok) { r.add('TCP', 'FAIL', `${t.Ip}:${t.Port} ${reach.detail}`, '确认新地址和端口；读不到主机指纹就不改配置。'); return; }
    t.HostKeys = await engine.scanHostKeys(t);
    if (o.has('fingerprint')) { t.HostKeys = engine.constructor.confirmed(o, t); r.add('主机指纹', 'PASS', `与指定指纹一致：${o.get('fingerprint')}`); }
    else r.add('主机指纹', 'WARN', '首次信任：' + t.HostKeys.map(k => k.Fingerprint).join(' / '), '要防中间人，在对方电脑核对该指纹。');
    known = await knownHostsWith(engine.runner, engine.paths.knownHosts, t.HostId, t.HostKeys, t.HostKeys);
  }
  const updated = editManaged(engine.configText(), entry.alias, {
    ip: t.Ip !== entry.ip ? t.Ip : undefined, port: t.Port !== entry.port ? t.Port : undefined, user: t.User !== (entry.user ?? '') ? t.User : undefined,
  });
  engine.begin('修改连接', `修改连接「${entry.alias}」的地址/端口/账号`);
  engine.snapshot.track(engine.paths.config);
  if (known !== null) engine.snapshot.track(engine.paths.knownHosts);
  try {
    if (known !== null) await engine.writeKnownHosts(known);
    await writeConfig(engine, updated, entry.alias, { ip: t.Ip, port: t.Port });
  } catch (error) { await engine.rollback(false); throw error; }
  forgetTest(engine.paths, entry.alias);
  r.Meta.Alias = entry.alias;
  r.add('修改连接', 'PASS', `${entry.alias} → ${t.User}@${t.Ip}:${t.Port}；建议再运行 connect test --alias ${entry.alias}。`);
}

async function retrust(engine, o) {
  const r = engine.report, entry = resolveHost(engine, o.need('alias')), fp = o.need('fingerprint');
  const t = targetOf(entry);
  const reach = await tcp(t.Ip, t.Port);
  if (!reach.ok) { r.add('TCP', 'FAIL', `${t.Ip}:${t.Port} ${reach.detail}`, '对方电脑开机并能连上后再重新信任。'); return; }
  const keys = await engine.scanHostKeys(t), selected = keys.filter(k => k.Fingerprint === fp);
  if (selected.length !== 1) {
    r.add('主机指纹', 'FAIL', `对方现在的指纹是 ${keys.map(k => k.Fingerprint).join(' / ')}，与 ${fp} 不一致；没有改任何文件。`, '在对方电脑上重新核对指纹；不一致可能是连错了电脑或有人冒充。');
    return;
  }
  const old = readTextOr(engine.paths.knownHosts), n = eolOf(old);
  let text = withoutHost(old, t.HostId).replace(/[\r\n]+$/, '');
  text += (text ? n : '') + hostLine(t.HostId, selected[0].Line) + n;
  engine.begin('重新信任', `重新信任「${entry.alias}」（${t.HostId}）的新指纹`);
  engine.snapshot.track(engine.paths.knownHosts);
  try { await engine.writeKnownHosts(text); } catch (error) { await engine.rollback(false); throw error; }
  forgetTest(engine.paths, entry.alias);
  r.Meta.Alias = entry.alias;
  r.add('主机指纹', 'PASS', `${t.HostId} 改为信任 ${fp}；旧指纹已删除。`);
}

async function repair(engine, o) {
  const r = engine.report, entry = managedHost(engine, o.need('alias')), key = keyFor(engine, o, entry);
  const t = targetOf(entry);
  t.HostKeys = trustedKeys(readTextOr(engine.paths.knownHosts), t.HostId);
  r.Meta.Alias = entry.alias;
  try {
    const pub = await engine.ensureKey(key);
    const reach = await tcp(t.Ip, t.Port);
    r.add('TCP', reach.ok ? 'PASS' : 'FAIL', `${t.Ip}:${t.Port} ${reach.detail}`, reach.ok ? null : '确认对方电脑开机、IP 没变，并已运行 accept serve。');
    if (!reach.ok) return;
    const remote = await engine.passwordInstall(t, key, pub, { stage: '密码登录并重新放钥匙' });
    if (!remote) return;
    t.Computer = remote.Computer ?? '';
    await engine.test(o, t, key);
    await engine.closeTempPassword(t, key, remote);
  } finally { recordTest(engine.paths, entry.alias, r); }
}

async function remove(engine, o) {
  const r = engine.report, entry = managedHost(engine, o.need('alias')), hostId = hostIdOfEntry(entry);
  if (o.has('revoke-remote')) {
    const stage = '收回对方电脑上的钥匙', pubFile = identityOf(engine, entry) + '.pub';
    try {
      const pub = PublicKey.parse(readTextOr(pubFile));
      const result = await engine.ssh([...engine.strictArgs(entry.alias, null), encodedCommand(revokeScript(pub))], 60);
      const { result: done, error: remoteError } = remoteResult(result.stdout);
      if (result.exitCode === 0 && done) {
        r.add(stage, 'PASS', done.Removed ? `已从对方电脑删除 ${done.Removed} 行本机公钥。` : '对方电脑上本来就没有本机公钥。');
      } else {
        r.add(stage, 'WARN', `钥匙未收回：${remoteError ?? (result.stderr || '退出码 ' + result.exitCode)}`, '本机配置照常删除；需要时到对方电脑手动删掉 authorized_keys 里的这把公钥。');
      }
    } catch (error) {
      r.add(stage, 'WARN', `钥匙未收回：${error.message}`, '本机配置照常删除；需要时到对方电脑手动删掉 authorized_keys 里的这把公钥。');
    }
  }
  const config = removeManaged(engine.configText(), entry.alias);
  const keepKnown = usesHostId(engine, hostId, entry.alias);
  let known = null;
  if (!keepKnown) {
    try { known = withoutHost(readTextOr(engine.paths.knownHosts), hostId); }
    catch (error) { r.add('主机指纹', 'WARN', `保留 ${hostId} 的 known_hosts 记录：${error.message}`); }
  }
  engine.begin('删除连接', `删除连接「${entry.alias}」`);
  engine.snapshot.track(engine.paths.config);
  if (known !== null && isFile(engine.paths.knownHosts)) engine.snapshot.track(engine.paths.knownHosts);
  try {
    atomicWrite(engine.paths.config, config);
    if (known !== null && isFile(engine.paths.knownHosts)) atomicWrite(engine.paths.knownHosts, known);
  } catch (error) { await engine.rollback(false); throw error; }
  forgetTest(engine.paths, entry.alias);
  r.add('删除连接', 'PASS', `已删除 ${entry.alias}${keepKnown ? `；${hostId} 的主机指纹还有别的连接在用，已保留` : ''}。`);
}

async function adopt(engine, o) {
  const entry = resolveHost(engine, o.need('alias'));
  const updated = adoptHost(engine.configText(), entry.alias);
  engine.begin('接管连接', `接管手写的连接「${entry.alias}」`);
  engine.snapshot.track(engine.paths.config);
  try { await writeConfig(engine, updated, entry.alias, entry); } catch (error) { await engine.rollback(false); throw error; }
  engine.report.Meta.Alias = entry.alias;
  engine.report.add('接管连接', 'PASS', `${entry.alias} 已由本程序管理，可以改名、修改、删除；原有内容一行没改。`);
}
