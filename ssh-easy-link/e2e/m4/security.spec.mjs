import { test, expect, PRIMARY_IP, uacCancelledReport } from './fixtures.mjs';

test('AC-002 I3b 零授权钥匙拦截：关闭密码登录直接红框阻断，不出可执行按钮且零 apply:true', async ({ page, app }) => {
  app.patchLocal({ keys: [], passwordLogin: true });

  await app.openInbound(page);
  const pwSwitch = page.getByRole('switch', { name: '允许密码登录' });
  await expect(pwSwitch).toBeChecked();

  await pwSwitch.click();
  const dlg = page.getByRole('dialog');
  await expect(dlg).toBeVisible();
  await expect(dlg.getByRole('heading', { name: '还不能关闭密码登录', exact: true })).toBeVisible();
  await expect(dlg.locator('.banner.bad')).toContainText('目前没有免密钥匙');
  await expect(dlg.locator('.banner.bad')).toContainText('请先添加至少一把钥匙');

  const footerButtons = dlg.locator('footer button');
  await expect(footerButtons).toHaveCount(1);
  const ackBtn = dlg.getByRole('button', { name: '知道了', exact: true });
  await expect(ackBtn).toBeFocused();

  await ackBtn.click();
  await expect(dlg).toBeHidden();
  await expect(pwSwitch).toBeChecked();
  expect(app.applyCallsFor('POST', '/api/local/password-login')).toHaveLength(0);
});

test('AC-002 / AC-004 I3 关闭密码登录与用户取消 UAC：默认聚焦取消，取消确认提示零改动且可复制完整报告', async ({ page, app }) => {
  await app.openInbound(page);
  const pwSwitch = page.getByRole('switch', { name: '允许密码登录' });
  await expect(pwSwitch).toBeChecked();

  app.setRoute(
    'POST',
    '/api/local/password-login',
    () => uacCancelledReport('password-login'),
    'apply',
  );

  await pwSwitch.click();
  let dlg = page.getByRole('dialog');
  await expect(dlg).toBeVisible();
  await expect(dlg.getByRole('heading', { name: '关闭本机密码登录？', exact: true })).toBeVisible();
  await expect(dlg.getByText('关闭后，仅上面列出的 2 台电脑可免密连入本机。', { exact: true })).toBeVisible();
  await expect(dlg.locator('.plan li')).toHaveText([
    'sshd_config：PasswordAuthentication no（先自动备份）',
    '重启 SSH 服务并自检',
  ]);
  await expect(dlg.getByText('需要管理员权限。', { exact: true })).toBeVisible();
  await expect(dlg.getByRole('button', { name: '取消', exact: true })).toBeFocused();

  await dlg.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(dlg).toBeHidden();

  const alertBanner = page.locator('.banner.bad');
  await expect(alertBanner).toContainText('你取消了管理员确认，什么都没有改。');
  await expect(pwSwitch).toBeChecked();

  await alertBanner.getByRole('button', { name: '复制问题详情', exact: true }).click();
  const copiedReport = JSON.parse(app.clipboardCalls.at(-1)?.text ?? '{}');
  expect(copiedReport.SchemaVersion).toBe(2);
  expect(JSON.stringify(copiedReport)).toContain('你取消了管理员确认，什么都没有改。');

  app.clearRoute('POST', '/api/local/password-login', 'apply');
  await pwSwitch.click();
  dlg = page.getByRole('dialog');
  await expect(dlg).toBeVisible();
  await dlg.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(dlg).toBeHidden();

  await expect(pwSwitch).not.toBeChecked();
  expect(app.applyCallsFor('POST', '/api/local/password-login').at(-1).body).toEqual({
    enabled: false,
    apply: true,
  });
});

