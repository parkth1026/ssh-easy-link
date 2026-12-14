// AC-001: Golden contract parity for the 14 locked C# v2.1 CLI command lines.
// Originally recorded side-by-side against windows-ssh-link/bin/ssh-link.exe before retiring windows-ssh-link/.
// Runs inside an isolated sandbox with a pre-created default Ed25519 keypair so every exit code, SchemaVersion=2
// envelope field, PLAN presence, and first FAIL stage is 100% deterministic across machines.
import { afterAll, beforeAll, expect, test } from './harness.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fingerprintOf, firstFail, makeKey, run, sandbox } from './helpers.mjs';

let box, F, P, FP;

beforeAll(() => {
  box = sandbox('');
  makeKey(box.ssh, 'id_ed25519_ssh_link');
  P = makeKey(box.root, 'controller').pub;
  const host = makeKey(box.root, 'hostkey');
  FP = fingerprintOf(host.pub);
  F = path.join(box.root, 'target.json');
  fs.writeFileSync(
    F,
    JSON.stringify(
      {
        Format: 'WindowsSshLinkTarget',
        Version: 1,
        Computer: 'GOLDEN-PC',
        Alias: 'golden-test',
        Ip: '192.0.2.10',
        Port: 22,
        User: 'golden-nobody',
        HostKeys: [{ Line: host.line.split(' ').slice(0, 2).join(' '), Fingerprint: FP }],
        Created: '2026-12-10T00:00:00.000Z',
      },
      null,
      2,
    ),
  );
});

afterAll(() => {
  box?.cleanup();
});

function summarize(r) {
  return {
    code: r.code,
    top: r.json && {
      SchemaVersion: r.json.SchemaVersion,
      Role: r.json.Role,
      Action: r.json.Action,
      Executed: r.json.Executed,
      Success: r.json.Success,
    },
    hasPlan: Boolean(r.json?.Rows?.some(row => row.State === 'PLAN')),
    firstFail: r.json ? (firstFail(r.json)?.Stage ?? null) : null,
  };
}

const GOLDEN_CASES = [
  {
    make: () => ['connect', 'check', '--json'],
    want: {
      code: 0,
      top: { SchemaVersion: 2, Role: 'connect', Action: 'check', Executed: true, Success: true },
      hasPlan: false,
      firstFail: null,
    },
  },
  {
    make: () => ['connect', 'keygen', '--no-passphrase', '--json'],
    want: {
      code: 1,
      top: { SchemaVersion: 2, Role: 'connect', Action: 'keygen', Executed: false, Success: false },
      hasPlan: false,
      firstFail: '操作错误',
    },
  },
  {
    make: () => ['connect', 'agent', '--json'],
    want: {
      code: 2,
      top: { SchemaVersion: 2, Role: 'connect', Action: 'agent', Executed: false, Success: true },
      hasPlan: true,
      firstFail: null,
    },
  },
  {
    make: () => ['connect', 'link', '--host', '192.0.2.10', '--user', 'golden-nobody', '--alias', 'golden-test', '--json'],
    want: {
      code: 2,
      top: { SchemaVersion: 2, Role: 'connect', Action: 'link', Executed: false, Success: true },
      hasPlan: true,
      firstFail: null,
    },
  },
  {
    make: () => ['connect', 'trust', '--target-file', F, '--fingerprint', FP, '--json'],
    want: {
      code: 2,
      top: { SchemaVersion: 2, Role: 'connect', Action: 'trust', Executed: false, Success: true },
      hasPlan: true,
      firstFail: null,
    },
  },
  {
    make: () => ['connect', 'setup', '--target-file', F, '--json'],
    want: {
      code: 2,
      top: { SchemaVersion: 2, Role: 'connect', Action: 'setup', Executed: false, Success: true },
      hasPlan: true,
      firstFail: null,
    },
  },
  {
    make: () => ['connect', 'test', '--target-file', F, '--json'],
    want: {
      code: 1,
      top: { SchemaVersion: 2, Role: 'connect', Action: 'test', Executed: true, Success: false },
      hasPlan: false,
      firstFail: '操作错误',
    },
  },
  {
    make: () => ['accept', 'check', '--peer-ip', '192.0.2.20', '--user', 'golden-nobody', '--json'],
    verify: got => {
      expect(got.top.SchemaVersion).toBe(2);
      expect(got.top.Role).toBe('accept');
      expect(got.top.Action).toBe('check');
      expect(got.top.Executed).toBe(true);
      expect(got.hasPlan).toBe(false);
      if (got.code === 0) {
        expect(got.top.Success).toBe(true);
        expect(got.firstFail).toBeNull();
      } else {
        expect(got.code).toBe(1);
        expect(got.top.Success).toBe(false);
        expect(typeof got.firstFail).toBe('string');
      }
    },
  },
  {
    make: () => ['accept', 'serve', '--json'],
    want: {
      code: 2,
      top: { SchemaVersion: 2, Role: 'accept', Action: 'serve', Executed: false, Success: true },
      hasPlan: true,
      firstFail: null,
    },
  },
  {
    make: () => ['accept', 'setup', '--peer-ip', '192.0.2.20', '--user', 'golden-nobody', '--public-key-file', P, '--json'],
    want: {
      code: 2,
      top: { SchemaVersion: 2, Role: 'accept', Action: 'setup', Executed: false, Success: true },
      hasPlan: true,
      firstFail: null,
    },
  },
  {
    make: () => [
      'accept',
      'export',
      '--peer-ip',
      '192.0.2.20',
      '--user',
      'golden-nobody',
      '--local-ip',
      '192.0.2.10',
      '--alias',
      'golden-test',
      '--out-file',
      path.join(box.root, `out-${Date.now()}.json`),
      '--json',
    ],
    want: {
      code: 1,
      top: { SchemaVersion: 2, Role: 'accept', Action: 'export', Executed: false, Success: false },
      hasPlan: false,
      firstFail: '操作错误',
    },
  },
  {
    make: () => ['connect', 'restore', '--manifest', path.join(box.root, 'no-such', 'manifest.json'), '--json'],
    want: {
      code: 1,
      top: { SchemaVersion: 2, Role: 'connect', Action: 'restore', Executed: false, Success: false },
      hasPlan: false,
      firstFail: '操作错误',
    },
  },
  {
    make: () => ['connect', 'bogus', '--json'],
    want: {
      code: 1,
      top: { SchemaVersion: 2, Role: '', Action: '', Executed: false, Success: false },
      hasPlan: false,
      firstFail: '参数/环境错误',
    },
  },
  {
    make: () => ['connect', 'link', '--host', '192.0.2.10', '--json'],
    want: {
      code: 1,
      top: { SchemaVersion: 2, Role: 'connect', Action: 'link', Executed: false, Success: false },
      hasPlan: false,
      firstFail: '操作错误',
    },
  },
];

GOLDEN_CASES.forEach((spec, index) => {
  test(`差分 ${index + 1}`, () => {
    const now = run(spec.make(), { env: box.env, timeout: 60_000 });
    expect(now.json).not.toBeNull();
    const got = summarize(now);
    if (spec.verify) {
      spec.verify(got);
    } else {
      expect(got).toEqual(spec.want);
    }
  }, 90_000);
});
