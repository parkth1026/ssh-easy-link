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

export const LOCAL_IP = '192.0.2.100';
export const TARGET_IP = '192.0.2.20';
export const TARGET_FP = 'SHA256:q3Vb8w1mK0x9Yt2Lr7cZpN4eHs6aFjD5uGi8oQwE1kU';
export const MARKER_PW = 'SelMarkerPw_9x7K2mQ4_NeverLeak';

export const ALIASES = {
  ok: 'win-192-0-2-220',
  auth: '设计部三楼渲染主机-mac-studio',
  raw: 'build-server',
};

const time = '2026-12-09T14:02:11+08:00';
const last = (success, firstFail) => ({ time, success, ...(firstFail ? { firstFail } : {}) });

export const HOSTS = [
  { alias: ALIASES.ok, ip: '192.0.2.220', port: 22, user: 'Administrator', os: 'windows', managed: true, lastTest: last(true) },
  { alias: ALIASES.auth, ip: '192.0.2.77', port: 22, user: 'design', os: 'macos', managed: true, lastTest: last(false, { Stage: '公钥认证', Detail: '对方电脑不认这台电脑的钥匙了。' }) },
  { alias: ALIASES.raw, ip: '192.0.2.50', port: 2222, user: 'ci', os: null, managed: false, lastTest: null },
];

export const QUICK = [
  { alias: ALIASES.ok, mode: 'pubkey', state: 'ok' },
  { alias: ALIASES.auth, mode: 'pubkey', state: 'auth_failed', why: '对方不认钥匙了' },
  { alias: ALIASES.raw, mode: 'tcp', state: 'port_open' },
];

const PACKAGE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const URL_LINE = /^http:\/\/127\.0\.0\.1:\d+\/#t=[A-Za-z0-9_-]+$/;

const FINAL_FORMATS = [
  'ExcludeClipboardContentFromMonitorProcessing',
  'CanIncludeInClipboardHistory=0',
  'CanUploadToCloudClipboard=0',
];
const BOOTSTRAP_FORMATS = [
  'CanIncludeInClipboardHistory=0',
  'CanUploadToCloudClipboard=0',
];

export const row = (Stage, State, Detail, Remedy) => ({
  Stage,
  State,
  Detail,
  ...(Remedy ? { Remedy } : {}),
});

export const report = (action, executed, rows, meta = {}) => ({
  SchemaVersion: 2,
  Version: '0.3.0',
  Role: 'connect',
  Action: action,
  Executed: executed,
  Success: rows.every(item => item.State !== 'FAIL'),
  Timestamp: time,
  Rows: rows,
  Meta: meta,
});

const clone = value => structuredClone(value);
const key = (alias, action) => JSON.stringify([alias, action]);

function gate() {
  let release;
  const promise = new Promise(resolve => {
    release = resolve;
  });
  return { promise, release };
}

function defaultBootstrap(targetOs, port) {
  if (targetOs === 'macos') {
    return { kind: 'manual', shell: 'macos' };
  }
  if (targetOs === 'linux') {
    const text = `sudo sh -c "systemctl enable --now ssh && echo port=${port} && hostname -I && whoami"`;
    return {
      kind: 'command',
      shell: 'linux',
      steps: [{ id: 'setup', label: '安装并开启 SSH', text, length: text.length }],
    };
  }
  const install = `powershell -nop -ep Bypass -c "Write-Host 'Install OpenSSH (fixture)'"`;
  const config = `powershell -nop -ep Bypass -c "sv p ${port};Write-Host ('【已就绪】地址: ${TARGET_IP} 账号: '+[Environment]::UserName) -f 10"`;
  return {
    kind: 'command',
    shell: 'windows',
    steps: [
      { id: 'install', label: '安装 OpenSSH', text: install, length: install.length },
      { id: 'config', label: '配置并开启 SSH', text: config, length: config.length },
    ],
  };
}

function defaultRepairPlan() {
  return report('repair', false, [
    row('变更计划', 'PLAN', '重新放入公钥并修复权限'),
    row('变更计划', 'PLAN', '免密复测通过后自动关回临时密码登录'),
  ], { needsAdmin: false });
}