test('AC-002 I4 允许哪些电脑连本机：非法 IP 原位拦截，确认带盾牌计划后更新防火墙来源范围', async ({ page, app }) => {
  await app.openInbound(page);
  const peersRow = page.locator('.row').filter({ has: page.getByText('允许哪些电脑连') });
  await expect(peersRow).toContainText('同网络任何电脑');

  await peersRow.getByRole('button', { name: '修改', exact: true }).click();
  let dlg = page.getByRole('dialog');
  await expect(dlg).toBeVisible();
  await expect(dlg.getByRole('heading', { name: '允许哪些电脑连本机', exact: true })).toBeVisible();

  await dlg.getByRole('radio', { name: '仅允许以下 IP' }).check();
  const peersInput = dlg.getByLabel('允许的 IP（逗号分隔）');
  const saveBtn = dlg.getByRole('button', { name: '保存', exact: true });

  await peersInput.fill('999.999.1.1');
  await expect(peersInput).toHaveAttribute('aria-invalid', 'true');
  await expect(saveBtn).toBeDisabled();
  expect(app.applyCallsFor('POST', '/api/local/peers')).toHaveLength(0);

  await peersInput.fill(`${PRIMARY_IP}, 192.0.2.40`);
  await expect(peersInput).not.toHaveAttribute('aria-invalid', 'true');
  await expect(dlg.locator('.plan')).toContainText('WindowsSshLink-Any-22');
  await expect(dlg.getByText('需要管理员权限。', { exact: true })).toBeVisible();
  await expect(saveBtn).toBeEnabled();

  await saveBtn.click();
  await expect(dlg).toBeHidden();
  expect(app.applyCallsFor('POST', '/api/local/peers')).toHaveLength(1);
  expect(app.applyCallsFor('POST', '/api/local/peers')[0].body).toEqual({
    peers: [PRIMARY_IP, '192.0.2.40'],
    apply: true,
  });
  await expect(peersRow).toContainText(PRIMARY_IP);
  await expect(peersRow).toContainText('192.0.2.40');

  await peersRow.getByRole('button', { name: '修改', exact: true }).click();
  dlg = page.getByRole('dialog');
  await dlg.getByRole('radio', { name: '同网络任何电脑' }).check();
  await expect(dlg.locator('.plan')).toContainText('同网络任何电脑');
  await dlg.getByRole('button', { name: '保存', exact: true }).click();
  await expect(dlg).toBeHidden();
  await expect(peersRow).toContainText('同网络任何电脑');
});

test('AC-002 I9 修改本机 SSH 端口：非法端口原位阻止，确认带盾牌计划后同步更新端口与连接命令', async ({ page, app }) => {
  await app.openInbound(page);
  const portRow = page.locator('.row').filter({ has: page.getByText(/^端口\s*$/) });
  await expect(portRow).toContainText('22');

  await portRow.getByRole('button', { name: '修改', exact: true }).click();
  const dlg = page.getByRole('dialog');
  await expect(dlg).toBeVisible();
  await expect(dlg.getByRole('heading', { name: '修改本机 SSH 端口', exact: true })).toBeVisible();

  const portInput = dlg.getByLabel('新端口');
  const saveBtn = dlg.getByRole('button', { name: '保存并重启', exact: true });

  await portInput.fill('70000');
  await expect(portInput).toHaveAttribute('aria-invalid', 'true');
  await expect(saveBtn).toBeDisabled();
  expect(app.applyCallsFor('POST', '/api/local/port')).toHaveLength(0);

  await portInput.fill('2222');
  await expect(portInput).not.toHaveAttribute('aria-invalid', 'true');
  await expect(dlg.locator('.plan li')).toHaveText([
    'sshd_config：Port 2222（先自动备份）',
    '新建防火墙规则 WindowsSshLink-Any-2222',
    '重启 SSH 并自检（已配对设备需同步改端口）',
  ]);
  await expect(dlg.getByText('需要管理员权限。', { exact: true })).toBeVisible();
  await expect(saveBtn).toBeEnabled();

  await saveBtn.click();
  await expect(dlg).toBeHidden();
  expect(app.applyCallsFor('POST', '/api/local/port')).toHaveLength(1);
  expect(app.applyCallsFor('POST', '/api/local/port')[0].body).toEqual({
    port: 2222,
    apply: true,
  });
  await expect(page.getByText('SSH 运行中 · 端口 2222', { exact: true })).toBeVisible();
  await expect(page.getByText(`ssh -p 2222 xiaoming@${PRIMARY_IP}`, { exact: true })).toBeVisible();
  await expect(portRow).toContainText('2222');
});

test('AC-002 开机自动启动：切换前先弹带盾牌计划，取消不执行，确认后更新开关状态', async ({ page, app }) => {
  await app.openInbound(page);
  const autoSwitch = page.getByRole('switch', { name: '开机自动启动' });
  await expect(autoSwitch).toBeChecked();

  await autoSwitch.click();
  let dlg = page.getByRole('dialog');
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('.plan li')).toHaveCount(1);
  await expect(dlg.getByText('需要管理员权限。', { exact: true })).toBeVisible();

  await dlg.getByRole('button', { name: '取消', exact: true }).click();
  await expect(dlg).toBeHidden();
  await expect(autoSwitch).toBeChecked();
  expect(app.applyCallsFor('POST', '/api/local/autostart')).toHaveLength(0);

  await autoSwitch.click();
  dlg = page.getByRole('dialog');
  await expect(dlg).toBeVisible();
  await dlg.locator('footer button.pri, footer button.danger').click();
  await expect(dlg).toBeHidden();
  await expect(autoSwitch).not.toBeChecked();
  expect(app.applyCallsFor('POST', '/api/local/autostart')).toHaveLength(1);
  expect(app.applyCallsFor('POST', '/api/local/autostart')[0].body).toEqual({
    enabled: false,
    apply: true,
  });
});
