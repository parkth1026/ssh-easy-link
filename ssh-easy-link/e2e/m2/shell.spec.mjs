import {test, expect, HOSTS, ALIASES} from './fixtures.mjs';

const hostsPath = '/api/hosts';
const currentList = page => page.getByRole('heading', {name: '我能连的电脑', exact: true});
const disconnected = page => page.getByRole('heading', {name: '无法连接本机服务', exact: true});
const expired = page => page.getByRole('heading', {name: '页面授权已失效', exact: true});

async function save(page, testInfo, name) {
  await page.screenshot({path: testInfo.outputPath(name + '.png'), animations: 'disabled', fullPage: true});
}

test('本机终端支持宽屏设置、取消、窄屏回读和恢复自动选择', async ({page, app}, testInfo) => {
  await app.open(page);
  const open = page.getByRole('button', { name: /^本机终端/ });
  const panel = page.getByRole('dialog', { name: '本机终端' });
  await expect(open).toHaveAccessibleName('本机终端，自动选择');
  await open.click();
  await expect(panel.getByRole('radio')).toHaveCount(5);
  await expect(panel.getByText(/登录后，命令由对方电脑的默认环境执行/)).toBeVisible();
  await expect(panel.getByRole('radio', { name: /自动选择/ })).toBeChecked();
  await save(page, testInfo, 'default-shell');
  await panel.getByRole('radio', { name: 'Git Bash' }).check();
  await panel.getByRole('button', { name: '取消' }).click();
  await expect(open).toHaveAccessibleName('本机终端，自动选择');
  await open.click();
  await panel.getByRole('radio', { name: 'Windows PowerShell' }).check();
  await panel.getByRole('button', { name: '保存' }).click();
  await expect(open).toHaveAccessibleName('本机终端，Windows PowerShell');
  await save(page, testInfo, 'windows-shell');
  await page.setViewportSize({width: 700, height: 800});
  await app.open(page);
  await expect(open).toHaveAccessibleName('本机终端，Windows PowerShell');
  await open.click();
  await expect(panel.getByRole('radio', { name: 'Windows PowerShell' })).toBeChecked();
  await save(page, testInfo, 'narrow-shell');
  await panel.getByRole('radio', { name: /自动选择/ }).check();
  await panel.getByRole('button', { name: '保存' }).click();
  await expect(open).toHaveAccessibleName('本机终端，自动选择');
  expect(app.terminalCalls).toHaveLength(0);
});

test('AC-001 无参数启动回环服务、令牌片段抹去、同实例再次启动', async ({page, app, request}, testInfo) => {
  const launch = new URL(app.url);
  expect(launch.protocol).toBe('http:');
  expect(launch.hostname).toBe('127.0.0.1');
  expect(Number(launch.port)).toBeGreaterThan(0);
  expect(launch.pathname).toBe('/');
  expect(launch.search).toBe('');
  expect(launch.hash.startsWith('#t=')).toBe(true);
  expect(new URLSearchParams(launch.hash.slice(1)).get('t') === app.token).toBe(true);
  const listener = await app.listenerAddress();
  expect(listener.address).toBe('127.0.0.1');
  expect(listener.port).toBe(Number(launch.port));

  const rejected = [];
  const apiTokens = [];
  const leakedUrlPaths = [];
  page.on('request', req => {
    const parsed = new URL(req.url());
    if (req.url().includes(app.token)) leakedUrlPaths.push(parsed.pathname);
    if (parsed.pathname.startsWith('/api/')) apiTokens.push(req.headerValue('x-token').then(value => value === app.token));
  });
  page.on('response', res => {
    if (new URL(res.url()).pathname.startsWith('/api/') && res.status() === 403) rejected.push(new URL(res.url()).pathname);
  });

  await app.open(page);
  await expect(currentList(page)).toBeVisible();
  await expect.poll(() => new URL(page.url()).hash).toBe('');
  expect(new URL(page.url()).search).toBe('');
  await expect.poll(() => app.calls.some(call => call.method === 'GET' && call.path === hostsPath)).toBe(true);
  await expect.poll(() => app.calls.some(call => call.method === 'POST' && call.path === hostsPath + '/quick-check')).toBe(true);
  expect((await Promise.all(apiTokens)).every(Boolean)).toBe(true);
  expect(leakedUrlPaths).toEqual([]);
  expect(rejected).toEqual([]);

  const authorized = await request.get(app.baseUrl + hostsPath, {headers: {'X-Token': app.token}});
  expect(authorized.status()).toBe(200);
  const payload = await authorized.json();
  expect(payload.hosts.map(host => host.alias)).toEqual(HOSTS.map(host => host.alias));

  const again = new URL(await app.launchAgain());
  expect(again.origin).toBe(launch.origin);
  expect(again.hash.startsWith('#t=')).toBe(true);
  const second = await page.context().newPage();
  await second.goto(again.toString());
  await expect(currentList(second)).toBeVisible();
  await expect.poll(() => new URL(second.url()).hash).toBe('');
  const listenerAgain = await app.listenerAddress();
  expect(listenerAgain).toEqual(listener);
  await save(second, testInfo, 'shell-instance-reused');
  await second.close();
});

