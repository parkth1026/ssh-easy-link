import { test as base, expect } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export { expect };

export const PRIMARY_IP = '192.0.2.27';
export const SECONDARY_IP = '198.51.100.14';
export const MAC_IP = '192.0.2.77';

export const KEY_PAIR = {
  comment: 'xiaoming@LAPTOP-2',
  source: 'pair',
  added: '2026-12-08',
  fingerprint: 'SHA256:Xb2kL9pQ1mR4vT7+Y0zN3/F6hJ8sD5gA2uE4iO9QwM',
  file: 'administrators_authorized_keys',
};

export const KEY_MANUAL = {
  comment: 'ci@build-server',
  source: 'manual',
  added: '2026-11-20',
  fingerprint: 'SHA256:p0LmN3vB6cX9zK2jH5gF8dS1aQ4wE7rT0yU3iO6hT1c',
  file: 'administrators_authorized_keys',
};

export const SAMPLE_NEW_PUBKEY =
  'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAILM7K2p9xQ4wV8rT1yU3iO6pA5sD8fG2hJ4kL7zX9cV1 dev@WORKSTATION';
export const SAMPLE_FILE_PUBKEY =
  'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIB9mN4qW7eR2tY5uI8oP1aS3dF6gH9jK2lZ5xC8vB1nM ops@JUMP-BOX';

export const DEFAULT_LOCAL = {
  platform: 'windows',
  computer: 'DEMO-PC',
  user: 'xiaoming',
  ips: [
    { addr: PRIMARY_IP, label: '局域网 · 推荐', preferred: true },
    { addr: SECONDARY_IP, label: 'VPN / 虚拟网卡', preferred: false },
  ],
  service: {
    installed: true,
    running: true,
    autostart: true,
    port: 22,
  },
  passwordLogin: true,
  peers: [],
  keys: [KEY_PAIR, KEY_MANUAL],
};

export const DEFAULT_BACKUPS = [
  {
    id: '20261209-140102',
    time: '2026-12-09T14:01:02+08:00',
    what: '配对「win-192-0-2-220」',
    format: 2,
    files: ['~/.ssh/config', '~/.ssh/known_hosts'],
    restorable: true,
  },
  {
    id: '20261208-102200',
    time: '2026-12-08T10:22:00+08:00',
    what: '关闭本机密码登录',
    format: 2,
    files: ['sshd_config'],
    restorable: true,
  },
  {
    id: '20261130-180511',
    time: '2026-11-30T18:05:11+08:00',
    what: null,
    format: 1,
    files: ['sshd_config'],
    restorable: false,
  },
];

const TIMESTAMP = '2026-12-09T14:02:11+08:00';
const PACKAGE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const E2E_EXE = path.join(
  PACKAGE,
  'dist',
  process.platform === 'win32' ? 'ssh-easy-link-e2etest.exe' : 'ssh-easy-link-e2etest',
);
const URL_LINE = /^http:\/\/127\.0\.0\.1:\d+\/#t=[A-Za-z0-9_-]+$/;

const FINAL_FORMATS = [
  'ExcludeClipboardContentFromMonitorProcessing',
  'CanIncludeInClipboardHistory=0',
  'CanUploadToCloudClipboard=0',
];

let builtOnce = false;

function ensureE2EBinary() {
  if (!builtOnce || !existsSync(E2E_EXE)) {
    execFileSync(process.execPath, [path.join(PACKAGE, 'scripts', 'build.mjs'), '--e2etest'], {
      cwd: PACKAGE,
      stdio: 'pipe',
      windowsHide: true,
    });
    builtOnce = true;
  }
  return E2E_EXE;
}

export const row = (Stage, State, Detail, Remedy) => ({
  Stage,
  State,
  Detail,
  ...(Remedy ? { Remedy } : {}),
});

export const report = (action, executed, rows, meta = {}, extra = {}) => ({
  SchemaVersion: 2,
  Version: '3.0.0',
  Role: action === 'restore' ? 'restore' : 'accept',
  Action: action,
  Machine: 'DEMO-PC',
  User: 'xiaoming',
  Timestamp: TIMESTAMP,
  Executed: executed,
  Success: rows.every(item => item.State !== 'FAIL'),
  Rows: rows,
  Meta: meta,
  ...extra,
});

