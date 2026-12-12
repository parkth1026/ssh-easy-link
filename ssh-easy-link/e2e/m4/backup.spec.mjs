import {
  test,
  expect,
  DEFAULT_BACKUPS,
  blockExternalRequests,
  assertNoHorizontalScroll,
} from './fixtures.mjs';

test('AC-005 B1 备份列表：按时间倒序列出做了什么与文件，v1 标「只能查看」且无恢复按钮，全屏与半屏无横向滚动', async ({ page, app }) => {
  const external = await blockExternalRequests(page, app);
  await page.setViewportSize({ width: 1280, height: 800 });
  await app.openBackups(page);

  await expect(page.getByText('每次改文件前都会自动备份。', { exact: true })).toBeVisible();
  await expect(page.getByText('仅恢复配置文件，不是系统还原。', { exact: true })).toBeVisible();

  const rows = page.locator('.card .row');
  await expect(rows).toHaveCount(DEFAULT_BACKUPS.length);

  await expect(rows.nth(0)).toContainText('配对「win-192-0-2-220」');
  await expect(rows.nth(0)).toContainText('~/.ssh/config、~/.ssh/known_hosts');
  await expect(rows.nth(0).getByRole('button', { name: '恢复', exact: true })).toBeVisible();

  await expect(rows.nth(1)).toContainText('关闭本机密码登录');
  await expect(rows.nth(1)).toContainText('sshd_config');
  await expect(rows.nth(1).getByRole('button', { name: '恢复', exact: true })).toBeVisible();

  await expect(rows.nth(2)).toContainText('sshd_config');
  await expect(rows.nth(2).getByText('只能查看', { exact: true })).toBeVisible();
  await expect(rows.nth(2).getByRole('button', { name: '恢复', exact: true })).toHaveCount(0);

  await assertNoHorizontalScroll(page);
  await page.setViewportSize({ width: 700, height: 800 });
  await assertNoHorizontalScroll(page);
  expect(external).toEqual([]);
});

test('AC-005 B2 恢复确认：先弹计划并明示「不是系统还原」，默认聚焦取消，按备份内容提示管理员权限并执行恢复', async ({ page, app }) => {
  await app.openBackups(page);
  const rows = page.locator('.card .row');

  await rows.nth(0).getByRole('button', { name: '恢复', exact: true }).click();
  let dlg = page.getByRole('dialog');
  await expect(dlg).toBeVisible();
  await expect(dlg.getByRole('heading', { name: /恢复到「.*」以前？/ })).toBeVisible();
  await expect(dlg.locator('.plan li')).toHaveText(['~/.ssh/config', '~/.ssh/known_hosts']);
  await expect(dlg).toContainText('不是系统还原');
  await expect(dlg).toContainText('恢复前会先备份当前文件');
  await expect(dlg.getByText('需要管理员权限。', { exact: true })).toHaveCount(0);
  await expect(dlg.getByRole('button', { name: '取消', exact: true })).toBeFocused();

  await dlg.getByRole('button', { name: '取消', exact: true }).click();
  await expect(dlg).toBeHidden();
  expect(app.restoreCalls).toHaveLength(0);

  await rows.nth(1).getByRole('button', { name: '恢复', exact: true }).click();
  dlg = page.getByRole('dialog');
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('.plan li')).toHaveText(['sshd_config']);
  await expect(dlg).toContainText('不是系统还原');
  await expect(dlg.getByText('需要管理员权限。', { exact: true })).toBeVisible();
  await expect(dlg.getByRole('button', { name: '取消', exact: true })).toBeFocused();

  await dlg.getByRole('button', { name: '恢复', exact: true }).click();
  await expect(dlg).toBeHidden();

  expect(app.restoreCalls).toEqual([{ id: '20261208-102200', files: ['sshd_config'] }]);
  expect(app.applyCallsFor('POST', '/api/backups/20261208-102200/restore')).toHaveLength(1);
});

test('恢复终端偏好后侧栏立即回读，取消恢复则保留当前值', async ({page, app}) => {
  app.setBackups([{...DEFAULT_BACKUPS[0], what: '修改本机默认终端', files: ['~/terminal-shell.txt']}]);
  await page.route('**/api/me/shell', route => route.fulfill({
    json: {supported: true, shell: app.restoreCalls.length ? 'auto' : 'pwsh'},
  }));
  await app.openBackups(page);
  const settings = page.getByRole('button', {name: /^本机终端/});
  const restore = page.locator('.card .row').getByRole('button', {name: '恢复', exact: true});
  const dialog = page.getByRole('dialog');
  await expect(settings).toHaveAccessibleName('本机终端，PowerShell 7');
  await restore.click();
  await dialog.getByRole('button', {name: '取消'}).click();
  await expect(settings).toHaveAccessibleName('本机终端，PowerShell 7');
  await restore.click();
  await dialog.getByRole('button', {name: '恢复', exact: true}).click();
  await expect(settings).toHaveAccessibleName('本机终端，自动选择');
  expect(app.restoreCalls).toHaveLength(1);
});