test('AC-001 每条 M2 API 缺令牌或错令牌时拒绝，不调用引擎', async ({app, request}) => {
  const alias = encodeURIComponent(ALIASES.ok);
  const requests = [
    {method: 'POST', path: '/api/instance/stop', data: {}},
    {method: 'POST', path: '/api/instance/launch', data: {}},
    {method: 'GET', path: '/api/instance/trial'},
    {method: 'GET', path: hostsPath},
    {method: 'GET', path: '/api/me/key'},
    {method: 'POST', path: hostsPath + '/quick-check', data: {}},
    {method: 'POST', path: hostsPath + '/' + alias + '/test', data: {}},
    {method: 'POST', path: hostsPath + '/' + alias + '/rename', data: {newAlias: 'fixture-name', apply: false}},
    {method: 'POST', path: hostsPath + '/' + alias + '/edit', data: {user: 'fixture-user', apply: false}},
    {method: 'POST', path: hostsPath + '/' + alias + '/remove', data: {revokeRemote: false, apply: false}},
    {method: 'POST', path: hostsPath + '/' + alias + '/retrust', data: {fingerprint: 'SHA256:fixture', apply: false}},
    {method: 'POST', path: hostsPath + '/' + alias + '/repair', data: {apply: false}},
    {method: 'POST', path: hostsPath + '/' + encodeURIComponent(ALIASES.rawOpen) + '/adopt', data: {apply: false}},
    {method: 'POST', path: '/api/clipboard', data: {text: 'ssh fixture-name', purpose: 'final'}},
  ];
  const before = app.calls.length;
  for (const item of requests) {
    for (const headers of [{}, {'X-Token': 'wrong-fixture-token'}]) {
      const response = await request.fetch(app.baseUrl + item.path, {
        method: item.method, headers, ...(item.data ? {data: item.data} : {}),
      });
      expect(response.status(), item.method + ' ' + item.path).toBe(403);
      expect((await response.json()).error.code).toBe('BAD_TOKEN');
    }
  }
  expect(app.calls.length).toBe(before);
});

test('AC-001 S1 服务断连后在原页面提示重开程序', async ({page, app}, testInfo) => {
  await app.open(page);
  await expect(currentList(page)).toBeVisible();
  const quick = page.getByRole('button', {name: '全部测试', exact: true});
  await expect(quick).toBeEnabled();
  await app.stop();
  await expect(disconnected(page)).toBeVisible();
  await expect(page.getByText(/重新双击.*SSH 简易连接/)).toBeVisible();
  await expect(page.getByRole('button', {name:'重新检测', exact:true})).toBeVisible();
  await save(page, testInfo, 'S1-service-disconnected');
});

test('AC-001 S1 令牌失效时不继续显示成功页面', async ({page, app}, testInfo) => {
  const launch = new URL(app.url);
  launch.hash = '#t=invalid-fixture-token';
  await page.goto(launch.toString());
  await expect(expired(page)).toBeVisible();
  await expect(page.getByRole('button', {name: '重新检测'})).toHaveCount(0);
  await expect(page.getByText(/重新双击.*SSH 简易连接/)).toBeVisible();
  await save(page, testInfo, 'S1-invalid-token');
});

