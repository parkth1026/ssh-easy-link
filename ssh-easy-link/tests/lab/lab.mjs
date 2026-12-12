import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import { SSH, SSH_KEYGEN, SSH_KEYSCAN, sandbox } from '../m1/helpers.mjs';
import { launchWeb, waitFor } from '../m2/helpers.mjs';
import { startPeer } from './peer.mjs';

const run = promisify(execFile);
const loopback = '127.0.0.1';

class LabError extends Error {}

function check(condition, message) {
  if (condition) return;
  const error = new LabError(message);
  Error.captureStackTrace(error, check);
  throw error;
}

function sshFailure(stage, error) {
  const reason = error.killed ? 'timeout' : Number.isInteger(error.code) ? 'exit ' + error.code : 'failed';
  const failure = new LabError('Independent SSH ' + stage + ' ' + reason);
  Error.captureStackTrace(failure, sshFailure);
  throw failure;
}

function scan(root, output, markers) {
  const needles = [...markers].flatMap(marker => [Buffer.from(marker), Buffer.from(marker, 'utf16le')]);
  const logs = Buffer.concat(output);
  check(!needles.some(bytes => logs.includes(bytes)), 'Password marker found in output');
  for (const file of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!file.isFile()) continue;
    const data = fs.readFileSync(path.join(file.parentPath, file.name));
    check(!needles.some(bytes => data.includes(bytes)), 'Password marker found in sandbox');
  }
}

async function verifyReconnect(web, peer, body, clientEnv) {
  const { box, proc } = web;
  await waitFor(proc.stop(), 5000, 'Web process did not stop');
  check(proc.child.exitCode !== null || proc.child.signalCode !== null, 'Web process still running');
  const history = JSON.parse(fs.readFileSync(path.join(box.data, 'last-tests.json'), 'utf8'));
  check(history[body.alias]?.success === true, 'Missing successful last test');

  const opts = { env: clientEnv, windowsHide: true, timeout: 10000 };
  const config = ['-F', box.config];
  const { stdout } = await run(SSH, [...config, '-G', body.alias], opts)
    .catch(error => sshFailure('config', error));
  const lines = stdout.split(/\r?\n/);
  for (const line of ['hostname ' + body.ip, 'port ' + peer.port, 'user ' + peer.user, 'identitiesonly yes']) {
    check(lines.includes(line), 'Wrong effective SSH ' + line.split(' ')[0]);
  }
  const key = path.join(box.ssh, 'id_ed25519_ssh_link');
  const identities = lines.filter(line => line.startsWith('identityfile '));
  check(identities.length === 1 && path.normalize(identities[0].slice(13)) === key, 'Wrong saved identity');
  const pub = fs.readFileSync(key + '.pub', 'utf8').trim().split(/\s+/).slice(0, 2).join(' ');
  check(peer.authorizedKeys.size === 1 && peer.authorizedKeys.has(pub), 'Dedicated key was not installed');

  const hostID = '[' + body.ip + ']:' + peer.port;
  const known = fs.readFileSync(box.knownHosts, 'utf8').trim().split(/\r?\n/);
  check(known.length === 1 && known[0].startsWith(hostID + ' '), 'Wrong persisted host binding');
  const args = [...config, '-n', ...[
    'HostName=' + loopback, 'HostKeyAlias=' + hostID,
    'UserKnownHostsFile="' + box.knownHosts.replaceAll('\\', '/') + '"',
    'GlobalKnownHostsFile=none', 'StrictHostKeyChecking=yes', 'UpdateHostKeys=no',
    'BatchMode=yes', 'PreferredAuthentications=publickey', 'IdentityAgent=none',
    'ControlPath=none', 'ProxyCommand=none', 'ProxyJump=none', 'ConnectTimeout=5',
  ].flatMap(option => ['-o', option]), body.alias];
  const start = peer.events.length;
  for (const [command, expected] of [['whoami', peer.user], ['hostname', peer.hostname]]) {
    const result = await run(SSH, [...args, command], opts)
      .catch(error => sshFailure(command, error));
    check(result.stdout.trim() === expected, 'Wrong independent ' + command);
  }
  check(peer.events.slice(start).join() === 'publickey,whoami,publickey,hostname', 'Expected two signed logins');

  peer.authorizedKeys.delete(pub);
  try {
    const denied = await run(SSH, [...args, 'whoami'], opts).catch(error => error);
    check(denied.code === 255 && /Permission denied/i.test(denied.stderr), 'Expected authorization failure');
    check(peer.events.length === start + 4, 'Unexpected authentication after key removal');
  } finally {
    peer.authorizedKeys.add(pub);
  }
}

