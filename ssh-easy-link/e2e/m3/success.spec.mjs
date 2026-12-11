import {
  ALIASES,
  MARKER_PW,
  TARGET_FP,
  TARGET_IP,
  expect,
  report,
  row,
  test,
} from './fixtures.mjs';

test('AC-005 P5 → P6 → O1：中文连接名完整配对、写防死锁剪贴板、关回临时密码登录并衔接终端与列表', async ({ page, app }) => {
  const customAlias = '办公室新电脑';
  app.setProbe({ ready: true, detectedOs: 'windows', hostKey: { fingerprint: TARGET_FP } });
  app.holdLink();

  await app.open(page);
  await page.getByRole('button', { name: '连一台新电脑' }).first().click();
  const mineCard = page.getByRole('region', { name: '在这台电脑填写对方信息' });

  await mineCard.getByLabel(/对方地址/).fill(TARGET_IP);
  await expect(page.getByText('✓ SSH 已就绪')).toBeVisible();
  await mineCard.getByLabel(/对方登录账号/).fill('Administrator');
  await mineCard.getByPlaceholder('对方电脑的开机/登录密码', { exact: true }).fill(MARKER_PW);

  await mineCard.getByRole('button', { name: '改名', exact: true }).click();
  await mineCard.getByLabel('给它起个名字').fill(customAlias);

  await mineCard.getByRole('button', { name: /开始连接/ }).click();
  await expect(page.getByRole('heading', { level: 2, name: '正在连接并放钥匙……' })).toBeVisible();
  expect(app.linkCalls).toHaveLength(1);
  expect(app.linkCalls[0]).toMatchObject({
    ip: TARGET_IP,
    port: 22,
    user: 'Administrator',
    alias: customAlias,
    os: 'windows',
    fingerprint: TARGET_FP,
    password: MARKER_PW,
  });

  app.releaseLink();

  await expect(page.getByRole('heading', { level: 2, name: `已连好「${customAlias}」` })).toBeVisible();
  await expect(page.getByText('✓ 免密已通')).toBeVisible();
  await expect(page.getByText('网络连通')).toBeVisible();
  await expect(page.getByText('免密码登录通过')).toBeVisible();
  await expect(page.getByText('对方账号核对通过')).toBeVisible();
  await expect(page.getByText('临时密码登录已关回')).toBeVisible();
  await expect(page.getByText('sshd 已重启')).toBeVisible();
  await expect(page.getByText(`ssh ${customAlias}`, { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '已复制', exact: true })).toBeVisible();

  expect(app.clipboardCalls).toContainEqual(
    expect.objectContaining({
      purpose: 'final',
      text: `ssh ${customAlias}`,
      formats: expect.arrayContaining(['ExcludeClipboardContentFromMonitorProcessing']),
    }),
  );
  expect(app.remoteAudit).toContainEqual(
    expect.objectContaining({
      alias: customAlias,
      tempPasswordLoginClosed: true,
      sshdRestarted: true,
    }),
  );

  await page.getByRole('button', { name: '现在连过去试试', exact: true }).click();
  await expect.poll(() => app.terminalCalls).toContain(`ssh ${customAlias}`);

  await page.getByRole('button', { name: '完成', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: '我能连的电脑' })).toBeVisible();
  const card = page.locator('.hrow', { has: page.getByRole('link', { name: customAlias, exact: true }) });
  await expect(card).toContainText('能连上');
  await app.assertZeroMarkerLeak(page);
});

test('P6「再连一台」清空上一台输入并回到初始双卡工作台', async ({ page, app }) => {
  app.setProbe({ ready: true, detectedOs: 'windows', hostKey: { fingerprint: TARGET_FP } });

  await app.open(page);
  await page.getByRole('button', { name: '连一台新电脑' }).first().click();
  const mineCard = page.getByRole('region', { name: '在这台电脑填写对方信息' });
  await mineCard.getByLabel(/对方地址/).fill(TARGET_IP);
  await mineCard.getByLabel(/对方登录账号/).fill('Administrator');
  await mineCard.getByPlaceholder('对方电脑的开机/登录密码', { exact: true }).fill(MARKER_PW);
  await mineCard.getByRole('button', { name: /开始连接/ }).click();

  await expect(page.getByRole('heading', { level: 2, name: '已连好「win-192-0-2-20」' })).toBeVisible();
  await page.getByRole('button', { name: '再连一台', exact: true }).click();

  await expect(page.getByRole('region', { name: '对方电脑操作' })).toBeVisible();
  await expect(page.getByLabel(/对方地址/)).toHaveValue('');
  await expect(page.getByLabel(/对方登录账号/)).toHaveValue('');
  await expect(page.getByPlaceholder('对方电脑的开机/登录密码', { exact: true })).toHaveValue('');
  await app.assertZeroMarkerLeak(page);
});

test('O13 → O14：免密失效重新配对执行闭环（密码错原位清空重试，成功后恢复能连上）', async ({ page, app }) => {
  const alias = ALIASES.auth;
  let attempts = 0;
  app.setApply(alias, 'repair', async () => {
    attempts += 1;
    if (attempts === 1) {
      return report('repair', true, [
        row('密码认证', 'FAIL', '密码不对，或者账号不存在。'),
      ], { retry: 'password' });
    }
    return report('repair', true, [
      row('TCP', 'PASS', '192.0.2.77:22 已连通'),
      row('公钥放置', 'PASS', '已重新放入公钥并修复权限'),
      row('公钥认证', 'PASS', 'publickey'),
      row('恢复密码登录', 'PASS', 'sshd 已重启'),
    ], { alias, passwordLoginRestored: true, sshdRestarted: true });
  });

  await app.open(page);
  await page.locator('.hrow', { has: page.getByRole('link', { name: alias, exact: true }) })
    .getByRole('link', { name: alias, exact: true })
    .click();
  await page.getByRole('button', { name: '重新配对', exact: true }).click();

  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: `重新配对「${alias}」` })).toBeVisible();
  await expect.poll(() => app.repairCalls.filter(item => !item.apply).length).toBe(1);
  expect(app.repairCalls[0]).toMatchObject({ alias, apply: false, hasPassword: false });

  const pwInput = dialog.getByPlaceholder('只用一次，不保存', { exact: true });
  await pwInput.fill('WrongAttempt_1');
  await dialog.getByRole('button', { name: '开始重新配对', exact: true }).click();

  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(/密码不对/);
  await expect(pwInput).toHaveValue('');
  await expect(pwInput).toBeFocused();

  await pwInput.fill(MARKER_PW);
  await dialog.getByRole('button', { name: '开始重新配对', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('.ph')).toContainText('能连上');
  expect(app.remoteAudit).toContainEqual(
    expect.objectContaining({
      alias,
      tempPasswordLoginClosed: true,
      sshdRestarted: true,
    }),
  );
  await app.assertZeroMarkerLeak(page);
});
