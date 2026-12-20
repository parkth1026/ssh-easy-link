import { test, expect, HOSTS, ALIASES, QUICK } from './fixtures.mjs';

const { ok, down, auth, changed, rawOpen, rawDown } = ALIASES;
const card = (page, alias) => page.locator('.hcard').filter({
  has: page.getByRole('link', { name: alias, exact: true }),
});
const pill = (page, alias) => card(page, alias).locator('.pill');
const quickCalls = app => app.calls.filter(r => r.method === 'POST' && r.path === '/api/hosts/quick-check');
const screenshot = (page, info, scene) => page.screenshot({
  path: info.outputPath(`${scene}.png`), fullPage: true,
});

test('O12→O1: 进入列表即检查，明确区分 4 种受管与 2 种手写状态', async ({ page, app }, info) => {
  app.setHosts(HOSTS);
  app.setQuick(QUICK, { hold: true });
  await app.open(page);
  await expect(page.getByRole('heading', { name: '我能连的电脑', exact: true })).toBeVisible();
  await expect.poll(() => quickCalls(app).length).toBe(1);
  await expect(page.getByRole('button', { name: '全部测试' })).toBeDisabled();
  await expect(page.locator('.hcard')).toHaveCount(HOSTS.length);
  for (const { alias } of HOSTS) {
    await expect(card(page, alias)).toBeVisible();
    await expect(pill(page, alias)).toHaveText('检查中');
    await expect(card(page, alias).getByRole('button')).toHaveCount(0);
  }
  await screenshot(page, info, 'O12');

  app.releaseQuick();
  await expect(page.getByRole('button', { name: '全部测试' })).toBeEnabled();
  await expect(page.getByRole('heading', { name: 'ssh 配置里原有的（仅检查端口）' })).toBeVisible();
  await expect(pill(page, ok)).toHaveText('能连上');
  await expect(pill(page, down)).toHaveText('连不上');
  await expect(pill(page, auth)).toHaveText('免密失效');
  await expect(pill(page, changed)).toHaveText('身份变了');
  await expect(pill(page, rawOpen)).toHaveText('端口已通');
  await expect(pill(page, rawDown)).toHaveText('连不上');
  await expect(card(page, down)).toContainText('可能关机或换了 IP');
  await expect(card(page, auth)).toContainText('对方不认钥匙了');
  await expect(card(page, ok).getByRole('button', { name: '连接', exact: true })).toBeVisible();
  await expect(card(page, ok).getByRole('button', { name: `复制 ssh ${ok}`, exact: true })).toBeVisible();
  await expect(card(page, down).getByRole('button', { name: '怎么修' })).toBeVisible();
  await expect(card(page, auth).getByRole('button', { name: '重新配对' })).toBeVisible();
  await expect(card(page, changed).getByRole('button', { name: /指纹|身份/ })).toBeVisible();
  await expect(card(page, changed).getByRole('button', { name: '连接', exact: true })).toHaveCount(0);
  for (const alias of [rawOpen, rawDown]) {
    await expect(card(page, alias)).toContainText('原有配置');
    await expect(card(page, alias).getByRole('button', { name: '重新配对' })).toHaveCount(0);
  }
  await expect(card(page, rawOpen).getByRole('button', { name: '连接', exact: true })).toBeVisible();
  await expect(card(page, rawOpen).getByRole('button', { name: `复制 ssh ${rawOpen}`, exact: true })).toBeVisible();
  const order = await page.locator('.hcard').getByRole('link').allTextContents();
  expect(order.slice(0, 4).map(s => s.trim()).sort()).toEqual([ok, down, auth, changed].sort());
  expect(order.slice(4).map(s => s.trim()).sort()).toEqual([rawOpen, rawDown].sort());
  await screenshot(page, info, 'O1');
});