export async function withLab(options, exercise) {
  check(process.platform === 'win32', 'Windows system OpenSSH required');
  const box = sandbox('');
  let peer, proc;
  const output = [];
  const markers = new Set();
  let step = 'sandbox setup';
  try {
    const tmp = path.join(box.root, 'tmp');
    fs.mkdirSync(tmp);
    const clientEnv = {
      SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, PATH: path.dirname(SSH),
      ProgramData: box.data, USERNAME: 'sel_nonexistent_probe_user', COMPUTERNAME: 'sel-lab-client',
      HOME: box.home, USERPROFILE: box.home, TEMP: tmp, TMP: tmp, TMPDIR: tmp,
    };
    const clipboardFile = path.join(box.root, 'clipboard.jsonl');
    const terminalFile = path.join(box.root, 'terminal.log');
    const explorerFile = path.join(box.root, 'explorer.log');
    const env = {
      ...clientEnv, SSH_EASY_LINK_HOME: box.home, SSH_EASY_LINK_DATA: box.data,
      SSH_EASY_LINK_SSH: SSH, SSH_EASY_LINK_SSH_KEYGEN: SSH_KEYGEN, SSH_EASY_LINK_SSH_KEYSCAN: SSH_KEYSCAN,
      SSH_EASY_LINK_TEST_DIAL_HOST: loopback, SSH_EASY_LINK_NO_BROWSER: '1', SSH_EASY_LINK_TERMINAL_HIDE: '1',
      SSH_EASY_LINK_FAKE_CLIPBOARD: clipboardFile, SSH_EASY_LINK_FAKE_TERMINAL: terminalFile,
      SSH_EASY_LINK_FAKE_EXPLORER: explorerFile, SSH_EASY_LINK_FAKE_BROWSER: path.join(box.root, 'browser.log'),
    };
    box.env = env;
    step = 'peer startup';
    peer = await startPeer(options);
    check(peer.user === 'sel_nonexistent_probe_user' && peer.port > 1024, 'Unsafe lab target');
    const { port, user, password, fingerprint } = peer;
    markers.add(password);
    const body = { ip: '192.0.2.20', port, user, password, os: 'linux', alias: 'sel-lab', fingerprint };
    step = 'web startup';
    proc = launchWeb(env);
    proc.exit.catch(() => {});
    for (const stream of [proc.child.stdout, proc.child.stderr]) stream.on('data', chunk => output.push(chunk));
    const url = await waitFor(proc.url, 15000, 'Web startup timed out');
    const parsed = new URL(url);
    const token = new URLSearchParams(parsed.hash.slice(1)).get('t');
    async function request(endpoint, { method, body, headers, authorized = true } = {}) {
      const payload = typeof body === 'string' ? JSON.parse(body) : body;
      if (payload?.password) markers.add(payload.password);
      const res = await fetch(parsed.origin + endpoint, {
        signal: AbortSignal.timeout(60000), redirect: 'error',
        method: method ?? (body === undefined ? 'GET' : 'POST'),
        headers: { ...(authorized && { 'X-Token': token }), 'Content-Type': 'application/json', ...headers },
        body: typeof body === 'string' ? body : JSON.stringify(body),
      });
      const text = await res.text();
      check(![...markers].some(marker => text.includes(marker)), 'Password marker found in response');
      let json = null;
      try { json = JSON.parse(text); } catch {}
      return { status: res.status, text, json, headers: res.headers };
    }
    const web = { box, env, proc, url, token, origin: parsed.origin, port: Number(parsed.port),
      clipboardFile, terminalFile, explorerFile, request, cleanup: () => proc.stop() };
    step = 'pairing';
    await exercise({ peer, web, body, verifyReconnect: () => {
      step = 'independent SSH';
      return verifyReconnect(web, peer, body, clientEnv);
    } });
  } catch (error) {
    if (error instanceof LabError) throw error;
    if (/^浏览器配对失败，阶段为(启动浏览器|打开配对页|探测 SSH|填写账号、测试口令和别名|提交配对|等待配对成功)$/.test(error.message)) {
      throw new LabError(error.message);
    }
    const frame = error.stack?.match(/[\w.-]+\.mjs:\d+:\d+/)?.[0];
    throw new LabError('SSH lab failed at ' + step + (frame ? ' (' + frame + ')' : ''));
  } finally {
    try {
      const stopped = await Promise.allSettled([proc?.stop(), peer?.close()].map(p => waitFor(p, 5000, 'Shutdown timed out')));
      scan(box.root, output, markers);
      check(stopped.every(result => result.status === 'fulfilled'), 'Lab shutdown failed');
    } catch (error) {
      if (error instanceof LabError) throw error;
      throw new LabError('Lab cleanup or marker scan failed');
    } finally {
      try { box.cleanup(); } catch { throw new LabError('Sandbox removal failed'); }
    }
  }
}