test('刷新后连续恢复会话，地址栏、常驻存储和新标签页不携带授权', async ({page, app}) => {
  const sessions = [];
  const rejected = [];
  page.on('response', res => {
    if (res.status() === 403) rejected.push(new URL(res.url()).pathname);
    if (new URL(res.url()).pathname === '/api/session') {
      const body = res.request().postDataJSON();
      if (body.action === 'open') sessions.push(body.id);
    }
  });
  await app.open(page);
  for (let i = 0; i < 4; i++) {
    if (i > 0) await page.reload();
    await expect(currentList(page)).toBeVisible();
    await expect(page.getByRole('button', {name: '全部测试', exact: true})).toBeEnabled();
    expect(page.url() === app.baseUrl + '/').toBe(true);
    expect(await page.evaluate(token => JSON.stringify(localStorage).includes(token), app.token)).toBe(false);
  }
  expect(new Set(sessions).size).toBe(4);
  expect(rejected).toEqual([]);
  const popup = page.waitForEvent('popup');
  await page.evaluate(() => { window.open('/', '_blank'); });
  const other = await popup;
  await expect(expired(other)).toBeVisible();
  await other.reload();
  await expect(expired(other)).toBeVisible();
  await other.close();
  const quickChecks = () => app.calls.filter(call => call.path === hostsPath + '/quick-check').length;
  const before = quickChecks();
  await page.getByRole('button', { name: '全部测试', exact: true }).click();
  await expect.poll(quickChecks).toBe(before + 1);
});

test('新入口优先，错误授权不回退到缓存，重新打开程序可以恢复', async ({page, app}) => {
  await app.open(page);
  await expect(currentList(page)).toBeVisible();
  await page.goto(app.baseUrl + '/#t=invalid-fixture-token');
  await expect(expired(page)).toBeVisible();
  expect(new URL(page.url()).hash).toBe('');
  expect(await page.evaluate(token => JSON.stringify(sessionStorage).includes(token), app.token)).toBe(false);
  await page.reload();
  await expect(expired(page)).toBeVisible();
  await page.goto(await app.launchAgain());
  await expect(currentList(page)).toBeVisible();
  await page.reload();
  await expect(currentList(page)).toBeVisible();
});

test('禁止标签页存储时首开仍可用，刷新给出恢复指引', async ({page, app}) => {
  await page.addInitScript(() => Object.defineProperty(window, 'sessionStorage', {
    get() { throw new DOMException('blocked', 'SecurityError'); },
  }));
  await app.open(page);
  await expect(currentList(page)).toBeVisible();
  await page.reload();
  await expect(expired(page)).toBeVisible();
  await expect(page.getByText(/重新双击.*SSH 简易连接/)).toBeVisible();
});

test('网络中断后自动恢复，不重复执行已发出的连接操作', async ({page, app}) => {
  await app.open(page);
  const card = page.locator('.hcard').filter({has: page.getByRole('link', { name: ALIASES.ok, exact: true })});
  await page.route('**/terminal', async route => {
    await route.fetch();
    await route.abort('connectionreset');
  });
  await card.getByRole('button', {name: '连接', exact: true}).click();
  await expect(disconnected(page)).toBeVisible();
  await expect(currentList(page)).toBeVisible();
  await expect(page.getByRole('button', {name: '全部测试', exact: true})).toBeEnabled();
  expect(app.terminalCalls).toEqual(['ssh ' + ALIASES.ok]);
});

test('自动重试有上限，手动重新检测确实发出请求并恢复', async ({page, app}) => {
  let opens = 0;
  let offline = true;
  await page.route('**/api/session', route => {
    if (route.request().postDataJSON().action === 'open') opens++;
    return offline ? route.abort('connectionrefused') : route.continue();
  });
  await app.open(page);
  await expect(disconnected(page)).toBeVisible();
  await expect.poll(() => opens, {timeout: 15000}).toBe(4);
  await expect(page.getByRole('button', {name: '重新检测'})).toBeEnabled();
  offline = false;
  await page.getByRole('button', {name: '重新检测'}).click();
  await expect(currentList(page)).toBeVisible();
  expect(opens).toBe(5);
});