function secretMatches(supplied, expected) {
  if (typeof supplied !== 'string' || supplied.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(supplied, 'utf8'), Buffer.from(expected, 'utf8'));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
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
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let stdoutBuf = '';
  let stderrBuf = '';
  let resolvedUrl = false;
  let resolveUrl;
  let rejectUrl;
  const urlPromise = new Promise((resolve, reject) => {
    resolveUrl = resolve;
    rejectUrl = reject;
  });

  const urlTimer = setTimeout(() => {
    if (!resolvedUrl) {
      resolvedUrl = true;
      rejectUrl(new Error(`等待 Go 服务输出回环地址超时。\nstdout:\n${stdoutBuf}\nstderr:\n${stderrBuf}`));
    }
  }, 15_000);

  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    stdoutBuf += chunk;
    if (!resolvedUrl) {
      for (const rawLine of stdoutBuf.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (URL_LINE.test(line)) {
          resolvedUrl = true;
          clearTimeout(urlTimer);
          resolveUrl(line);
          break;
        }
      }
    }
  });
  child.stderr.on('data', chunk => {
    stderrBuf += chunk;
  });

  const exitPromise = new Promise((resolve, reject) => {
    child.once('error', err => {
      clearTimeout(urlTimer);
      if (!resolvedUrl) {
        resolvedUrl = true;
        rejectUrl(err);
      }
      reject(err);
    });
    child.once('exit', (code, signal) => {
      clearTimeout(urlTimer);
      if (!resolvedUrl) {
        resolvedUrl = true;
        rejectUrl(new Error(`Go 服务提前退出 (code=${code}, signal=${signal})\nstdout:\n${stdoutBuf}\nstderr:\n${stderrBuf}`));
      }
      resolve({ code, signal, stdout: stdoutBuf, stderr: stderrBuf });
    });
  });

  return {
    child,
    urlPromise,
    exitPromise,
    output: () => `${stdoutBuf}\n${stderrBuf}`,
    async stop() {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill();
      }
      await exitPromise.catch(() => {});
    },
  };
}

