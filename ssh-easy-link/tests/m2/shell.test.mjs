import { afterEach, expect, test } from '../m1/harness.mjs';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { managedBlock } from '../m1/helpers.mjs';
import { launchWeb, startSandboxWeb, waitFor } from './helpers.mjs';

let ctx;
afterEach(async () => {
  await ctx?.cleanup();
  ctx = null;
});

function rawRequest({ port, method = 'GET', pathName = '/api/hosts', headers = {} }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: pathName, headers }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { json = null; }
        resolve({ status: res.statusCode, text, json });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

test('无参数启动实际 127.0.0.1 服务、内嵌前端资源、再次启动复用同一实例', async () => {
  ctx = await startSandboxWeb(managedBlock('fixture-office', { ip: '192.0.2.10' }));
  const parsed = new URL(ctx.url);
  expect(parsed.hostname).toBe('127.0.0.1');
  expect(ctx.token.length).toBe(43);

  const instance = await ctx.request('/api/instance');
  expect(instance.status).toBe(200);
  expect(instance.json).toEqual({ ready: true, address: '127.0.0.1', port: ctx.port });

  const html = await ctx.request('/', { authorized: false });
  expect(html.status).toBe(200);
  expect(html.text).toContain('SSH 简易连接');

  const second = launchWeb(ctx.env);
  try {
    const secondUrl = await waitFor(second.url, 10_000, '第二实例未返回复用地址');
    expect(secondUrl).toBe(ctx.url);
    const secondExit = await waitFor(second.exit, 10_000, '第二实例未按预期退出');
    expect(secondExit.code).toBe(0);
    expect(ctx.proc.child.exitCode).toBeNull();
  } finally {
    await second.stop().catch(() => {});
  }
});

test('所有 M2 API 均校验 X-Token 与 Host/Origin，未授权请求返回 403 BAD_TOKEN', async () => {
  ctx = await startSandboxWeb(managedBlock('fixture-office', { ip: '192.0.2.10' }));
  const endpoints = [
    ['GET', '/api/hosts', undefined],
    ['GET', '/api/me', undefined],
    ['GET', '/api/me/key', undefined],
    ['GET', '/api/instance', undefined],
    ['POST', '/api/instance', {}],
    ['POST', '/api/session', { id: 's1', action: 'open' }],
    ['GET', '/api/session/watch?id=s1', undefined],
    ['POST', '/api/hosts/quick-check', {}],
    ['POST', '/api/hosts/fixture-office/test', {}],
    ['GET', '/api/hosts/fixture-office/fingerprint', undefined],
    ['POST', '/api/hosts/fixture-office/terminal', {}],
    ['POST', '/api/hosts/fixture-office/rename', { newAlias: 'next-name', apply: false }],
    ['POST', '/api/hosts/fixture-office/edit', { user: 'next-user', apply: false }],
    ['POST', '/api/hosts/fixture-office/retrust', { fingerprint: 'SHA256:fixture', apply: false }],
    ['POST', '/api/hosts/fixture-office/repair', { apply: false }],
    ['POST', '/api/hosts/fixture-office/remove', { revokeRemote: false, apply: false }],
    ['POST', '/api/hosts/fixture-office/adopt', { apply: false }],
    ['POST', '/api/me/folder', {}],
    ['POST', '/api/clipboard', { text: 'ssh fixture-office', purpose: 'final' }],
  ];

  for (const [method, endpoint, body] of endpoints) {
    const missing = await ctx.request(endpoint, { method, body, authorized: false });
    expect(missing.status).toBe(403);
    expect(missing.json.error.code).toBe('BAD_TOKEN');

    const wrong = await ctx.request(endpoint, {
      method,
      body,
      authorized: false,
      headers: { 'X-Token': 'wrong-token-value' },
    });
    expect(wrong.status).toBe(403);
    expect(wrong.json.error.code).toBe('BAD_TOKEN');
  }

  const badOrigin = await ctx.request('/api/hosts', {
    headers: { Origin: 'http://evil.example' },
  });
  expect(badOrigin.status).toBe(403);
  expect(badOrigin.json.error.code).toBe('BAD_TOKEN');

  const badHost = await rawRequest({
    port: ctx.port,
    headers: { Host: 'evil.example', 'X-Token': ctx.token },
  });
  expect(badHost.status).toBe(403);
  expect(badHost.json.error.code).toBe('BAD_TOKEN');

  expect(fs.existsSync(ctx.clipboardFile)).toBe(false);
  expect(fs.existsSync(ctx.terminalFile)).toBe(false);
});

