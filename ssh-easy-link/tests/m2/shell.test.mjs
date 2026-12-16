import { afterEach, expect, test } from '../m1/harness.mjs';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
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

test('未设置 SSH_EASY_LINK_NO_BROWSER 时启动与复用均调用 OpenDefaultBrowser 并保留完整 #t= 令牌', async () => {
  ctx = await startSandboxWeb('');
  await ctx.proc.stop();

  const browserFile = path.join(ctx.box.root, 'browser-opened.txt');
  const envWithBrowser = { ...ctx.env, SSH_EASY_LINK_FAKE_BROWSER: browserFile };
  delete envWithBrowser.SSH_EASY_LINK_NO_BROWSER;

  const { spawn } = await import('node:child_process');
  const { ensureBuiltExe } = await import('./helpers.mjs');
  const exe = ensureBuiltExe();

  const spawnTracked = () => {
    const child = spawn(exe, [], { cwd: path.dirname(exe), env: envWithBrowser, windowsHide: true });
    let stdout = '';
    const urlPromise = new Promise((resolve, reject) => {
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', chunk => {
        stdout += chunk;
        const line = stdout.split(/\r?\n/)[0]?.trim();
        if (line && line.startsWith('http://127.0.0.1:')) resolve(line);
      });
      child.on('error', reject);
    });
    const exitPromise = new Promise(resolve => child.on('exit', code => resolve(code)));
    return { child, urlPromise, exitPromise };
  };

  const first = spawnTracked();
  try {
    const firstUrl = await waitFor(first.urlPromise, 10_000, '首实例未输出 URL');
    expect(firstUrl.includes('#t=')).toBe(true);

    const second = spawnTracked();
    const secondUrl = await waitFor(second.urlPromise, 10_000, '复用实例未输出 URL');
    expect(secondUrl).toBe(firstUrl);
    await waitFor(second.exitPromise, 10_000, '复用实例未退出');

    const openedLines = fs.readFileSync(browserFile, 'utf8').trim().split(/\r?\n/);
  expect(openedLines).toEqual([firstUrl, firstUrl]);
  } finally {
    first.child.kill();
    await waitFor(first.exitPromise, 5_000, '首实例清理超时').catch(() => {});
  }
});

