import {test, expect, HOSTS, ALIASES} from './fixtures.mjs';

const hostsPath = '/api/hosts';
const currentList = page => page.getByRole('heading', {name: '我能连的电脑', exact: true});
const serviceExited = page => page.getByRole('heading', {name: '本机服务已退出', exact: true});

async function save(page, testInfo, name) {
  await page.screenshot({path: testInfo.outputPath(name + '.png'), animations: 'disabled', fullPage: true});
}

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
  await expect(serviceExited(page)).toBeVisible();
  await expect(page.getByText(/重新双击.*SSH 简易连接/)).toBeVisible();
  await expect(page.getByRole('button', {name:'重新检测', exact:true})).toBeVisible();
  await save(page, testInfo, 'S1-service-disconnected');
});

test('AC-001 S1 令牌失效时不继续显示成功页面', async ({page, app}, testInfo) => {
  const launch = new URL(app.url);
  launch.hash = '#t=invalid-fixture-token';
  await page.goto(launch.toString());
  await expect(serviceExited(page)).toBeVisible();
  await expect(page.getByText(/重新双击.*SSH 简易连接/)).toBeVisible();
  await save(page, testInfo, 'S1-invalid-token');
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
