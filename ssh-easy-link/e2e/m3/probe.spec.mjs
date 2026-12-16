import {
  LOCAL_IP,
  TARGET_FP,
  TARGET_IP,
  expect,
  test,
} from './fixtures.mjs';

async function openPairWorkspace(page, app) {
  await app.open(page);
  await page.getByRole('button', { name: '连一台新电脑' }).first().click();
  await expect(page.getByRole('heading', { level: 1, name: '连一台新电脑' })).toBeVisible();
}

async function assertNoHorizontalOverflow(page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

test('P1 / P1l / P1m：双卡拓扑、A/B 徽标、三系统引导切换与全屏半屏布局', async ({ page, app }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openPairWorkspace(page, app);

  const mineCard = page.getByRole('region', { name: '在这台电脑填写对方信息' });
  const remoteCard = page.getByRole('region', { name: '对方电脑操作' });
  await expect(mineCard).toBeVisible();
  await expect(remoteCard).toBeVisible();
  await expect(mineCard).toContainText('这台电脑（我）');
  await expect(mineCard).toContainText(LOCAL_IP);
  await expect(mineCard).toContainText('以下全填【对方电脑】的信息');
  await expect(remoteCard).toContainText('对方电脑（要连的）');
  await expect(remoteCard).toContainText('去这台操作');

  await expect(mineCard.getByLabel(/对方地址/)).toBeVisible();
  await expect(mineCard.getByLabel(/对方登录账号/)).toBeVisible();
  const passwordInput = mineCard.getByPlaceholder('对方电脑的开机/登录密码', { exact: true });
  await expect(passwordInput).toHaveAttribute('type', 'password');
  await mineCard.getByRole('button', { name: '显示', exact: true }).click();
  await expect(passwordInput).toHaveAttribute('type', 'text');
  await mineCard.getByRole('button', { name: '隐藏', exact: true }).click();
  await expect(passwordInput).toHaveAttribute('type', 'password');

  const mineBoxWide = await mineCard.boundingBox();
  const remoteBoxWide = await remoteCard.boundingBox();
  expect(mineBoxWide.x + mineBoxWide.width).toBeLessThanOrEqual(remoteBoxWide.x + 2);
  await assertNoHorizontalOverflow(page);

  await expect(remoteCard).toContainText('powershell -nop -ep Bypass');
  await expect(remoteCard).toContainText('安装 OpenSSH');
  await expect(remoteCard).toContainText('配置并开启 SSH');
  await remoteCard.getByRole('button', { name: '复制命令 安装 OpenSSH', exact: true }).click();
  await expect.poll(() => app.clipboardCalls.length).toBe(1);
  expect(app.clipboardCalls[0]).toMatchObject({
    purpose: 'bootstrap',
    os: 'windows',
    port: 22,
    step: 'install',
  });
  expect(app.clipboardCalls[0].formats).toEqual(
    expect.arrayContaining(['CanIncludeInClipboardHistory=0', 'CanUploadToCloudClipboard=0']),
  );

  await remoteCard.getByRole('button', { name: '复制命令 配置并开启 SSH', exact: true }).click();
  await expect.poll(() => app.clipboardCalls.length).toBe(2);
  expect(app.clipboardCalls[1]).toMatchObject({
    purpose: 'bootstrap',
    os: 'windows',
    port: 22,
    step: 'config',
  });

  const osGroup = remoteCard.getByRole('radiogroup', { name: '对方系统' });
  await osGroup.getByText('Linux', { exact: true }).click();
  await expect(remoteCard).toContainText('sudo sh -c');
  await remoteCard.getByRole('button', { name: '复制命令 安装并开启 SSH', exact: true }).click();
  await expect.poll(() => app.clipboardCalls.length).toBe(3);
  expect(app.clipboardCalls[2]).toMatchObject({
    purpose: 'bootstrap',
    os: 'linux',
    port: 22,
    step: 'setup',
  });

  await osGroup.getByText('Mac', { exact: true }).click();
  await expect(remoteCard).toContainText('打开系统设置');
  await expect(remoteCard).toContainText('开「远程登录」');
  await expect(remoteCard.getByRole('button', { name: /复制命令/ })).toHaveCount(0);

  await page.setViewportSize({ width: 700, height: 800 });
  const mineBoxHalf = await mineCard.boundingBox();
  const remoteBoxHalf = await remoteCard.boundingBox();
  expect(remoteBoxHalf.y + remoteBoxHalf.height).toBeLessThanOrEqual(mineBoxHalf.y + 4);
  await assertNoHorizontalOverflow(page);
});

test('AC-002 P3 → P2：填完地址 0.5 秒内探测、未就绪每 1.5 秒轮询、就绪后自动纠偏系统并折起右卡', async ({ page, app }) => {
  app.setProbeSequence([
    { ready: false, reason: 'PORT_CLOSED' },
    { ready: false, reason: 'PASSWORD_DISABLED' },
    { ready: true, detectedOs: 'linux', hostKey: { fingerprint: TARGET_FP } },
  ]);

  await openPairWorkspace(page, app);
  const mineCard = page.getByRole('region', { name: '在这台电脑填写对方信息' });
  const remoteCard = page.getByRole('region', { name: '对方电脑操作' });

  const typedAt = Date.now();
  await mineCard.getByLabel(/对方地址/).fill(`${TARGET_IP}:2222`);

  await expect.poll(() => app.probeCalls.length, { timeout: 1_200 }).toBeGreaterThanOrEqual(1);
  expect(app.probeCalls[0]).toMatchObject({ ip: TARGET_IP, port: 2222 });
  expect(app.probeCalls[0].at - typedAt).toBeLessThan(950);

  await expect(remoteCard).toContainText('检测中');
  await expect(remoteCard).toContainText(`${TARGET_IP}:2222`);
  await expect(mineCard).toContainText('等待对方就绪');
  const startBtn = mineCard.locator('#start-pair');
  await expect(startBtn).toBeDisabled();
  await expect(startBtn).toContainText('等待右侧命令执行完毕');

  await mineCard.getByLabel(/对方登录账号/).fill('ubuntu');

  await expect.poll(() => app.probeCalls.length, { timeout: 6_000 }).toBeGreaterThanOrEqual(3);
  const pollGapMs = app.probeCalls[1].at - app.probeCalls[0].at;
  expect(pollGapMs).toBeGreaterThanOrEqual(1_100);
  expect(pollGapMs).toBeLessThanOrEqual(2_400);

  await expect(remoteCard).toBeHidden();
  await expect(page.getByText('✓ SSH 已就绪')).toBeVisible();
  await expect(page.getByText(`${TARGET_IP}:2222`)).toBeVisible();
  await expect(mineCard).toContainText('对方已就绪');
  await expect(mineCard).toContainText('linux-192-0-2-20');
  await expect(startBtn).toBeDisabled();
  await expect(startBtn).toContainText('填完账号与密码后开始连接');

  await mineCard.getByPlaceholder('对方电脑的开机/登录密码', { exact: true }).fill('TestOnlyPw_123');
  await expect(startBtn).toBeEnabled();
  await expect(startBtn).toContainText('开始连接');

  await mineCard.locator('summary', { hasText: '高级：对方身份指纹' }).click();
  await expect(mineCard).toContainText('SHA256: q3Vb 8w1m');

  await page.getByRole('button', { name: '看命令', exact: true }).click();
  await expect(remoteCard).toBeVisible();
  await expect(remoteCard).toContainText('sudo sh -c');
});

test('左右双卡单一真源同步：初始按本机网段显示示例且无假 IP 192.168.1.220，填完左卡后右卡实时切换为核对态', async ({ page, app }) => {
  app.setProbe({ ready: false, reason: 'PORT_CLOSED' });
  await openPairWorkspace(page, app);

  const mineCard = page.getByRole('region', { name: '在这台电脑填写对方信息' });
  const remoteCard = page.getByRole('region', { name: '对方电脑操作' });

  await expect(page.locator('body')).not.toContainText('192.168.1.220');
  await expect(remoteCard).toContainText('对方窗口跑完会显示（示例）');
  await expect(remoteCard).toContainText('192.0.2.x');
  await expect(mineCard.getByLabel(/对方地址/)).toHaveAttribute('placeholder', '192.0.2.220');

  await mineCard.getByLabel(/对方地址/).fill(`${TARGET_IP}:2222`);
  await mineCard.getByLabel(/对方登录账号/).fill('ubuntu');

  await expect(remoteCard).toContainText('对方窗口跑完请核对');
  await expect(remoteCard.locator('.see')).toContainText(`${TARGET_IP}:2222`);
  await expect(remoteCard.locator('.see')).toContainText('ubuntu');
  await expect(remoteCard.locator('.see')).toContainText('左侧 A / B 已填好');
  await expect(page.locator('body')).not.toContainText('192.168.1.220');
});
