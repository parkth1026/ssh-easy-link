import {
  test,
  expect,
  PRIMARY_IP,
  SECONDARY_IP,
  MAC_IP,
  row,
  report,
  blockExternalRequests,
  assertNoHorizontalScroll,
} from './fixtures.mjs';

test('AC-001 I1 已开启：展示方向微图、总开关、推荐优先多网卡下拉与后台复制，全屏与半屏无横向滚动', async ({ page, app }) => {
  const external = await blockExternalRequests(page, app);
  await page.setViewportSize({ width: 1280, height: 800 });
  await app.openInbound(page);

  await expect(page.locator('.dir-chip')).toContainText('别的电脑');
  await expect(page.locator('.dir-chip')).toContainText('这台电脑（DEMO-PC）');
  await expect(page.getByText('允许别的电脑连本机')).toBeVisible();
  await expect(page.getByText('SSH 运行中 · 端口 22')).toBeVisible();

  const masterSwitch = page.getByRole('switch', { name: /允许别(人|的电脑)连本机/ });
  await expect(masterSwitch).toBeChecked();

  const ipSelect = page.getByRole('combobox', { name: '选择本机地址' });
  await expect(ipSelect).toBeVisible();
  await expect(ipSelect.locator('option')).toHaveText([
    `${PRIMARY_IP}（局域网 · 推荐）`,
    `${SECONDARY_IP}（VPN / 虚拟网卡）`,
  ]);
  await expect(page.getByText(`ssh xiaoming@${PRIMARY_IP}`, { exact: true })).toBeVisible();

  await ipSelect.selectOption({ index: 1 });
  await expect(page.getByText(`ssh xiaoming@${SECONDARY_IP}`, { exact: true })).toBeVisible();

  await page.getByRole('button', { name: '复制', exact: true }).click();
  await expect(page.getByRole('button', { name: '已复制', exact: true })).toBeVisible();
  expect(app.clipboardCalls.at(-1)).toMatchObject({
    purpose: 'final',
    text: `ssh xiaoming@${SECONDARY_IP}`,
  });
  expect(app.clipboardCalls.at(-1).formats).toContain('ExcludeClipboardContentFromMonitorProcessing');

  await assertNoHorizontalScroll(page);
  await page.setViewportSize({ width: 700, height: 800 });
  await assertNoHorizontalScroll(page);
  expect(external).toEqual([]);
});

test('AC-001 I8 本机检查结果：展开服务／端口／防火墙／钥匙权限 4 项，失败项带就地修复并可收起', async ({ page, app }) => {
  app.setLocalCheck(
    report('check', true, [
      row('SSH 服务', 'PASS', 'sshd · 自动启动'),
      row('端口监听', 'PASS', 'TCP 22'),
      row('防火墙规则', 'FAIL', '缺少 WindowsSshLink-Any-22'),
      row('钥匙文件权限', 'PASS', 'administrators_authorized_keys'),
    ]),
  );

  await app.openInbound(page);
  await page.getByRole('button', { name: '检查本机', exact: true }).click();

  await expect.poll(() => app.callsFor('POST', '/api/local/check').length).toBe(1);
  await expect(page.getByRole('button', { name: '重新检查', exact: true })).toBeVisible();

  const items = page.locator('.checks li');
  await expect(items).toHaveCount(4);
  await expect(items.nth(0)).toHaveClass(/pass/);
  await expect(items.nth(0)).toContainText('SSH 服务');
  await expect(items.nth(1)).toHaveClass(/pass/);
  await expect(items.nth(1)).toContainText('TCP 22');
  await expect(items.nth(2)).toHaveClass(/fail/);
  await expect(items.nth(2)).toContainText('防火墙');
  await expect(items.nth(2)).toContainText('缺少 WindowsSshLink-Any-22');
  await expect(items.nth(3)).toHaveClass(/pass/);
  await expect(items.nth(3)).toContainText('administrators_authorized_keys');

  const repairBtn = page.getByRole('button', { name: '修复防火墙规则', exact: true });
  await expect(repairBtn).toBeVisible();
  await repairBtn.click();

  const dlg = page.getByRole('dialog');
  await expect(dlg).toBeVisible();
  await expect(dlg.getByRole('heading', { name: '允许哪些电脑连本机' })).toBeVisible();
  await expect(dlg.locator('.plan')).toContainText('WindowsSshLink-Any-22');
  expect(app.applyCallsFor('POST', '/api/local/peers')).toHaveLength(0);

  await dlg.getByRole('button', { name: '取消', exact: true }).click();
  await expect(dlg).toBeHidden();

  await page.getByRole('button', { name: '收起', exact: true }).click();
  await expect(page.locator('.checks')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '检查本机', exact: true })).toBeVisible();
});