test('O1: 全部测试再次检查，连接和复制均调用后台适配器', async ({ page, app }, info) => {
  app.setHosts(HOSTS);
  app.setQuick(QUICK);
  await app.open(page);
  await expect(pill(page, ok)).toHaveText('能连上');
  await expect.poll(() => quickCalls(app).length).toBe(1);

  await card(page, ok).getByRole('button', { name: '连接', exact: true }).click();
  await expect.poll(() => app.terminalCalls).toContain(`ssh ${ok}`);
  await card(page, ok).getByRole('button', { name: `复制 ssh ${ok}`, exact: true }).click();
  await expect.poll(() => app.calls).toEqual(expect.arrayContaining([
    expect.objectContaining({ method: 'POST', path: '/api/clipboard', body: { text: `ssh ${ok}`, purpose: 'final' } }),
  ]));
  await expect.poll(() => app.clipboardCalls).toEqual(expect.arrayContaining([
    expect.objectContaining({
      text: `ssh ${ok}`, purpose: 'final',
      formats: expect.arrayContaining(['ExcludeClipboardContentFromMonitorProcessing']),
    }),
  ]));
  await expect(page.getByRole('region', { name: '通知' })).toContainText('已复制');
  await screenshot(page, info, 'O1-copy');

  const next = QUICK.map(r => r.alias === ok ? {
    ...r, state: 'unreachable', why: '连不上：可能关机或换了 IP',
  } : r);
  app.setQuick(next, { hold: true });
  await page.getByRole('button', { name: '全部测试' }).click();
  await expect.poll(() => quickCalls(app).length).toBe(2);
  await expect(page.getByRole('button', { name: '全部测试' })).toBeDisabled();
  await expect(pill(page, ok)).toHaveText('能连上');
  await expect(card(page, ok)).toContainText('更新中');
  await expect(card(page, ok)).toContainText('上次检测');
  await expect(card(page, ok).getByRole('button', { name: '连接', exact: true })).toBeEnabled();
  app.releaseQuick();
  await expect(page.getByRole('button', { name: '全部测试' })).toBeEnabled();
  await expect(pill(page, ok)).toHaveText('连不上');
  await expect(card(page, ok).getByRole('button', { name: '怎么修' })).toBeVisible();
  await expect(card(page, ok).getByRole('button', { name: '连接', exact: true })).toHaveCount(0);
  await expect(page.getByRole('region', { name: '通知' })).toBeVisible();
});

test('O1: 详情返回和刷新复用结果，慢复测期间保留身份限制', async ({ page, app }) => {
  await app.open(page);
  const all = page.getByRole('button', { name: '全部测试' });
  await expect(all).toBeEnabled();
  await card(page, ok).getByRole('link').click();
  await expect(page.locator('.ph')).toContainText('上次检测');
  await page.locator('.crumb').click();
  await expect(all).toBeEnabled();
  await page.reload();
  await expect(all).toBeEnabled();
  expect(quickCalls(app)).toHaveLength(1);
  app.setQuick(QUICK, { hold: true });
  await all.click();
  await expect.poll(() => quickCalls(app).length).toBe(2);
  await card(page, changed).getByRole('link').click();
  await expect(page.locator('.ph .pill')).toHaveText('身份变了');
  await expect(page.getByRole('button', { name: '终端连接 ' + changed })).toHaveCount(0);
  await page.locator('.crumb').click();
  await expect(all).toBeDisabled();
  await expect(pill(page, changed)).toHaveText('身份变了');
  await card(page, ok).getByRole('button', { name: '连接', exact: true }).click();
  await expect.poll(() => app.terminalCalls).toContain(`ssh ${ok}`);
  app.releaseQuick();
  await expect(all).toBeEnabled();
  expect(quickCalls(app)).toHaveLength(2);
});

test('O1: 身份变化的行内入口直接进入指纹对比', async ({ page, app }, info) => {
  app.setHosts(HOSTS);
  app.setQuick(QUICK);
  app.setFingerprint(changed, {
    old: 'SHA256:q3Vb8w1mK0x9Yt2Lr7cZpN4eHs6aFjD5uGi8oQwE1kU',
    new: 'SHA256:Lk4n0Q8sZp2Wv5Rr1Yd7Ht3Gc6Bm9Xe2Ja0Uf8Ko5Ni',
  });
  await app.open(page);
  await expect(pill(page, changed)).toHaveText('身份变了');
  await card(page, changed).getByRole('button', { name: /指纹|身份/ }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: '对方电脑的身份变了' })).toBeVisible();
  await expect(dialog).toContainText('原来');
  await expect(dialog).toContainText('现在');
  await expect(dialog.getByRole('button', { name: '信任新身份' })).toBeDisabled();
  await expect(dialog.getByRole('button', { name: '先不连' })).toBeFocused();
  await screenshot(page, info, 'O8-from-list');
  expect(app.calls.some(r => r.body?.apply === true)).toBe(false);
});

