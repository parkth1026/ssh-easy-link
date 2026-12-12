import { dist } from '../../scripts/dist.mjs';
// Shared test helpers. Every test runs against a sandbox: a temp folder acts as ~ (with .ssh) and as the data/backup
// folder, so the developer's real ~/.ssh, sshd_config, firewall and services are never touched.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PACKAGE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const REPO = path.resolve(PACKAGE, '..');
export const EXE = path.join(dist, 'ssh-easy-link.exe');
export const FIXTURES = path.join(REPO, '.aes-workflow', 'grilling', '2026-12-09-easy-link-ui', '3-contract', 'fixtures');
export const FAKE_SSH = path.join(PACKAGE, 'tests', 'm1', 'fake-ssh.mjs');
const SYSTEM_OPENSSH = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'OpenSSH');
export const SSH = path.join(SYSTEM_OPENSSH, 'ssh.exe');
export const SSH_KEYGEN = path.join(SYSTEM_OPENSSH, 'ssh-keygen.exe');
export const SSH_KEYSCAN = path.join(SYSTEM_OPENSSH, 'ssh-keyscan.exe');

/** A fresh sandbox: { root, home, ssh, data, config, knownHosts, env, cleanup }. */
export function sandbox(configText = null) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sel-m1-'));
  const home = path.join(root, 'home'), ssh = path.join(home, '.ssh'), data = path.join(root, 'data');
  fs.mkdirSync(ssh, { recursive: true });
  fs.mkdirSync(data, { recursive: true });
  const box = {
    root, home, ssh, data, config: path.join(ssh, 'config'), knownHosts: path.join(ssh, 'known_hosts'),
    env: { ...process.env, SSH_EASY_LINK_HOME: home, SSH_EASY_LINK_DATA: data, NO_COLOR: '1' },
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
  if (configText !== null) fs.writeFileSync(box.config, configText);
  return box;
}

export const fixture = (...parts) => path.join(FIXTURES, ...parts);
export const readFixture = (...parts) => fs.readFileSync(fixture(...parts));

const GO_SOURCES = ['cmd', 'internal'].map(d => path.join(PACKAGE, d));
function newestSource() {
  let newest = 0;
  for (const dir of GO_SOURCES)
    for (const f of fs.readdirSync(dir, { recursive: true }))
      if (String(f).endsWith('.go')) newest = Math.max(newest, fs.statSync(path.join(dir, String(f))).mtimeMs);
  return newest;
}
let checked = false;
/** The tests drive dist/ssh-easy-link.exe; refuse to test a missing or stale build instead of silently using it. */
function built(exe) {
  if (exe !== EXE || checked) return exe;
  if (!fs.existsSync(EXE)) throw new Error('缺少 dist/ssh-easy-link.exe：先运行 node scripts/build.mjs。');
  if (fs.statSync(EXE).mtimeMs < newestSource()) throw new Error('dist/ssh-easy-link.exe 比 Go 源码旧：先运行 node scripts/build.mjs。');
  checked = true;
  return exe;
}

function parse(stdout) { try { return JSON.parse(stdout); } catch { return null; } }

/** Runs the built exe (or another program, e.g. the C# one) with stdin closed, so any password prompt would fail, not hang. */
export function run(args, { env = process.env, exe = EXE, timeout = 90000 } = {}) {
  const [file, argv] = [built(exe), args];
  const result = spawnSync(file, argv, { env, encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  return { code: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '', json: parse(result.stdout ?? ''), error: result.error };
}

/** Same as run() but async, for running several processes at once. */
export function runAsync(args, { env = process.env, exe = EXE, timeout = 90000 } = {}) {
  const [file, argv] = [built(exe), args];
  return new Promise(resolve => {
    const child = spawn(file, argv, { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '', stderr = '';
    let lastStdoutAt;
    child.stdout.on('data', d => {
      lastStdoutAt = performance.now();
      stdout += d;
    });
    child.stderr.on('data', d => (stderr += d));
    const timer = setTimeout(() => child.kill(), timeout);
    child.on('close', code => { clearTimeout(timer); resolve({ code, stdout, stderr, lastStdoutAt, json: parse(stdout) }); });
  });
}

export const planRows = report => report.Rows.filter(r => r.State === 'PLAN');
export const firstFail = report => report.Rows.find(r => r.State === 'FAIL') ?? null;

/** A throwaway Ed25519 key pair; returns { key, pub, line }. */
export function makeKey(dir, name = 'id_test') {
  const key = path.join(dir, name);
  const r = spawnSync(SSH_KEYGEN, ['-q', '-t', 'ed25519', '-f', key, '-N', '', '-C', 'xiaoming@test'], { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error('ssh-keygen 失败：' + r.stderr);
  return { key, pub: key + '.pub', line: fs.readFileSync(key + '.pub', 'utf8').trim() };
}
export function fingerprintOf(pubFile) {
  const r = spawnSync(SSH_KEYGEN, ['-lf', pubFile, '-E', 'sha256'], { encoding: 'utf8', windowsHide: true });
  return r.stdout.split(/\s+/)[1];
}

/** One managed block in the exact C# format. */
export function managedBlock(alias, { ip, port = 22, user = 'xiaoming', key = 'C:/Users/xiaoming/.ssh/id_ed25519_ssh_link', os = null, eol = '\n' }) {
  const tag = alias.toLowerCase();
  return [`# BEGIN WINDOWS-SSH-LINK ${tag}`, ...(os ? [`# os: ${os}`] : []), `Host ${alias}`, `    HostName ${ip}`, `    User ${user}`, `    Port ${port}`,
    `    IdentityFile "${key.replaceAll('\\', '/')}"`, '    IdentitiesOnly yes', '    ServerAliveInterval 30', '    ServerAliveCountMax 3', 'Host *',
    `# END WINDOWS-SSH-LINK ${tag}`].join(eol) + eol;
}

/** icacls readback of a file (the DACL as Windows shows it), with the path stripped. */
export function icacls(file) {
  const r = spawnSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'icacls.exe'), [file], { encoding: 'utf8', windowsHide: true });
  return r.stdout.replace(file, '').split(/\r?\n/).map(l => l.trim()).filter(l => l && !/Successfully processed|已成功处理/.test(l)).join('\n');
}

/** The local sshd's Ed25519 host key as { line: 'ssh-ed25519 AAAA…', fingerprint } (tests use 127.0.0.1:22). */
export function localHostKey() {
  const r = spawnSync(SSH_KEYSCAN, ['-t', 'ed25519', '-p', '22', '-T', '5', '127.0.0.1'], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  const line = (r.stdout ?? '').split(/\r?\n/).find(l => l.startsWith('127.0.0.1 ssh-ed25519 '));
  if (!line) throw new Error('本机 sshd（127.0.0.1:22）读不到 Ed25519 主机钥匙；这组测试需要本机 sshd 在运行。');
  const keyLine = line.split(' ').slice(1, 3).join(' ');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sel-hk-'));
  try {
    fs.writeFileSync(path.join(dir, 'k.pub'), keyLine + '\n');
    return { line: keyLine, fingerprint: fingerprintOf(path.join(dir, 'k.pub')) };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