test('AC-001 I2 未开启 ↔ I1 已开启：未开启时只展示打开 SSH 服务，启停均先弹带盾牌计划', async ({ page, app }) => {
  app.patchLocal({
    service: { installed: true, running: false, autostart: true, port: 22 },
  });

  await app.openInbound(page);
  await expect(page.getByRole('heading', { name: 'SSH 服务未开启', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '打开 SSH 服务', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: /能免密连进来的电脑/ })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '安全', exact: true })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '高级', exact: true })).toHaveCount(0);

  await page.getByRole('button', { name: '打开 SSH 服务', exact: true }).click();
  let dlg = page.getByRole('dialog');
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('.plan li').first()).toContainText('SSH 服务');
  await expect(dlg.getByText('需要管理员权限。', { exact: true })).toBeVisible();
  expect(app.applyCallsFor('POST', '/api/local/service')).toHaveLength(0);
  await dlg.locator('footer button.pri, footer button.danger').click();
  await expect(dlg).toBeHidden();
  expect(app.applyCallsFor('POST', '/api/local/service')).toHaveLength(1);
  expect(app.applyCallsFor('POST', '/api/local/service')[0].body).toMatchObject({
    enabled: true,
    apply: true,
  });

  const masterSwitch = page.getByRole('switch', { name: /允许别(人|的电脑)连本机/ });
  await expect(masterSwitch).toBeChecked();
  await expect(page.getByRole('heading', { name: /能免密连进来的电脑/ })).toBeVisible();

  await masterSwitch.click();
  dlg = page.getByRole('dialog');
  await expect(dlg).toBeVisible();
  await expect(dlg.getByRole('button', { name: '取消', exact: true })).toBeFocused();
  await expect(dlg.getByText('需要管理员权限。', { exact: true })).toBeVisible();

  await dlg.locator('footer button.pri, footer button.danger').click();
  await expect(dlg).toBeHidden();
  await expect(page.getByRole('heading', { name: 'SSH 服务未开启', exact: true })).toBeVisible();
  expect(app.applyCallsFor('POST', '/api/local/service').at(-1).body).toMatchObject({
    enabled: false,
    apply: true,
  });
});

test('AC-001 I7 本机是 Mac：不提供任何开关，引导打开系统设置并在切回页面时自动刷新', async ({ page, app }) => {
  app.setLocal({
    platform: 'macos',
    computer: 'MAC-STUDIO',
    user: 'design',
    ips: [{ addr: MAC_IP, label: '局域网 · 推荐', preferred: true }],
    service: {
      installed: true,
      running: false,
      port: 22,
      managedBy: 'system-settings',
    },
    passwordLogin: true,
    peers: [],
    keys: [],
  });

  await app.openInbound(page);
  await expect(page.getByRole('switch')).toHaveCount(0);
  await expect(page.getByText('Mac 需在「系统设置」里开启远程登录', { exact: true })).toBeVisible();
  await expect(page.getByText('未开启', { exact: true })).toBeVisible();

  const openSettingsBtn = page.getByRole('button', { name: '打开「系统设置 → 共享」', exact: true });
  await expect(openSettingsBtn).toBeVisible();
  const settingsOpened = page.waitForResponse(response =>
    response.url() === app.baseUrl + '/api/local/system-settings' &&
    response.request().method() === 'POST' &&
    response.ok(),
  );
  await openSettingsBtn.click();
  await settingsOpened;
  expect(app.systemSettingsCalls).toHaveLength(1);

  app.patchLocal({
    service: { installed: true, running: true, port: 22, managedBy: 'system-settings' },
  });
  await page.evaluate(() => {
    window.dispatchEvent(new Event('focus'));
  });

  await expect(page.getByText('已开启', { exact: true })).toBeVisible();
  await expect(page.getByText(`ssh design@${MAC_IP}`, { exact: true })).toBeVisible();
  await expect(page.getByRole('switch')).toHaveCount(0);
  expect(app.systemSettingsCalls).toHaveLength(1);
});
