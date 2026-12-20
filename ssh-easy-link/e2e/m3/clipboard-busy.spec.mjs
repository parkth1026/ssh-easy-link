import {
  MARKER_PW,
  TARGET_FP,
  TARGET_IP,
  expect,
  test,
} from './fixtures.mjs';

test('AC-006 P1 引导命令复制遇到剪贴板被占用：提示占用进程名并显示可全选手动复制框', async ({ page, app }) => {
  app.setClipboardBusy('rdpclip.exe');

  await app.open(page);
  await page.getByRole('button', { name: '连一台新电脑' }).first().click();
  const remoteCard = page.getByRole('region', { name: '对方电脑操作' });
  await expect(remoteCard).toBeVisible();

  await remoteCard.getByRole('button', { name: '复制命令', exact: true }).click();

  await expect(remoteCard).toContainText('rdpclip.exe');
  await expect(remoteCard).toContainText('只在一个工具中开启同步');
  const manualBox = remoteCard.getByRole('textbox', { name: /手动复制/ });
  await expect(manualBox).toBeVisible();
  await expect(manualBox).toHaveAttribute('readonly', '');
  const fullValue = await manualBox.inputValue();
  expect(fullValue).toContain('powershell -nop -ep Bypass');
  expect(fullValue).toContain('Write-Host');

  await manualBox.click();
  const selectedLength = await manualBox.evaluate(el => (
    el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
      ? (el.selectionEnd ?? 0) - (el.selectionStart ?? 0)
      : 0
  ));
  expect(selectedLength).toBe(fullValue.length);
});

test('AC-006 P6 完成页写剪贴板遇到被占用：提示占用进程名并显示可全选 ssh 命令框', async ({ page, app }) => {
  app.setClipboardBusy('UU远程.exe');
  app.setProbe({ ready: true, detectedOs: 'windows', hostKey: { fingerprint: TARGET_FP } });

  await app.open(page);
  await page.getByRole('button', { name: '连一台新电脑' }).first().click();
  const mineCard = page.getByRole('region', { name: '在这台电脑填写对方信息' });

  await mineCard.getByLabel(/对方地址/).fill(TARGET_IP);
  await expect(page.getByText('✓ SSH 已就绪')).toBeVisible();
  await mineCard.getByLabel(/对方登录账号/).fill('Administrator');
  await mineCard.getByPlaceholder('对方电脑的开机/登录密码', { exact: true }).fill(MARKER_PW);
  await mineCard.getByRole('button', { name: /开始连接/ }).click();

  const expectedAlias = 'win-192-0-2-20';
  await expect(page.getByRole('heading', { level: 2, name: `已连好「${expectedAlias}」` })).toBeVisible();
  await expect(page.locator('main')).toContainText('UU远程.exe');
  await expect(page.getByRole('button', { name: '已复制', exact: true })).toHaveCount(0);

  const manualBox = page.getByRole('textbox', { name: /手动复制/ });
  await expect(manualBox).toBeVisible();
  await expect(manualBox).toHaveAttribute('readonly', '');
  await expect(manualBox).toHaveValue(`ssh ${expectedAlias}`);

  await manualBox.click();
  const selectedLength = await manualBox.evaluate(el => (
    el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
      ? (el.selectionEnd ?? 0) - (el.selectionStart ?? 0)
      : 0
  ));
  expect(selectedLength).toBe(`ssh ${expectedAlias}`.length);
  await expect(page.locator('.manual-fallback')).toContainText('只在一个工具中开启同步');
  const retry = page.getByRole('button', { name: '复制', exact: true });
  app.setClipboardFailure('timeout');
  await retry.click();
  await expect(page.locator('.manual-fallback')).toContainText('超时');
  await expect(page.locator('.manual-fallback')).not.toContainText(/占用|同步/);
  await expect(manualBox).toHaveValue(`ssh ${expectedAlias}`);
  expect(app.clipboardCalls).toHaveLength(0);
  app.setClipboardFailure(null);
  await retry.click();
  await expect(manualBox).toHaveCount(0);
  expect(app.clipboardCalls).toHaveLength(1);
  await app.assertZeroMarkerLeak(page);
});

for (const reason of ['failed', 'timeout', 'busy']) {
  test(`Automatic copy: ${reason} keeps the SSH command available`, async ({ page, app }) => {
    app.setClipboardFailure(reason);
    app.setProbe({ ready: true, detectedOs: 'windows', hostKey: { fingerprint: TARGET_FP } });
    await app.open(page);
    await page.getByRole('button', { name: '连一台新电脑' }).first().click();
    await page.locator('#pair-ip').fill(TARGET_IP);
    await expect(page.getByText('✓ SSH 已就绪')).toBeVisible();
    await page.locator('#pair-user').fill('sel_nonexistent_probe_user');
    await page.locator('#pair-pw').fill(MARKER_PW);
    await page.locator('#start-pair').click();
    const fallback = page.locator('.manual-fallback');
    await expect(fallback.getByRole('textbox')).toHaveValue('ssh win-192-0-2-20');
    if (reason === 'busy') {
      await expect(fallback).toContainText('只在一个工具中开启同步');
    } else {
      await expect(fallback).not.toContainText(/占用|同步/);
      await expect(fallback).toContainText(reason === 'timeout' ? '超时' : '无法写入');
    }
    expect(app.clipboardCalls).toHaveLength(0);
    await app.assertZeroMarkerLeak(page);
  });
}