export const uacCancelledReport = action =>
  report(
    action,
    false,
    [row('提权', 'FAIL', '你取消了管理员确认，什么都没有改。')],
    { needsAdmin: true, cancelled: true },
  );

const clone = value => structuredClone(value);

function isValidIPv4(ip) {
  if (typeof ip !== 'string') return false;
  const parts = ip.trim().split('.');
  if (parts.length !== 4) return false;
  return parts.every(part => /^\d{1,3}$/.test(part) && Number(part) >= 0 && Number(part) <= 255);
}

function parseOpenSshPublicKey(line) {
  if (typeof line !== 'string') return null;
  const trimmed = line.trim();
  if (!trimmed || /[\r\n]/.test(trimmed)) return null;
  const parts = trimmed.split(/\s+/);
  if (parts.length < 2) return null;
  const [algo, b64, ...rest] = parts;
  if (!/^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com)$/.test(algo)) {
    return null;
  }
  if (!/^[A-Za-z0-9+/]+=*$/.test(b64) || b64.length < 16) {
    return null;
  }
  const digest = createHash('sha256').update(Buffer.from(b64, 'base64')).digest('base64').replace(/=+$/, '');
  return {
    comment: rest.join(' ') || algo,
    fingerprint: `SHA256:${digest}`,
  };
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

  let output = '';
  let resolvedUrl = false;
  let resolveUrl;
  let rejectUrl;
  const urlPromise = new Promise((resolve, reject) => {
    resolveUrl = resolve;
    rejectUrl = reject;
  });

  const timer = setTimeout(() => {
    if (!resolvedUrl) {
      rejectUrl(new Error(`Timed out waiting for web server URL.\nOutput:\n${output}`));
    }
  }, 15_000);

  const onChunk = chunk => {
    output += chunk.toString('utf8');
    if (resolvedUrl) return;
    for (const rawLine of output.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (URL_LINE.test(line)) {
        resolvedUrl = true;
        clearTimeout(timer);
        resolveUrl(line);
        return;
      }
    }
  };

  child.stdout.on('data', onChunk);
  child.stderr.on('data', onChunk);

  const exitPromise = new Promise(resolve => {
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      if (!resolvedUrl) {
        rejectUrl(new Error(`Web server exited early (${code ?? signal}).\nOutput:\n${output}`));
      }
      resolve({ code, signal });
    });
  });

  return {
    urlPromise,
    output: () => output,
    async stop() {
      if (child.exitCode === null && !child.killed) {
        child.kill();
      }
      await exitPromise.catch(() => {});
    },
  };
}

export async function blockExternalRequests(page, app) {
  const attemptedExternalOrigins = [];
  const isExternal = url => /^https?:\/\//.test(url) && new URL(url).origin !== app.baseUrl;
  await page.context().route('**/*', route => {
    if (isExternal(route.request().url())) return route.abort('internetdisconnected');
    return route.continue();
  });
  page.on('request', req => {
    if (isExternal(req.url())) attemptedExternalOrigins.push(new URL(req.url()).origin);
  });
  return attemptedExternalOrigins;
}

export async function assertNoHorizontalScroll(page) {
  const overflow = await page.evaluate(() => {
    const roots = new Set([
      document.documentElement,
      document.body,
      ...document.querySelectorAll('main, aside, dialog[open]'),
    ]);
    for (const el of document.querySelectorAll('*')) {
      if (['auto', 'scroll'].includes(getComputedStyle(el).overflowX)) roots.add(el);
    }
    return [...roots]
      .filter(el => el.getClientRects().length && el.scrollWidth > el.clientWidth + 1)
      .map(el => ({
        tag: el.tagName.toLowerCase(),
        className: String(el.className),
        excess: el.scrollWidth - el.clientWidth,
      }));
  });
  expect(overflow).toEqual([]);
}