test('O11: 空列表提供唯一的连新电脑入口', async ({ page, app }, info) => {
  app.setHosts([]);
  app.setQuick([]);
  await app.open(page);
  await expect(page.getByRole('heading', { name: '还没有连好的电脑' })).toBeVisible();
  await expect(page.locator('.hcard')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '连一台新电脑' })).toHaveCount(1);
  await expect(page.getByRole('button', { name: '连一台新电脑' })).toBeVisible();
  await screenshot(page, info, 'O11');
  await page.getByRole('button', { name: '连一台新电脑' }).click();
  await expect(page.getByRole('heading', { name: /连一台新电脑/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: '还没有连好的电脑' })).toHaveCount(0);
});

test('样例 A 侧栏嵌套主机树与别名自然排序：乱序登记按 worker001→worker2→worker005→worker10 排列，侧栏直达详情与终端', async ({ page, app }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const unsortedHosts = [
    { alias: 'worker005', ip: '192.0.2.15', port: 22, user: 'ops', os: 'windows', managed: true, lastTest: null },
    { alias: 'legacy-b', ip: '192.0.2.42', port: 22, user: 'dev', os: null, managed: false, lastTest: null },
    { alias: 'worker10', ip: '192.0.2.20', port: 22, user: 'ops', os: 'linux', managed: true, lastTest: null },
    { alias: 'worker2', ip: '192.0.2.12', port: 22, user: 'ops', os: 'windows', managed: true, lastTest: null },
    { alias: 'legacy-a', ip: '192.0.2.41', port: 22, user: 'dev', os: null, managed: false, lastTest: null },
    { alias: 'worker001', ip: '192.0.2.11', port: 22, user: 'ops', os: 'windows', managed: true, lastTest: null },
  ];
  app.setHosts(unsortedHosts);
  app.setQuick(unsortedHosts.map(h => ({
    alias: h.alias,
    mode: h.managed ? 'pubkey' : 'tcp',
    state: h.managed ? 'ok' : 'port_open',
  })));

  await app.open(page);
  await expect(page.getByRole('button', { name: '全部测试' })).toBeEnabled();

  const cardOrder = (await page.locator('.hcard').getByRole('link').allTextContents()).map(s => s.trim());
  expect(cardOrder).toEqual(['worker001', 'worker2', 'worker005', 'worker10', 'legacy-a', 'legacy-b']);

  const sideTree = page.getByRole('group', { name: '已保存的电脑' });
  await expect(sideTree).toBeVisible();
  const sideOrder = (await sideTree.locator('.side-host-btn').allTextContents()).map(s => s.trim());
  expect(sideOrder).toEqual(['worker001', 'worker2', 'worker005', 'worker10', 'legacy-a', 'legacy-b']);

  await sideTree.getByRole('button', { name: '终端连接 worker001', exact: true }).click();
  await expect.poll(() => app.terminalCalls).toContain('ssh worker001');

  await sideTree.locator('.side-host-btn', { hasText: 'worker005' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'worker005', exact: true })).toBeVisible();
  await expect(sideTree.locator('.side-host-btn', { hasText: 'worker005' })).toHaveAttribute('aria-current', 'true');

  await sideTree.locator('.side-host-btn', { hasText: 'worker001' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'worker001', exact: true })).toBeVisible();
  await expect(sideTree.locator('.side-host-btn', { hasText: 'worker001' })).toHaveAttribute('aria-current', 'true');
});

test('Clipboard notification names the owner without referring to a command below', async ({ page, app }) => {
  app.setHosts(HOSTS);
  app.setQuick(QUICK);
  await app.open(page);
  await page.route('**/api/clipboard', route => route.fulfill({
    json: { ok: false, reason: 'busy', process: 'rdpclip.exe', message: '请手动复制下面命令。' },
  }));
  await card(page, ok).getByRole('button', { name: `复制 ssh ${ok}`, exact: true }).click();
  const notice = page.getByRole('region', { name: '通知' });
  await expect(notice).toContainText('rdpclip.exe');
  await expect(notice).toContainText('只在一个工具中开启同步');
  await expect(notice).not.toContainText('下面命令');
  expect(app.clipboardCalls).toHaveLength(0);
});