test('未知接口返回 404 NOT_FOUND，非法字段或缺少必填密码返回 400 INVALID_FIELD', async () => {
  ctx = await startSandboxWeb(managedBlock('fixture-office', { ip: '192.0.2.10' }));

  const unknown = await ctx.request('/api/unknown-route');
  expect(unknown.status).toBe(404);
  expect(unknown.json.error.code).toBe('NOT_FOUND');

  const badApply = await ctx.request('/api/hosts/fixture-office/rename', {
    body: { newAlias: 'next-name', apply: 'yes' },
  });
  expect(badApply.status).toBe(400);
  expect(badApply.json.error.code).toBe('INVALID_FIELD');

  const repairApply = await ctx.request('/api/hosts/fixture-office/repair', {
    body: { apply: true },
  });
  expect(repairApply.status).toBe(400);
  expect(repairApply.json.error.code).toBe('INVALID_FIELD');
});

test('会话观察流可安全替换，关闭会话结束当前观察流', async () => {
  ctx = await startSandboxWeb('');
  const openRes = await ctx.request('/api/session', { body: { id: 'tab-1', action: 'open' } });
  expect(openRes.status).toBe(200);

  const ac1 = new AbortController();
  const watch1 = await fetch(`${ctx.origin}/api/session/watch?id=tab-1`, {
    headers: { 'X-Token': ctx.token },
    signal: ac1.signal,
  });
  expect(watch1.status).toBe(200);
  const reader1 = watch1.body.getReader();
  const firstChunk = new TextDecoder().decode((await reader1.read()).value);
  expect(firstChunk).toContain('connected');

  const ac2 = new AbortController();
  const watch2 = await fetch(`${ctx.origin}/api/session/watch?id=tab-1`, {
    headers: { 'X-Token': ctx.token },
    signal: ac2.signal,
  });
  expect(watch2.status).toBe(200);
  const replaced = await waitFor(reader1.read(), 5_000, '旧会话观察流在替换后未结束');
  expect(replaced.done).toBe(true);
  reader1.releaseLock();

  const reader2 = watch2.body.getReader();
  await reader2.read();
  const closeRes = await ctx.request('/api/session', { body: { id: 'tab-1', action: 'close' } });
  expect(closeRes.status).toBe(200);
  const closed = await waitFor(reader2.read(), 5_000, '会话关闭后当前观察流未结束');
  expect(closed.done).toBe(true);
  reader2.releaseLock();
});

test('最后一个会话断开满 60 秒后进程自动退出并清理 owner.json', async () => {
  ctx = await startSandboxWeb('');
  const ownerJson = path.join(ctx.box.data, 'web-instance', 'owner.json');
  expect(fs.existsSync(ownerJson)).toBe(true);

  expect((await ctx.request('/api/session', { body: { id: 'idle-check', action: 'open' } })).status).toBe(200);
  const closedAt = performance.now();
  expect((await ctx.request('/api/session', { body: { id: 'idle-check', action: 'close' } })).status).toBe(200);

  const exited = await waitFor(ctx.proc.exit, 66_000, '最后会话断开后实例未在预期时间内退出');
  const elapsed = performance.now() - closedAt;
  expect(exited.code).toBe(0);
  expect(elapsed).toBeGreaterThanOrEqual(60_000);
  expect(elapsed).toBeLessThan(65_000);
  expect(fs.existsSync(ownerJson)).toBe(false);
}, 100_000);