export const test = base.extend({
  app: async ({}, use) => {
    const exe = ensureE2EBinary();
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sel-m4-e2e-'));
    const home = path.join(root, 'home');
    const data = path.join(root, 'data');
    await fs.mkdir(path.join(home, '.ssh'), { recursive: true });
    await fs.mkdir(data, { recursive: true });

    const calls = [];
    const clipboardCalls = [];
    const systemSettingsCalls = [];
    const restoreCalls = [];

    let hosts = [];
    let quick = [];
    let localState = clone(DEFAULT_LOCAL);
    let backups = clone(DEFAULT_BACKUPS);
    let localCheckHandler = () =>
      report('check', true, [
        row('SSH 服务', 'PASS', `sshd · ${localState.service.autostart ? '自动启动' : '手动启动'}`),
        row('端口监听', 'PASS', `TCP ${localState.service.port}`),
        row('防火墙规则', 'PASS', `WindowsSshLink-Any-${localState.service.port}`),
        row('钥匙文件权限', 'PASS', 'administrators_authorized_keys'),
      ]);

    const routeOverrides = new Map();
    const overrideKey = (method, routePath, phase = 'any') => `${method.toUpperCase()} ${routePath} [${phase}]`;

    function findOverride(method, decodedPath, body) {
      const phase = typeof body?.apply === 'boolean' ? (body.apply ? 'apply' : 'plan') : 'any';
      for (const candidate of [
        overrideKey(method, decodedPath, phase),
        overrideKey(method, decodedPath, 'any'),
      ]) {
        if (routeOverrides.has(candidate)) {
          return routeOverrides.get(candidate);
        }
      }
      return null;
    }

    function decodeRoutePath(rawPath) {
      if (rawPath.startsWith('/api/local/keys/')) {
        const rawFp = rawPath.slice('/api/local/keys/'.length);
        return `/api/local/keys/${decodeURIComponent(rawFp)}`;
      }
      if (rawPath.startsWith('/api/backups/') && rawPath.endsWith('/restore')) {
        const rawId = rawPath.slice('/api/backups/'.length, -'/restore'.length);
        return `/api/backups/${decodeURIComponent(rawId)}/restore`;
      }
      try {
        return decodeURIComponent(rawPath);
      } catch {
        return rawPath;
      }
    }

    async function dispatchRoute(payload) {
      const method = String(payload.method ?? 'GET').toUpperCase();
      const rawPath = String(payload.path ?? '');
      const body = payload.body ?? {};
      const decodedPath = decodeRoutePath(rawPath);

      const custom = findOverride(method, decodedPath, body);
      if (custom) {
        return clone(
          typeof custom === 'function'
            ? await custom({ method, path: decodedPath, body: clone(body), payload })
            : custom,
        );
      }

      if (method === 'GET' && decodedPath === '/api/hosts') {
        return { hosts: clone(hosts) };
      }
      if (method === 'POST' && decodedPath === '/api/hosts/quick-check') {
        return { results: clone(quick) };
      }
      if (method === 'GET' && decodedPath === '/api/me') {
        return {
          computer: localState.computer,
          user: localState.user,
          ips: localState.ips.map(item => item.addr),
        };
      }
      if (method === 'GET' && decodedPath === '/api/me/key') {
        return { name: 'id_ed25519', publicKey: `ssh-ed25519 TEST_ONLY ${localState.user}@${localState.computer}` };
      }
      if (method === 'POST' && decodedPath === '/api/clipboard') {
        const finalText = payload.text ?? body.text ?? '';
        clipboardCalls.push({
          purpose: payload.purpose || body.purpose || 'final',
          text: finalText,
          formats: payload.formats?.length ? payload.formats : clone(FINAL_FORMATS),
        });
        return { ok: true };
      }

      if (method === 'GET' && decodedPath === '/api/local') {
        return clone(localState);
      }
      if (method === 'POST' && decodedPath === '/api/local/check') {
        return clone(await localCheckHandler());
      }
      if (method === 'POST' && decodedPath === '/api/local/system-settings') {
        systemSettingsCalls.push({ at: Date.now() });
        return { ok: true };
      }

      if (method === 'POST' && decodedPath === '/api/local/service') {
        if (typeof body.enabled !== 'boolean' || typeof body.apply !== 'boolean') {
          return {
            status: 400,
            body: { error: { code: 'INVALID_FIELD', message: '请求字段不正确。' } },
          };
        }
        const action = body.enabled ? 'serve' : 'stop';
        const port = localState.service.port ?? 22;
        if (!body.apply) {
          const steps = body.enabled
            ? [
                `启用并启动本机 SSH 服务（端口 ${port}）`,
                `防火墙放行规则 WindowsSshLink-Any-${port}`,
              ]
            : ['停止本机 SSH 服务（sshd）'];
          return report(
            action,
            false,
            steps.map(step => row('变更计划', 'PLAN', step)),
            { needsAdmin: true },
          );
        }
        localState = {
          ...localState,
          service: {
            ...localState.service,
            installed: true,
            running: body.enabled,
          },
        };
        return report(
          action,
          true,
          [row('SSH 服务', 'PASS', body.enabled ? 'SSH 服务已开启' : 'SSH 服务已停止')],
          { needsAdmin: true },
        );
      }

      if (method === 'POST' && decodedPath === '/api/local/autostart') {
        if (typeof body.enabled !== 'boolean' || typeof body.apply !== 'boolean') {
          return {
            status: 400,
            body: { error: { code: 'INVALID_FIELD', message: '请求字段不正确。' } },
          };
        }
        if (!body.apply) {
          return report(
            'autostart',
            false,
            [
              row(
                '变更计划',
                'PLAN',
                body.enabled
                  ? '将 SSH 服务设为开机自动启动'
                  : '将 SSH 服务改为手动启动（重启后不自动开启）',
              ),
            ],
            { needsAdmin: true },
          );
        }
        localState = {
          ...localState,
          service: {
            ...localState.service,
            autostart: body.enabled,
          },
        };
        return report(
          'autostart',
          true,
          [row('开机自启', 'PASS', body.enabled ? '已设为开机自动启动' : '已关闭开机自动启动')],
          { needsAdmin: true },
        );
      }

      if (method === 'POST' && decodedPath === '/api/local/password-login') {
        if (typeof body.enabled !== 'boolean' || typeof body.apply !== 'boolean') {
          return {
            status: 400,
            body: { error: { code: 'INVALID_FIELD', message: '请求字段不正确。' } },
          };
        }
        if (!body.enabled && localState.keys.length === 0) {
          return report(
            'password-login',
            false,
            [row('预检', 'FAIL', '目前没有免密钥匙，关闭密码登录后任何电脑都无法连入本机。')],
            { needsAdmin: true, reason: 'NO_AUTHORIZED_KEYS' },
          );
        }
        if (!body.apply) {
          const directive = body.enabled ? 'PasswordAuthentication yes' : 'PasswordAuthentication no';
          return report(
            'password-login',
            false,
            [
              row('变更计划', 'PLAN', `sshd_config：${directive}（先自动备份）`),
              row('变更计划', 'PLAN', '重启 SSH 服务并自检'),
            ],
            { needsAdmin: true },
          );
        }
        localState = {
          ...localState,
          passwordLogin: body.enabled,
        };
        return report(
          'password-login',
          true,
          [row('密码登录', 'PASS', body.enabled ? '已开启本机密码登录' : '已关闭本机密码登录')],
          { needsAdmin: true },
          { Backup: '20261211-190000' },
        );
      }

      if (method === 'POST' && decodedPath === '/api/local/peers') {
        if (!Array.isArray(body.peers) || typeof body.apply !== 'boolean') {
          return {
            status: 400,
            body: { error: { code: 'INVALID_FIELD', message: '请求字段不正确。', fields: { peers: '请输入有效的 IPv4 地址。' } } },
          };
        }
        const cleaned = body.peers.map(item => String(item).trim()).filter(Boolean);
        if (cleaned.some(ip => !isValidIPv4(ip))) {
          return {
            status: 400,
            body: {
              error: {
                code: 'INVALID_FIELD',
                message: '请输入有效的 IPv4 地址（逗号分隔）。',
                fields: { peers: '请输入有效的 IPv4 地址（逗号分隔）。' },
              },
            },
          };
        }
        const port = localState.service.port ?? 22;
        if (!body.apply) {
          return report(
            'firewall',
            false,
            [
              row(
                '变更计划',
                'PLAN',
                `更新防火墙规则 WindowsSshLink-Any-${port}（${cleaned.length === 0 ? '同网络任何电脑' : `仅允许 ${cleaned.join(', ')}`}）`,
              ),
            ],
            { needsAdmin: true },
          );
        }
        localState = {
          ...localState,
          peers: cleaned,
        };
        return report(
          'firewall',
          true,
          [row('防火墙规则', 'PASS', `已更新 WindowsSshLink-Any-${port}`)],
          { needsAdmin: true },
        );
      }

      if (method === 'POST' && decodedPath === '/api/local/port') {
        const port = typeof body.port === 'number' && Number.isInteger(body.port) ? body.port : NaN;
        if (typeof body.apply !== 'boolean' || Number.isNaN(port) || port < 1 || port > 65535) {
          return {
            status: 400,
            body: {
              error: {
                code: 'INVALID_FIELD',
                message: '端口范围 1–65535。',
                fields: { port: '端口范围 1–65535。' },
              },
            },
          };
        }
        if (!body.apply) {
          return report(
            'port',
            false,
            [
              row('变更计划', 'PLAN', `sshd_config：Port ${port}（先自动备份）`),
              row('变更计划', 'PLAN', `新建防火墙规则 WindowsSshLink-Any-${port}`),
              row('变更计划', 'PLAN', '重启 SSH 并自检（已配对设备需同步改端口）'),
            ],
            { needsAdmin: true },
          );
        }
        localState = {
          ...localState,
          service: {
            ...localState.service,
            port,
          },
        };
        return report(
          'port',
          true,
          [row('端口', 'PASS', `已切换到端口 ${port}`)],
          { needsAdmin: true },
          { Backup: '20261211-190100' },
        );
      }

      if (method === 'POST' && decodedPath === '/api/local/keys') {
        if (typeof body.publicKey !== 'string' || typeof body.apply !== 'boolean') {
          return {
            status: 400,
            body: {
              error: {
                code: 'INVALID_FIELD',
                message: '请输入有效的 OpenSSH 公钥（一整行）。',
                fields: { publicKey: '请输入有效的 OpenSSH 公钥（一整行）。' },
              },
            },
          };
        }
        const parsedKey = parseOpenSshPublicKey(body.publicKey);
        if (!parsedKey) {
          return {
            status: 400,
            body: {
              error: {
                code: 'INVALID_FIELD',
                message: '请输入有效的 OpenSSH 公钥（一整行）。',
                fields: { publicKey: '请输入有效的 OpenSSH 公钥（一整行）。' },
              },
            },
          };
        }
        if (!body.apply) {
          return report(
            'setup',
            false,
            [row('变更计划', 'PLAN', '追加到 administrators_authorized_keys 并修权限（先备份）')],
            { needsAdmin: true },
          );
        }
        if (!localState.keys.some(item => item.fingerprint === parsedKey.fingerprint)) {
          localState = {
            ...localState,
            keys: [
              ...localState.keys,
              {
                comment: parsedKey.comment,
                source: 'manual',
                added: '2026-12-11',
                fingerprint: parsedKey.fingerprint,
                file: 'administrators_authorized_keys',
              },
            ],
          };
        }
        return report(
          'setup',
          true,
          [row('授权钥匙', 'PASS', `已添加 ${parsedKey.comment} 并修复 SYSTEM / Administrators 权限`)],
          { needsAdmin: true, fingerprint: parsedKey.fingerprint },
          { Backup: '20261211-190200' },
        );
      }

      if (method === 'DELETE' && decodedPath.startsWith('/api/local/keys/')) {
        const fingerprint = decodedPath.slice('/api/local/keys/'.length);
        if (typeof body.apply !== 'boolean' || !fingerprint) {
          return {
            status: 400,
            body: { error: { code: 'INVALID_FIELD', message: '请求字段不正确。' } },
          };
        }
        const existing = localState.keys.find(item => item.fingerprint === fingerprint);
        if (!existing) {
          return {
            status: 404,
            body: { error: { code: 'NOT_FOUND', message: '找不到这把授权钥匙。' } },
          };
        }
        if (!body.apply) {
          return report(
            'revoke',
            false,
            [row('变更计划', 'PLAN', `从 ${existing.file} 删除并修权限（先备份）`)],
            { needsAdmin: true },
          );
        }
        localState = {
          ...localState,
          keys: localState.keys.filter(item => item.fingerprint !== fingerprint),
        };
        return report(
          'revoke',
          true,
          [row('授权钥匙', 'PASS', `已删除 ${existing.comment} 并修复权限`)],
          { needsAdmin: true },
          { Backup: '20261211-190300' },
        );
      }

      if (method === 'GET' && decodedPath === '/api/backups') {
        return { backups: clone(backups) };
      }

      if (method === 'POST' && decodedPath.startsWith('/api/backups/') && decodedPath.endsWith('/restore')) {
        const id = decodedPath.slice('/api/backups/'.length, -'/restore'.length);
        if (typeof body.apply !== 'boolean' || !id) {
          return {
            status: 400,
            body: { error: { code: 'INVALID_FIELD', message: '请求字段不正确。' } },
          };
        }
        const target = backups.find(item => item.id === id);
        if (!target) {
          return {
            status: 404,
            body: { error: { code: 'NOT_FOUND', message: '找不到这份备份。' } },
          };
        }
        if (!target.restorable || target.format !== 2) {
          return report(
            'restore',
            false,
            [row('恢复', 'FAIL', '旧版 v1 备份只能查看，不支持自动恢复。')],
            { needsAdmin: false },
          );
        }
        const needsAdmin = target.files.some(file => !file.startsWith('~/'));
        if (!body.apply) {
          return report(
            'restore',
            false,
            target.files.map(file => row('变更计划', 'PLAN', file)),
            { needsAdmin },
          );
        }
        restoreCalls.push({ id, files: clone(target.files) });
        return report(
          'restore',
          true,
          [row('恢复', 'PASS', '文件与权限已恢复；恢复前状态已另存备份。')],
          { needsAdmin },
          { Backup: '20261211-190400' },
        );
      }

      return null;
    }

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
        const method = String(payload.method ?? 'GET').toUpperCase();
        const rawPath = String(payload.path ?? '');
        const decodedPath = decodeRoutePath(rawPath);
        calls.push(
          clone({
            op: payload.op,
            method,
            path: rawPath,
            decodedPath,
            body: payload.body ?? {},
          }),
        );
        const result = await dispatchRoute(payload);
        if (result === null) {
          res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: `unhandled route: ${method} ${rawPath}` }));
          return;
        }
        const envelope =
          result && Number.isInteger(result.status) && Object.hasOwn(result, 'body')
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
        clipboardCalls,
        systemSettingsCalls,
        restoreCalls,
        open: page => page.goto(url),
        openInbound: async page => {
          await page.goto(url);
          const link = page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '别人连我', exact: true });
          await link.click();
          await expect(link).toHaveAttribute('aria-current', 'page');
          await expect(page.getByRole('heading', { level: 1, name: '别人连我', exact: true })).toBeVisible();
        },
        openBackups: async page => {
          await page.goto(url);
          const link = page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '备份与恢复', exact: true });
          await link.click();
          await expect(link).toHaveAttribute('aria-current', 'page');
          await expect(page.getByRole('heading', { level: 1, name: '备份与恢复', exact: true })).toBeVisible();
        },
        getLocal: () => clone(localState),
        setLocal: next => {
          localState = clone(next);
        },
        patchLocal: patch => {
          localState = {
            ...localState,
            ...clone(patch),
            ...(patch.service ? { service: { ...localState.service, ...clone(patch.service) } } : {}),
          };
        },
        setLocalCheck: next => {
          localCheckHandler = typeof next === 'function' ? next : () => next;
        },
        setBackups: next => {
          backups = clone(next);
        },
        setRoute: (method, routePath, handler, phase = 'any') => {
          routeOverrides.set(overrideKey(method, routePath, phase), handler);
        },
        clearRoute: (method, routePath, phase = 'any') => {
          routeOverrides.delete(overrideKey(method, routePath, phase));
        },
        callsFor: (method, routePath) =>
          calls.filter(
            item => item.method === method.toUpperCase() && item.decodedPath === routePath,
          ),
        applyCallsFor: (method, routePath) =>
          calls.filter(
            item =>
              item.method === method.toUpperCase() &&
              item.decodedPath === routePath &&
              item.body?.apply === true,
          ),
      };

      await use(app);
    } finally {
      if (proc) await proc.stop().catch(() => {});
      await new Promise(resolve => callbackServer.close(resolve));
      callbackServer.closeAllConnections?.();
      await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  },
});