test('会话请求挂起时超时并自动重连，保留本页授权', async ({page, app}) => {
  let held;
  await page.route('**/api/session', route => {
    if (!held && route.request().postDataJSON().action === 'open') {
      held = route;
      return;
    }
    return route.continue();
  });
  try {
    await app.open(page);
    await expect(disconnected(page)).toBeVisible();
    await expect(currentList(page)).toBeVisible();
  } finally {
    await held?.abort().catch(() => {});
  }
});

test('长连接授权失效后清除本页凭据并停止操作', async ({page, app}) => {
  await page.route('**/api/session/watch?*', route => route.fulfill({
    status: 403, json: {error: {code: 'BAD_TOKEN'}},
  }));
  await app.open(page);
  await expect(expired(page)).toBeVisible();
  await expect(page.getByRole('button', { name: '连接', exact: true })).toHaveCount(0);
  expect(await page.evaluate(token => JSON.stringify(sessionStorage).includes(token), app.token)).toBe(false);
  await page.unroute('**/api/session/watch?*');
  await page.reload();
  await expect(expired(page)).toBeVisible();
});

test('AC-001 最后一页断开满 60 秒退出，仍有页签时保持服务', async ({page, app}) => {
  test.setTimeout(150_000);
  await app.open(page);
  await expect(currentList(page)).toBeVisible();
  await expect(page.getByRole('button', {name:'全部测试', exact:true})).toBeEnabled();
  const second = await page.context().newPage();
  await second.goto(await app.launchAgain());
  await expect(currentList(second)).toBeVisible();
  await expect(second.getByRole('button', {name:'全部测试', exact:true})).toBeEnabled();

  let exitedAt = null;
  const exited = app.waitForExit().then(() => { exitedAt = performance.now(); });
  const firstClosedAt = performance.now();
  await page.close();
  await second.reload();
  await expect(currentList(second)).toBeVisible();
  await expect.poll(() => performance.now() - firstClosedAt, {timeout: 65_000, intervals:[250, 1000]}).toBeGreaterThanOrEqual(60_000);
  expect(exitedAt).toBeNull();
  await expect(currentList(second)).toBeVisible();
  await second.getByRole('button', {name:'全部测试', exact:true}).click();
  await expect(second.getByRole('button', {name:'全部测试', exact:true})).toBeEnabled();

  const lastClosedAt = performance.now();
  await second.close();
  await expect.poll(() => exitedAt !== null, {timeout: 65_000, intervals:[250, 1000]}).toBe(true);
  await exited;
  expect(exitedAt - lastClosedAt).toBeGreaterThanOrEqual(60_000);
  expect(exitedAt - lastClosedAt).toBeLessThan(65_000);
});

test('退出程序默认取消，忙时保留页面，成功后停止重连并清除授权', async ({page, app}) => {
  await app.open(page);
  const quit = page.getByRole('button', { name: '退出程序' });
  await quit.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('系统 SSH 服务不会关闭');
  await expect(dialog.getByRole('button', {name: '取消'})).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await page.setViewportSize({width: 700, height: 800});
  await quit.click();
  let attempts = 0;
  await page.route('**/api/instance/stop', async route => {
    if (++attempts === 1) return route.fulfill({status: 409, json: {}});
    const response = await route.fetch();
    await new Promise(resolve => setTimeout(resolve, 300));
    await route.fulfill({response});
  });
  const confirm = dialog.getByRole('button', {name: '退出程序'});
  await confirm.click();
  await expect(dialog.getByRole('alert')).toContainText('正在执行任务');
  await expect(currentList(page)).toBeVisible();
  let reconnects = 0;
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/session') reconnects++;
  });
  await confirm.click();
  await expect(page.getByRole('heading', {name: '程序已退出'})).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem('ssh-easy-link.session-token') === null)).toBe(true);
  await page.waitForTimeout(1200);
  expect(reconnects).toBe(0);
  expect(attempts).toBe(2);
});
