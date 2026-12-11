// AC-001: the 14 locked C# v2.1 command lines behave the same on the new program.
// Both programs run on this machine at the same time with the same arguments; none of the commands carries --apply,
// so both only read real state or print a plan (the one allowed exception to the sandbox rule).
// Compared: exit code; SchemaVersion, Role, Action, Executed, Success; PLAN present when C# has one; Stage of the
// first FAIL row. Full outputs go to the temp folder and the git-ignored artifacts/ folder only.
import { afterAll, beforeAll, expect, test } from './harness.mjs';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REPO, fingerprintOf, firstFail, makeKey, run } from './helpers.mjs';

const CSHARP = path.join(REPO, 'windows-ssh-link', 'bin', 'ssh-link.exe');
const ARTIFACTS = path.join(REPO, 'artifacts', 'm1-cli-compat');
let temp, F, P, FP, targetSource;
const results = [];

// The new program must read the same real state as C#: drop any sandbox override inherited from the shell.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('SSH_EASY_LINK_')));

function csharp(args) {
  const r = spawnSync(CSHARP, args, { env, encoding: 'utf8', timeout: 120000, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { /* compared below */ }
  return { code: r.status, stdout: r.stdout, json };
}

beforeAll(() => {
  temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sel-compat-'));
  P = makeKey(temp, 'controller').pub;
  // {F}: the target file C# `accept export` writes (read-only on the system; it only creates F in the temp folder).
  // C# export needs an elevated terminal, an existing local account and a local NIC address (Engine.cs Export), so
  // it is tried with this machine's first IPv4 and the current account. In a normal terminal it refuses ("管理员终端"),
  // and the test writes a file of exactly the same format (WindowsSshLinkTarget v1) from a throwaway host key.
  F = path.join(temp, 'target.json');
  const localIp = Object.values(os.networkInterfaces()).flat().find(a => a?.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.'))?.address;
  const exported = localIp
    ? csharp(['accept', 'export', '--peer-ip', '192.0.2.20', '--user', os.userInfo().username, '--local-ip', localIp, '--alias', 'golden-test', '--out-file', F, '--json'])
    : { code: null, json: null };
  if (exported.code === 0 && fs.existsSync(F)) targetSource = 'C# accept export';
  else {
    fs.rmSync(F, { force: true });
    const host = makeKey(temp, 'hostkey');
    fs.writeFileSync(F, JSON.stringify({ Format: 'WindowsSshLinkTarget', Version: 1, Computer: 'GOLDEN-PC', Alias: 'golden-test', Ip: '192.0.2.10', Port: 22,
      User: 'golden-nobody', HostKeys: [{ Line: host.line.split(' ').slice(0, 2).join(' '), Fingerprint: fingerprintOf(host.pub) }], Created: new Date().toISOString() }, null, 2));
    targetSource = `同格式合成（C# export 未成功：${exported.json?.Rows?.find(r => r.State === 'FAIL')?.Detail ?? exported.code}）`;
  }
  FP = JSON.parse(fs.readFileSync(F, 'utf8')).HostKeys[0].Fingerprint;
});

afterAll(() => {
  fs.mkdirSync(ARTIFACTS, { recursive: true });
  fs.writeFileSync(path.join(ARTIFACTS, 'diff.json'), JSON.stringify({ targetSource, results }, null, 2));
  fs.rmSync(temp, { recursive: true, force: true });
});

const COMMANDS = [
  () => ['connect', 'check', '--json'],
  () => ['connect', 'keygen', '--no-passphrase', '--json'],
  () => ['connect', 'agent', '--json'],
  () => ['connect', 'link', '--host', '192.0.2.10', '--user', 'golden-nobody', '--alias', 'golden-test', '--json'],
  () => ['connect', 'trust', '--target-file', F, '--fingerprint', FP, '--json'],
  () => ['connect', 'setup', '--target-file', F, '--json'],
  () => ['connect', 'test', '--target-file', F, '--json'],
  () => ['accept', 'check', '--peer-ip', '192.0.2.20', '--user', 'golden-nobody', '--json'],
  () => ['accept', 'serve', '--json'],
  () => ['accept', 'setup', '--peer-ip', '192.0.2.20', '--user', 'golden-nobody', '--public-key-file', P, '--json'],
  () => ['accept', 'export', '--peer-ip', '192.0.2.20', '--user', 'golden-nobody', '--local-ip', '192.0.2.10', '--alias', 'golden-test', '--out-file', path.join(temp, 'out-' + Date.now() + '.json'), '--json'],
  () => ['connect', 'restore', '--manifest', path.join(temp, 'no-such', 'manifest.json'), '--json'],
  () => ['connect', 'bogus', '--json'],
  () => ['connect', 'link', '--host', '192.0.2.10', '--json'],
];

const summary = (r) => ({
  code: r.code,
  top: r.json && { SchemaVersion: r.json.SchemaVersion, Role: r.json.Role, Action: r.json.Action, Executed: r.json.Executed, Success: r.json.Success },
  hasPlan: Boolean(r.json?.Rows?.some(row => row.State === 'PLAN')),
  firstFail: r.json ? firstFail(r.json)?.Stage ?? null : null,
});

COMMANDS.forEach((make, index) => {
  test(`差分 ${index + 1}`, () => {
    const args = make();
    const old = csharp(args), now = run(args, { env, timeout: 120000 });
    const a = summary(old), b = summary(now);
    results.push({ n: index + 1, args: args.map(x => (x.startsWith(temp) ? '{temp}' + x.slice(temp.length) : x)), csharp: a, next: b,
      csharpRows: old.json?.Rows, nextRows: now.json?.Rows });
    expect(old.json).not.toBeNull();
    expect(now.json).not.toBeNull();
    expect(b.code).toBe(a.code);
    expect(b.top).toEqual(a.top);
    if (a.hasPlan) expect(b.hasPlan).toBe(true);
    if (a.firstFail) expect(b.firstFail).toBe(a.firstFail);
  }, 180000);
});
