import { ensureE2EBinary } from '../binary.mjs';
import { test as base, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export { expect };

export const ALIASES = {
  ok: 'win-192-168-1-220',
  down: '办公室电脑',
  auth: '设计部三楼渲染主机-mac-studio',
  changed: '重装后的电脑',
  rawOpen: 'build-server',
  rawDown: 'offline-server',
};

const time = '2026-12-09T14:02:11+08:00';
const last = (success, firstFail) => ({ time, success, ...(firstFail ? { firstFail } : {}) });

export const HOSTS = [
  { alias: ALIASES.ok, ip: '192.0.2.10', port: 22, user: 'xiaoming', os: 'windows', managed: true, lastTest: last(true) },
  { alias: ALIASES.down, ip: '192.0.2.11', port: 22, user: 'xiaoming', os: 'windows', managed: true, lastTest: last(false, { Stage: 'TCP', Detail: '连接超时。' }) },
  { alias: ALIASES.auth, ip: '192.0.2.12', port: 22, user: 'design', os: 'macos', managed: true, lastTest: last(false, { Stage: '公钥认证', Detail: '对方不认钥匙了。' }) },
  { alias: ALIASES.changed, ip: '192.0.2.13', port: 22, user: 'xiaoming', os: 'windows', managed: true, lastTest: last(false, { Stage: '主机校验', Detail: '对方电脑的身份变了。' }) },
  { alias: ALIASES.rawOpen, ip: '192.0.2.14', port: 2222, user: 'ci', os: null, managed: false, lastTest: null },
  { alias: ALIASES.rawDown, ip: '192.0.2.15', port: 22, user: 'ci', os: null, managed: false, lastTest: null },
];

export const QUICK = [
  { alias: ALIASES.ok, mode: 'pubkey', state: 'ok' },
  { alias: ALIASES.down, mode: 'pubkey', state: 'unreachable', why: '连不上：可能关机或换了 IP' },
  { alias: ALIASES.auth, mode: 'pubkey', state: 'auth_failed', why: '对方不认钥匙了' },
  { alias: ALIASES.changed, mode: 'pubkey', state: 'hostkey_changed', why: '对方电脑的身份变了（可能重装过系统）' },
  { alias: ALIASES.rawOpen, mode: 'tcp', state: 'port_open' },
  { alias: ALIASES.rawDown, mode: 'tcp', state: 'unreachable', why: '连不上：可能关机或换了 IP' },
];

const DEFAULT_FP = {
  old: 'SHA256:q3Vb8w1mK0x9Yt2Lr7cZpN4eHs6aFjD5uGi8oQwE1kU',
  new: 'SHA256:Lk4n0Q8sZp2Wv5Rr1Yd7Ht3Gc6Bm9Xe2Ja0Uf8Ko5Ni',
};

const PACKAGE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const URL_LINE = /^http:\/\/127\.0\.0\.1:\d+\/#t=[A-Za-z0-9_-]+$/;

const row = (Stage, State, Detail) => ({ Stage, State, Detail });
const report = (action, executed, rows, meta = {}) => ({
  SchemaVersion: 2,
  Version: '0.3.0',
  Role: 'connect',
  Action: action,
  Machine: 'DEMO-PC',
  User: 'xiaoming',
  Time: time,
  Executed: executed,
  Success: !rows.some(r => r.State === 'FAIL'),
  Rows: rows,
  Meta: meta,
});
const successfulRows = [
  row('ssh -G', 'PASS', '配置有效'),
  row('TCP', 'PASS', '端口已通'),
  row('主机校验', 'PASS', '主机指纹一致'),
  row('公钥认证', 'PASS', '免密登录'),
  row('whoami', 'PASS', 'xiaoming'),
  row('hostname', 'PASS', 'DEMO-PC'),
];
const defaultTest = alias => {
  const host = HOSTS.find(h => h.alias === alias);
  if (host?.lastTest && !host.lastTest.success) {
    const failed = host.lastTest.firstFail;
    return report('test', true, [row('ssh -G', 'PASS', '配置有效'), row(failed.Stage, 'FAIL', failed.Detail)], { Alias: alias });
  }
  return report('test', true, successfulRows, { Alias: alias });
};
const key = (alias, action) => JSON.stringify([alias, action]);
const gate = () => {
  let release;
  const promise = new Promise(resolve => { release = resolve; });
  return { promise, release };
};
const defaultPlan = (alias, action) => report(action, false, [
  row('变更计划', 'PLAN', `${action} ${alias}`),
  row('变更计划', 'PLAN', '改之前备份 ~/.ssh/config'),
], { needsAdmin: false });
const clone = value => structuredClone(value);

function secretMatches(supplied, expected) {
  if (typeof supplied !== 'string') return false;
  const a = Buffer.from(supplied);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function spawnWebProcess(exe, env) {
  const child = spawn(exe, [], {
    cwd: PACKAGE,
    env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdoutBuf = '';
  let stderrBuf = '';
  let urlResolved = false;
  let resolveUrl;
  let rejectUrl;
  const urlPromise = new Promise((resolve, reject) => {
    resolveUrl = resolve;
    rejectUrl = reject;
  });
  const startupTimer = setTimeout(() => {
    if (!urlResolved) {
      rejectUrl(new Error(`Go 服务启动超时未输出回环 URL。\nstdout: ${stdoutBuf}\nstderr: ${stderrBuf}`));
    }
  }, 15_000);

  child.stdout.on('data', chunk => {
    stdoutBuf += chunk.toString('utf8');
    const lines = stdoutBuf.split(/\r?\n/);
    for (let i = 0; i < lines.length - 1; i++) {
      const line = lines[i].trim();
      if (!urlResolved && URL_LINE.test(line)) {
        urlResolved = true;
        clearTimeout(startupTimer);
        resolveUrl(line);
      }
    }
    stdoutBuf = lines.at(-1) ?? '';
  });
  child.stderr.on('data', chunk => {
    stderrBuf += chunk.toString('utf8');
  });

  const exitPromise = new Promise((resolve, reject) => {
    child.on('error', err => {
      clearTimeout(startupTimer);
      if (!urlResolved) rejectUrl(err);
      reject(err);
    });
    child.on('close', (code, signal) => {
      clearTimeout(startupTimer);
      if (!urlResolved) {
        const trailing = stdoutBuf.trim();
        if (URL_LINE.test(trailing)) {
          urlResolved = true;
          resolveUrl(trailing);
        } else {
          rejectUrl(new Error(`Go 服务退出（code=${code}, signal=${signal}）且未输出 URL。\nstdout: ${stdoutBuf}\nstderr: ${stderrBuf}`));
        }
      }
      resolve({ code, signal, stderr: stderrBuf });
    });
  });

  return {
    child,
    urlPromise,
    exitPromise,
    async stop() {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill();
      }
      await exitPromise;
    },
  };
}

export const test = base.extend({
  app: async ({}, use) => {
    const exe = ensureE2EBinary();
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sel-m2-e2e-'));
    const home = path.join(root, 'home');
    const data = path.join(root, 'data');
    await fs.mkdir(path.join(home, '.ssh'), { recursive: true });
    await fs.mkdir(data, { recursive: true });

    const calls = [], terminalCalls = [], clipboardCalls = [];
    let hosts = clone(HOSTS), quick = clone(QUICK), quickGate = null, testGate = null;
    const tests = new Map(), fingerprints = new Map(), plans = new Map(), applies = new Map();

    let revision = 0;
    const fake = {
      async getHosts() {
        return { hosts: clone(hosts), revision: ++revision };
      },
      async quickCheck() {
        const waiting = quickGate;
        if (waiting) await waiting.promise;
        for (const host of hosts) {
          host.result = quick.find(r => r.alias === host.alias);
          host.checkedAt = new Date().toISOString();
        }
        return { results: clone(quick.filter(r => hosts.some(h => h.alias === r.alias))) };
      },
      async testHost({ alias }) {
        const waiting = testGate;
        if (waiting) await waiting.promise;
        const report = clone(tests.get(alias) ?? defaultTest(alias));
        const host = hosts.find(h => h.alias === alias);
        if (host) {
          host.report = report;
          host.checkedAt = new Date().toISOString();
          const stage = report.Rows.find(row => row.State === 'FAIL')?.Stage;
          const state = { TCP: 'unreachable', 主机校验: 'hostkey_changed', 公钥认证: 'auth_failed' }[stage];
          host.result = { alias, state: state ?? (host.managed ? 'ok' : 'port_open') };
        }
        return report;
      },
      async changeHost({ alias, action, body }) {
        const map = body.apply ? applies : plans;
        const fallback = body.apply ? report(action, true, [row('执行', 'PASS', '操作已完成')]) : defaultPlan(alias, action);
        return clone(map.get(key(alias, action)) ?? fallback);
      },
      async getFingerprint({ alias }) {
        return clone(fingerprints.get(alias) ?? DEFAULT_FP);
      },
      async openTerminal({ alias }) {
        terminalCalls.push(`ssh ${alias}`);
        return { ok: true };
      },
      async writeClipboard({ text, purpose, formats }) {
        clipboardCalls.push({ text, purpose, formats });
        return { ok: true };
      },
      async getIdentity() {
        return { computer: 'DEMO-PC', user: 'xiaoming', ips: ['192.0.2.100'] };
      },
      async getPublicKey() {
        return { name: 'id_ed25519', publicKey: 'ssh-ed25519 TEST_ONLY xiaoming@DEMO-PC' };
      },
      async openSshFolder() {
        return { ok: true };
      },
    };

    const secret = randomBytes(32).toString('hex');
    const callbackServer = http.createServer(async (req, res) => {
      if (!secretMatches(req.headers['x-e2e-secret'], secret)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'forbidden' }));
        return;
      }
      if (req.method !== 'POST' || req.url !== '/adapter') {
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'not_found' }));
        return;
      }
      try {
        const payload = await readJsonBody(req);
        const handler = Object.hasOwn(fake, payload.op) ? fake[payload.op] : null;
        if (!handler) {
          res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: `unknown op: ${payload.op}` }));
          return;
        }
        calls.push(clone({ method: payload.method, path: payload.path, body: payload.body ?? {} }));
        const result = await handler(payload);
        const envelope = result && Number.isInteger(result.status) && Object.hasOwn(result, 'body')
          ? { status: result.status, payload: result.body }
          : { status: 200, payload: result };
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(envelope));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: String(err) }));
      }
    });

    await new Promise((resolve, reject) => {
      callbackServer.once('error', reject);
      callbackServer.listen(0, '127.0.0.1', resolve);
    });
    const callbackAddr = callbackServer.address();
    const childEnv = {
      ...process.env,
      SSH_EASY_LINK_HOME: home,
      SSH_EASY_LINK_DATA: data,
      SSH_EASY_LINK_NO_BROWSER: '1',
      SSH_EASY_LINK_E2E_URL: `http://127.0.0.1:${callbackAddr.port}/adapter`,
      SSH_EASY_LINK_E2E_SECRET: secret,
      NO_COLOR: '1',
    };

    let proc;
    try {
      proc = spawnWebProcess(exe, childEnv);
      const url = await proc.urlPromise;
      const parsed = new URL(url);
      const token = new URLSearchParams(parsed.hash.slice(1)).get('t');

      const app = {
        url,
        baseUrl: parsed.origin,
        token,
        calls,
        terminalCalls,
        clipboardCalls,
        open: page => page.goto(url),
        stop: async () => {
          quickGate?.release();
          testGate?.release();
          await proc.stop();
        },
        listenerAddress: async () => {
          const res = await fetch(`${parsed.origin}/api/instance`, {
            method: 'GET',
            headers: { 'X-Token': token },
          });
          if (!res.ok) throw new Error(`读取监听地址失败：HTTP ${res.status}`);
          const info = await res.json();
          return { address: info.address, port: info.port };
        },
        launchAgain: async () => {
          const second = spawnWebProcess(exe, childEnv);
          const secondUrl = await second.urlPromise;
          const exited = await second.exitPromise;
          if (exited.code !== 0) {
            throw new Error(`再次启动实例退出码异常：${exited.code}\n${exited.stderr}`);
          }
          return secondUrl;
        },
        waitForExit: () => proc.exitPromise,
        setHosts: h => { hosts = clone(h); },
        setQuick: (r, { hold = false } = {}) => {
          quickGate?.release();
          quick = clone(r.results ?? r);
          quickGate = hold ? gate() : null;
        },
        releaseQuick: () => {
          quickGate?.release();
          quickGate = null;
        },
        setTest: (alias, r, { hold = false } = {}) => {
          testGate?.release();
          tests.set(alias, clone(r));
          testGate = hold ? gate() : null;
        },
        releaseTest: () => {
          testGate?.release();
          testGate = null;
        },
        setFingerprint: (alias, value) => fingerprints.set(alias, clone(value)),
        setPlan: (alias, action, result) => plans.set(key(alias, action), clone(result)),
        setApply: (alias, action, result) => applies.set(key(alias, action), clone(result)),
      };
      await use(app);
    } finally {
      quickGate?.release();
      testGate?.release();
      if (proc) await proc.stop().catch(() => {});
      await new Promise(resolve => callbackServer.close(resolve));
      callbackServer.closeAllConnections?.();
      await fs.rm(root, { recursive: true, force: true });
    }
  },
});