test('POST /api/hosts/<中文别名>/terminal 真实拉起系统 ssh 并连向目标端口（无假适配器遮蔽）', async () => {
  if (process.platform !== 'win32') return;

  const resolveHandshake = [];
  const handshakes = Array.from({ length: 2 }, (_, i) => new Promise(resolve => {
    resolveHandshake[i] = resolve;
  }));
  let connections = 0;
  const mockSshServer = net.createServer(socket => {
    const handshake = resolveHandshake[connections++];
    socket.write('SSH-2.0-SelMockSsh_1.0\r\n');
    let bannerBuf = '';
    socket.setEncoding('utf8');
    socket.on('data', chunk => {
      bannerBuf += chunk;
      if (bannerBuf.includes('\n')) {
        handshake?.(bannerBuf.split(/\r?\n/)[0]);
        socket.destroy();
      }
    });
    socket.on('error', () => {});
  });
  await new Promise(resolve => mockSshServer.listen(0, '127.0.0.1', resolve));
  const mockPort = mockSshServer.address().port;

  try {
    ctx = await startSandboxWeb(
      managedBlock('办公室电脑', { ip: '127.0.0.1', port: mockPort, user: 'sel_test_user' }),
      {
        SSH_EASY_LINK_FAKE_TERMINAL: '',
        SSH_EASY_LINK_TERMINAL_HIDE: '1',
      },
    );
    const open = () => ctx.request(`/api/hosts/${encodeURIComponent('办公室电脑')}/terminal`, { body: {} });
    const expectHandshake = async index => {
      const banner = await waitFor(handshakes[index], 8_000, '未在 8 秒内发起 SSH 握手');
      expect(banner.startsWith('SSH-2.0-OpenSSH')).toBe(true);
    };
    const auto = await open();
    expect(auto.status).toBe(200);
    expect(auto.json.ok).toBe(true);
    expect(auto.json.message.startsWith('本机使用 ')).toBe(true);
    await expectHandshake(0);
    await ctx.request('/api/me/shell', { body: { shell: 'cmd', apply: true } });
    const direct = await open();
    expect(direct.status).toBe(200);
    expect(direct.json).toEqual({ ok: true, message: '本机使用 CMD，登录后使用远端默认环境' });
    await expectHandshake(1);
    expect(connections).toBe(2);
  } finally {
    mockSshServer.close();
    const { spawnSync } = await import('node:child_process');
    if (ctx?.box?.root) {
      const marker = ctx.box.root.replace(/'/g, "''");
      spawnSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          `Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*${marker}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
        ],
        { windowsHide: true },
      );
    }
  }
});

test('scripts/trial.mjs 同构建并发复用真实进程，只有创建者能用中断退出程序', async () => {
  const { sandbox, PACKAGE } = await import('./helpers.mjs');
  const { spawn } = await import('node:child_process');
  const box = sandbox('');
  const children = [];
  function launch(hold) {
    const args = hold ? ['--input-type=module', '-e', `
      process.once('message', signal => { process.disconnect(); process.emit(signal); });
      await import('./scripts/trial.mjs');
    `, '--', '--hold', '--no-browser'] : ['scripts/trial.mjs', '--no-browser'];
    const child = spawn(process.execPath, args, {
      cwd: PACKAGE, env: box.env, windowsHide: true,
      stdio: hold ? ['ignore', 'pipe', 'pipe', 'ipc'] : ['ignore', 'pipe', 'pipe'],
    });
    const exit = new Promise(resolve => child.once('close', resolve));
    children.push({child, exit});
    let output = '';
    let errors = '';
    child.stderr.on('data', chunk => { errors += chunk; });
    const ready = new Promise((resolve, reject) => {
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', chunk => {
        output += chunk;
        if (!output.includes('\n')) return;
        try { resolve(JSON.parse(output)); } catch { reject(new Error('就绪格式错误')); }
      });
      child.once('close', () => reject(new Error('启动器提前退出')));
    });
    return {
      ready: waitFor(ready, 15_000, '未收到就绪信息'),
      async finish(signal) {
        if (signal) child.send(signal);
        expect(await waitFor(exit, 5000, '启动器未退出')).toBe(0);
        expect(errors === '' && !output.includes('#t=')).toBe(true);
      },
    };
  }
  try {
    const owner = launch(true);
    const first = await owner.ready;
    const dir = fs.readdirSync(box.data).find(name => name.startsWith('web-instance-'));
    const record = path.join(box.data, dir, 'owner.json');
    const { pid, port } = JSON.parse(fs.readFileSync(record, 'utf8'));
    expect(first).toEqual({ready: true, pid, origin: 'http://127.0.0.1:' + port});
    const reused = launch(true);
    const detached = launch(false);
    const results = await Promise.all([reused.ready, detached.ready]);
    for (const result of results) expect(result).toEqual(first);
    await detached.finish();
    await reused.finish('SIGINT');
    expect((await fetch(first.origin, {redirect: 'error'})).status).toBe(200);
    await owner.finish('SIGTERM');
    expect(fs.existsSync(record)).toBe(false);
  } finally {
    for (const {child} of children) if (child.connected) child.send('SIGTERM');
    await Promise.all(children.map(({exit}) => exit));
    box.cleanup();
  }
});

test('本机终端仅在明确保存后生效，重启后保留，不改连接配置', async () => {
  ctx = await startSandboxWeb(managedBlock('fixture-office', { ip: '192.0.2.10' }));
  const original = fs.readFileSync(ctx.box.config, 'utf8');
  const api = '/api/me/shell';
  expect((await ctx.request(api)).json.shell).toBe('auto');
  for (const body of [{ shell: 'default' }, { shell: 'custom' }, { shell: 'cmd', apply: 'true' }, { shell: 'cmd', alias: 'other' }]) {
    expect((await ctx.request(api, { body })).status).toBe(400);
  }
  expect((await ctx.request(api, { body: { shell: 'cmd' } })).json.executed).toBe(false);
  expect((await ctx.request(api)).json.shell).toBe('auto');
  for (const shell of ['pwsh', 'powershell', 'gitbash', 'cmd', 'auto', 'pwsh']) {
    expect((await ctx.request(api, { body: { shell, apply: true } })).json.executed).toBe(true);
    expect((await ctx.request(api)).json.shell).toBe(shell);
  }
  expect(fs.readFileSync(ctx.box.config, 'utf8')).toBe(original);
  await ctx.proc.stop();
  const second = launchWeb(ctx.env);
  try {
    const url = new URL(await waitFor(second.url, 15000, '重启超时'));
    const token = new URLSearchParams(url.hash.slice(1)).get('t');
    const res = await fetch(url.origin + api, { headers: { 'X-Token': token } });
    expect((await res.json()).shell).toBe('pwsh');
  } finally {
    await second.stop();
  }
});

test('所有 M2 API 均校验 X-Token 与 Host/Origin，未授权请求返回 403 BAD_TOKEN', async () => {
  ctx = await startSandboxWeb(managedBlock('fixture-office', { ip: '192.0.2.10' }));
  const endpoints = [
    ['GET', '/api/hosts', undefined],
    ['GET', '/api/me', undefined],
    ['GET', '/api/me/shell', undefined],
    ['POST', '/api/me/shell', { shell: 'cmd', apply: true }],
    ['GET', '/api/me/key', undefined],
    ['GET', '/api/instance', undefined],
    ['POST', '/api/instance', {}],
    ['POST', '/api/instance/stop', {}],
    ['GET', '/api/instance/trial', undefined],
    ['POST', '/api/instance/launch', {}],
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

test('trial.mjs 同路径不同构建保护页面，关闭后替换空闲实例', async () => {
  const { ensureBuiltExe, sandbox } = await import('./helpers.mjs');
  const { spawn } = await import('node:child_process');
  const box = sandbox('');
  const exe = path.join(box.root, 'trial.exe');
  const env = { ...box.env, SSH_EASY_LINK_TRIAL: '1', SSH_EASY_LINK_NO_BROWSER: '1' };
  const instances = [];
  function launch() {
    const child = spawn(exe, [], {env, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore']});
    const exit = new Promise(resolve => child.once('close', resolve));
    const ready = new Promise(resolve => {
      let data = '';
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', chunk => {
        data += chunk;
        if (data.includes('\n')) resolve(new URL(data.trim()));
      });
      child.once('close', () => resolve(null));
    });
    const instance = {child, ready, exit};
    instances.push(instance);
    return instance;
  }
  async function post(url, endpoint, body) {
    const response = await fetch(url.origin + endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(3000),
      headers: {'X-Token': url.hash.slice(3), 'Content-Type': 'application/json'},
      body: JSON.stringify(body),
    });
    return response.status;
  }
  try {
    fs.copyFileSync(ensureBuiltExe(), exe);
    const first = launch();
    const url = await waitFor(first.ready, 10000, '旧构建未启动');
    expect(await post(url, '/api/session', {id: 'draft', action: 'open'})).toBe(200);
    fs.renameSync(exe, path.join(box.root, 'old.exe'));
    fs.copyFileSync(ensureBuiltExe(), exe);
    fs.appendFileSync(exe, 'fixture-build-2');
    const blocked = launch();
    expect(await waitFor(blocked.exit, 10000, '活跃页面未阻止替换')).toBe(22);
    expect(await post(url, '/api/session', {id: 'draft', action: 'close'})).toBe(200);
    const next = launch();
    const nextURL = await waitFor(next.ready, 10000, '新构建未启动');
    expect(nextURL !== null && nextURL.hash !== url.hash).toBe(true);
    expect(await waitFor(first.exit, 5000, '旧构建未退出')).toBe(0);
    expect(await post(nextURL, '/api/instance/stop', {})).toBe(200);
    expect(await waitFor(next.exit, 5000, '新构建未退出')).toBe(0);
  } finally {
    for (const {child, ready, exit} of instances) {
      if (child.exitCode === null) {
        const url = await ready;
        if (url) await post(url, '/api/instance/stop', {}).catch(() => {});
      }
      await exit;
    }
    box.cleanup();
  }
});