export const test = base.extend({
  app: async ({}, use) => {
    const exe = ensureE2EBinary();
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sel-m3-e2e-'));
    const home = path.join(root, 'home');
    const data = path.join(root, 'data');
    await fs.mkdir(path.join(home, '.ssh'), { recursive: true });
    await fs.mkdir(data, { recursive: true });

    const calls = [];
    const probeCalls = [];
    const linkCalls = [];
    const cancelCalls = [];
    const repairCalls = [];
    const terminalCalls = [];
    const clipboardCalls = [];
    const remoteAudit = [];

    let hosts = clone(HOSTS);
    let quick = clone(QUICK);
    let probeHandler = async ({ ip }) => (
      ip === LOCAL_IP
        ? {
            status: 400,
            body: {
              error: {
                code: 'INVALID_FIELD',
                message: '这是本机地址，请填对方电脑的。',
                fields: { ip: '这是本机地址，请填对方电脑的。' },
              },
            },
          }
        : { ready: true, detectedOs: 'windows', hostKey: { fingerprint: TARGET_FP } }
    );
    let linkHandler = null;
    let linkGate = null;
    let linkInFlight = false;
    let linkCancelled = false;
    let clipboardBusyProcess = null;

    const plans = new Map();
    const applies = new Map();
    const bootstraps = new Map();

    const fake = {
      async getHosts() {
        return { hosts: clone(hosts) };
      },
      async quickCheck() {
        return { results: clone(quick.filter(item => hosts.some(host => host.alias === item.alias))) };
      },
      async testHost({ alias }) {
        const target = hosts.find(item => item.alias === alias);
        return report('test', true, [
          row('ssh -G', 'PASS', `${alias} -> ${target?.user ?? 'user'}@${target?.ip ?? TARGET_IP}:${target?.port ?? 22}`),
          row('TCP', 'PASS', `${target?.ip ?? TARGET_IP}:${target?.port ?? 22} 已连通`),
          row('主机校验', 'PASS', 'known_hosts 指纹一致'),
          row('公钥认证', 'PASS', '免密登录成功'),
          row('whoami', 'PASS', `${target?.user ?? 'user'} · REMOTE-NODE`),
        ]);
      },
      async getFingerprint() {
        return { old: TARGET_FP, new: TARGET_FP };
      },
      async openTerminal({ alias }) {
        terminalCalls.push(`ssh ${alias}`);
        return { ok: true };
      },
      async getIdentity() {
        return { computer: 'DEMO-PC', user: 'xiaoming', ips: [LOCAL_IP] };
      },
      async getPublicKey() {
        return { name: 'id_ed25519', publicKey: 'ssh-ed25519 TEST_ONLY xiaoming@DEMO-PC' };
      },
      async openSshFolder() {
        return { ok: true };
      },
      async getBootstrap({ body }) {
        const targetOs = String(body?.os ?? 'windows');
        const port = Number(body?.port ?? 22);
        const custom = bootstraps.get(targetOs);
        return clone(typeof custom === 'function' ? custom(port) : (custom ?? defaultBootstrap(targetOs, port)));
      },
      async probeReady({ body }) {
        const ip = String(body?.ip ?? '');
        const port = Number(body?.port ?? 22);
        probeCalls.push({ ip, port, at: Date.now() });
        if (ip === LOCAL_IP) {
          return {
            status: 400,
            body: {
              error: {
                code: 'INVALID_FIELD',
                message: '这是本机地址，请填对方电脑的。',
                fields: { ip: '这是本机地址，请填对方电脑的。' },
              },
            },
          };
        }
        return clone(await probeHandler({ ip, port, count: probeCalls.length }));
      },
      async writeClipboard(payload) {
        const body = payload.body ?? {};
        const purpose = payload.purpose || body.purpose;
        if (clipboardBusyProcess) {
          return {
            ok: false,
            process: clipboardBusyProcess,
            message: `剪贴板正被 ${clipboardBusyProcess} 占用，请手动复制下面命令。`,
          };
        }
        if (purpose === 'bootstrap') {
          if (Object.hasOwn(body, 'text')) {
            return {
              status: 400,
              body: { error: { code: 'INVALID_FIELD', message: '引导剪贴板由引擎自填命令，不接受外部文本。' } },
            };
          }
          const targetOs = String(body.os ?? 'windows');
          const port = Number(body.port ?? 22);
          const boot = await fake.getBootstrap({ body: { os: targetOs, port } });
          const steps = Array.isArray(boot.steps) ? boot.steps : [];
          const requestedStep = typeof body.step === 'string' ? body.step : '';
          const selected = requestedStep === '' ? steps[0] : steps.find(item => item.id === requestedStep);
          if (!selected) {
            return {
              status: 400,
              body: {
                error: {
                  code: 'INVALID_FIELD',
                  message: '未知的引导步骤。',
                  fields: { step: '未知的引导步骤。' },
                },
              },
            };
          }
          clipboardCalls.push({
            purpose: 'bootstrap',
            os: targetOs,
            port,
            step: selected.id,
            text: selected.text,
            formats: payload.formats?.length ? payload.formats : clone(BOOTSTRAP_FORMATS),
          });
          return { ok: true };
        }
        const finalText = payload.text ?? body.text ?? '';
        clipboardCalls.push({
          purpose: 'final',
          text: finalText,
          formats: payload.formats?.length ? payload.formats : clone(FINAL_FORMATS),
        });
        return { ok: true };
      },
      async pairLink({ body }) {
        if (linkInFlight) {
          return {
            status: 409,
            body: { error: { code: 'BUSY', message: '上一次配对还没结束。' } },
          };
        }
        linkCalls.push(clone(body));
        linkInFlight = true;
        linkCancelled = false;
        try {
          if (linkGate) {
            await linkGate.promise;
          }
          if (linkCancelled) {
            return report('link', false, [row('取消', 'FAIL', '已取消本次配对。')], { cancelled: true });
          }
          if (linkHandler) {
            const custom = clone(await linkHandler(clone(body)));
            return custom;
          }
          const alias = String(body.alias);
          const ip = String(body.ip);
          const port = Number(body.port ?? 22);
          const user = String(body.user);
          const targetOs = String(body.os ?? 'windows');

          remoteAudit.push({
            alias,
            ip,
            port,
            user,
            tempPasswordLoginClosed: true,
            sshdRestarted: true,
          });

          const meta = {
            alias,
            remoteHost: 'REMOTE-NODE',
            passwordLoginRestored: true,
            sshdRestarted: true,
            clipboard: clipboardBusyProcess ? 'busy' : 'written',
            ...(clipboardBusyProcess
              ? {
                  clipboardProcess: clipboardBusyProcess,
                  clipboardMessage: `剪贴板正被 ${clipboardBusyProcess} 占用，请手动复制下面命令。`,
                }
              : {}),
          };

          if (!clipboardBusyProcess) {
            clipboardCalls.push({
              purpose: 'final',
              text: `ssh ${alias}`,
              formats: clone(FINAL_FORMATS),
            });
          }

          const existingIdx = hosts.findIndex(item => item.alias === alias);
          const hostEntry = { alias, ip, port, user, os: targetOs, managed: true, lastTest: last(true) };
          if (existingIdx >= 0) hosts[existingIdx] = hostEntry;
          else hosts.unshift(hostEntry);

          const quickIdx = quick.findIndex(item => item.alias === alias);
          const quickEntry = { alias, mode: 'pubkey', state: 'ok' };
          if (quickIdx >= 0) quick[quickIdx] = quickEntry;
          else quick.unshift(quickEntry);

          return report('link', true, [
            row('TCP', 'PASS', `${ip}:${port}`),
            row('公钥放置', 'PASS', '已写入公钥并修复权限'),
            row('公钥认证', 'PASS', 'publickey'),
            row('whoami', 'PASS', `${user} · REMOTE-NODE`),
            row('hostname', 'PASS', 'REMOTE-NODE'),
            row('恢复密码登录', 'PASS', 'sshd 已重启'),
          ], meta);
        } finally {
          linkInFlight = false;
        }
      },
      async pairCancel() {
        cancelCalls.push({ at: Date.now() });
        linkCancelled = true;
        linkInFlight = false;
        linkGate?.release();
        linkGate = null;
        return { cancelled: true };
      },
      async changeHost({ alias, action, body }) {
        if (action === 'repair') {
          repairCalls.push({
            alias,
            apply: Boolean(body?.apply),
            hasPassword: typeof body?.password === 'string' && body.password.length > 0,
            bodyKeys: Object.keys(body ?? {}).sort(),
          });
        }
        const map = body?.apply ? applies : plans;
        const custom = map.get(key(alias, action));
        if (custom) {
          const next = clone(typeof custom === 'function' ? await custom(clone(body)) : custom);
          if (action === 'repair' && body?.apply && next.Success) {
            remoteAudit.push({ alias, tempPasswordLoginClosed: true, sshdRestarted: true });
            const idx = quick.findIndex(item => item.alias === alias);
            if (idx >= 0) quick[idx] = { alias, mode: 'pubkey', state: 'ok' };
            const host = hosts.find(item => item.alias === alias);
            if (host) host.lastTest = last(true);
          }
          return next;
        }
        if (action === 'repair' && !body?.apply) {
          return defaultRepairPlan();
        }
        if (action === 'repair' && body?.apply) {
          remoteAudit.push({ alias, tempPasswordLoginClosed: true, sshdRestarted: true });
          const idx = quick.findIndex(item => item.alias === alias);
          if (idx >= 0) quick[idx] = { alias, mode: 'pubkey', state: 'ok' };
          const host = hosts.find(item => item.alias === alias);
          if (host) host.lastTest = last(true);
          return report('repair', true, [
            row('TCP', 'PASS', '已连通'),
            row('公钥放置', 'PASS', '已重新放入公钥并修复权限'),
            row('公钥认证', 'PASS', 'publickey'),
            row('恢复密码登录', 'PASS', 'sshd 已重启'),
          ], { alias, passwordLoginRestored: true, sshdRestarted: true });
        }
        return body?.apply
          ? report(action, true, [row('执行', 'PASS', '操作已完成')])
          : report(action, false, [row('变更计划', 'PLAN', `${alias}: ${action}`)], { needsAdmin: false });
      },
    };

    const secret = randomBytes(32).toString('hex');
    const serializedResponses = [];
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
        calls.push(clone({ op: payload.op, method: payload.method, path: payload.path, body: payload.body ?? {} }));
        const result = await handler(payload);
        const envelope = result && Number.isInteger(result.status) && Object.hasOwn(result, 'body')
          ? { status: result.status, payload: result.body }
          : { status: 200, payload: result };
        const encoded = JSON.stringify(envelope);
        serializedResponses.push(encoded);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(encoded);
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
        probeCalls,
        linkCalls,
        cancelCalls,
        repairCalls,
        terminalCalls,
        clipboardCalls,
        remoteAudit,
        open: page => page.goto(url),
        setHosts: next => {
          hosts = clone(next);
        },
        setQuick: next => {
          quick = clone(next);
        },
        setBootstrap: (targetOs, value) => {
          bootstraps.set(targetOs, value);
        },
        setProbe: next => {
          probeHandler = typeof next === 'function' ? next : () => next;
        },
        setProbeSequence: items => {
          let idx = 0;
          probeHandler = () => {
            const picked = items[Math.min(idx, items.length - 1)];
            idx += 1;
            return picked;
          };
        },
        setLinkResult: next => {
          linkHandler = typeof next === 'function' ? next : () => next;
        },
        holdLink: () => {
          linkGate?.release();
          linkGate = gate();
        },
        releaseLink: () => {
          linkGate?.release();
          linkGate = null;
        },
        setClipboardBusy: processName => {
          clipboardBusyProcess = processName;
        },
        setPlan: (alias, action, value) => {
          plans.set(key(alias, action), value);
        },
        setApply: (alias, action, value) => {
          applies.set(key(alias, action), value);
        },
        assertZeroMarkerLeak: async page => {
          for (const raw of serializedResponses) {
            expect(raw).not.toContain(MARKER_PW);
          }
          expect(proc.output()).not.toContain(MARKER_PW);
          for (const entry of clipboardCalls) {
            expect(entry.text ?? '').not.toContain(MARKER_PW);
          }
          if (page) {
            const html = await page.content();
            expect(html).not.toContain(MARKER_PW);
          }
        },
      };

      await use(app);
    } finally {
      linkGate?.release();
      if (proc) await proc.stop().catch(() => {});
      await new Promise(resolve => callbackServer.close(resolve));
      callbackServer.closeAllConnections?.();
      await fs.rm(root, { recursive: true, force: true });
    }
  },
});
