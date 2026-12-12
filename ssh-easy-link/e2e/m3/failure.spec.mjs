import {
  ALIASES,
  LOCAL_IP,
  MARKER_PW,
  TARGET_FP,
  TARGET_IP,
  expect,
  report,
  row,
  test,
} from './fixtures.mjs';

async function openPairWorkspace(page, app) {
  await app.open(page);
  await page.getByRole('button', { name: '连一台新电脑' }).first().click();
  await expect(page.getByRole('heading', { level: 1, name: '连一台新电脑' })).toBeVisible();
}

test('P4a：本机 IP、非法端口、重名与非法连接名原位标红并阻止提交', async ({ page, app }) => {
  await openPairWorkspace(page, app);
  const mineCard = page.getByRole('region', { name: '在这台电脑填写对方信息' });
  const ipInput = mineCard.getByLabel(/对方地址/);
  const userInput = mineCard.getByLabel(/对方登录账号/);
  const pwInput = mineCard.getByPlaceholder('对方电脑的开机/登录密码', { exact: true });

  await ipInput.fill(LOCAL_IP);
  await userInput.fill('Administrator');
  await pwInput.fill(MARKER_PW);
  await expect(ipInput).toHaveAttribute('aria-invalid', 'true');
  await expect(mineCard).toContainText('这是本机地址，请填对方电脑的。');
  await mineCard.locator('#start-pair, button:has-text("开始连接"), button:has-text("立即尝试连接")').first().click({ force: true });
  expect(app.linkCalls).toHaveLength(0);

  await ipInput.fill(`${TARGET_IP}:70000`);
  await expect(ipInput).toHaveAttribute('aria-invalid', 'true');
  await expect(mineCard).toContainText(/端口/);
  expect(app.linkCalls).toHaveLength(0);

  await ipInput.fill(TARGET_IP);
  await expect(ipInput).not.toHaveAttribute('aria-invalid', 'true');

  await mineCard.getByRole('button', { name: '改名', exact: true }).click();
  const aliasInput = mineCard.getByLabel('给它起个名字');
  await aliasInput.fill(ALIASES.raw);
  await expect(aliasInput).toHaveAttribute('aria-invalid', 'true');
  await expect(mineCard).toContainText(/已被占用|已存在/);
  await mineCard.locator('#start-pair, button:has-text("开始连接"), button:has-text("立即尝试连接")').first().click({ force: true });
  expect(app.linkCalls).toHaveLength(0);

  await aliasInput.fill('bad*alias');
  await expect(aliasInput).toHaveAttribute('aria-invalid', 'true');
  expect(app.linkCalls).toHaveLength(0);
  await app.assertZeroMarkerLeak(page);
});

test('P4b：端口未通时明示「密码未发送」，保留双卡并可切入自动等待', async ({ page, app }) => {
  app.setProbe({ ready: false, reason: 'PORT_CLOSED' });
  app.setLinkResult(
    report('link', true, [
      row('TCP', 'FAIL', `连不上 ${TARGET_IP}:22（密码未发送）。`),
    ], { retry: 'bootstrap' }),
  );

  await openPairWorkspace(page, app);
  const mineCard = page.getByRole('region', { name: '在这台电脑填写对方信息' });
  const remoteCard = page.getByRole('region', { name: '对方电脑操作' });

  await mineCard.getByLabel(/对方地址/).fill(TARGET_IP);
  await mineCard.getByLabel(/对方登录账号/).fill('Administrator');
  await mineCard.getByPlaceholder('对方电脑的开机/登录密码', { exact: true }).fill(MARKER_PW);
  await expect(mineCard.locator('#start-pair')).toBeDisabled();
  await expect(mineCard.getByRole('button', { name: '强制尝试一次', exact: true })).toBeVisible();
  await mineCard.getByRole('button', { name: '强制尝试一次', exact: true }).click();

  const alert = mineCard.getByRole('alert');
  await expect(alert).toContainText(`连不上 ${TARGET_IP}:22（密码未发送）`);
  await expect(remoteCard).toBeVisible();
  await expect(remoteCard).toContainText('未就绪');

  const beforeAutoWait = app.probeCalls.length;
  await alert.getByRole('button', { name: '自动等待', exact: true }).click();
  await expect(remoteCard).toContainText('检测中');
  await expect.poll(() => app.probeCalls.length).toBeGreaterThan(beforeAutoWait);
  await app.assertZeroMarkerLeak(page);
});

test('P4c：密码错误时保留地址与账号，清空密码框并自动聚焦', async ({ page, app }) => {
  app.setProbe({ ready: true, detectedOs: 'windows', hostKey: { fingerprint: TARGET_FP } });
  app.setLinkResult(
    report('link', true, [
      row('TCP', 'PASS', `${TARGET_IP}:22 已连通`),
      row('密码认证', 'FAIL', '密码不对，或者账号不存在。'),
    ], { retry: 'password' }),
  );

  await openPairWorkspace(page, app);
  const mineCard = page.getByRole('region', { name: '在这台电脑填写对方信息' });
  const ipInput = mineCard.getByLabel(/对方地址/);
  const userInput = mineCard.getByLabel(/对方登录账号/);
  const pwInput = mineCard.getByPlaceholder('对方电脑的开机/登录密码', { exact: true });

  await ipInput.fill(TARGET_IP);
  await expect(page.getByText('✓ SSH 已就绪')).toBeVisible();
  await userInput.fill('Administrator');
  await pwInput.fill(MARKER_PW);
  await mineCard.getByRole('button', { name: /开始连接/ }).click();

  const alert = mineCard.getByRole('alert');
  await expect(alert).toContainText(/密码不对/);
  await expect(ipInput).toHaveValue(TARGET_IP);
  await expect(userInput).toHaveValue('Administrator');
  await expect(pwInput).toHaveValue('');
  await expect(pwInput).toBeFocused();
  await app.assertZeroMarkerLeak(page);
});

test('P4d：中途失败提示对方设置已回滚，可复制完整报告并再试一次', async ({ page, app }) => {
  app.setProbe({ ready: true, detectedOs: 'windows', hostKey: { fingerprint: TARGET_FP } });
  app.setLinkResult(
    report('link', true, [
      row('TCP', 'PASS', `${TARGET_IP}:22 已连通`),
      row('公钥放置', 'FAIL', '写入 administrators_authorized_keys 权限校验失败。'),
      row('回滚', 'PASS', '已恢复对方 sshd_config 并重启 sshd。'),
    ], { retry: 'all', rolledBack: true }),
  );

  await openPairWorkspace(page, app);
  const mineCard = page.getByRole('region', { name: '在这台电脑填写对方信息' });
  await mineCard.getByLabel(/对方地址/).fill(TARGET_IP);
  await expect(page.getByText('✓ SSH 已就绪')).toBeVisible();
  await mineCard.getByLabel(/对方登录账号/).fill('Administrator');
  await mineCard.getByPlaceholder('对方电脑的开机/登录密码', { exact: true }).fill(MARKER_PW);
  await mineCard.getByRole('button', { name: /开始连接/ }).click();

  const alert = mineCard.getByRole('alert');
  await expect(alert).toContainText(/已恢复原样|已回滚/);
  await expect(mineCard.getByRole('button', { name: '再试一次', exact: true })).toBeVisible();

  await alert.getByRole('button', { name: '复制问题详情', exact: true }).click();
  await expect(alert.getByRole('button', { name: '已复制', exact: true })).toBeVisible();
  await expect.poll(() => app.clipboardCalls.length).toBe(1);
  expect(app.clipboardCalls[0].purpose).toBe('final');
  const parsedReport = JSON.parse(app.clipboardCalls[0].text);
  expect(parsedReport.SchemaVersion).toBe(2);
  expect(parsedReport.Success).toBe(false);
  expect(parsedReport.Meta.rolledBack).toBe(true);
  await app.assertZeroMarkerLeak(page);
});

test('P5：配对进行中展示 4 项进度、并发再提交返回 409 BUSY、点取消中止并回到表单', async ({ page, app }) => {
  app.setProbe({ ready: true, detectedOs: 'windows', hostKey: { fingerprint: TARGET_FP } });
  app.holdLink();

  await openPairWorkspace(page, app);
  const mineCard = page.getByRole('region', { name: '在这台电脑填写对方信息' });
  await mineCard.getByLabel(/对方地址/).fill(TARGET_IP);
  await expect(page.getByText('✓ SSH 已就绪')).toBeVisible();
  await mineCard.getByLabel(/对方登录账号/).fill('Administrator');
  await mineCard.getByPlaceholder('对方电脑的开机/登录密码', { exact: true }).fill(MARKER_PW);
  await mineCard.getByRole('button', { name: /开始连接/ }).click();

  await expect(page.getByRole('heading', { level: 2, name: '正在连接并放钥匙……' })).toBeVisible();
  await expect(page.getByText('正在配对…')).toBeVisible();
  await expect(page.getByText('连通并记录首次指纹')).toBeVisible();
  await expect(page.getByText('把钥匙放到对方电脑')).toBeVisible();
  await expect(page.getByText('测试免密码登录')).toBeVisible();
  await expect(page.getByText('关回临时密码登录')).toBeVisible();

  const busyRes = await fetch(`${app.baseUrl}/api/pair/link`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Token': app.token,
    },
    body: JSON.stringify({
      ip: TARGET_IP,
      port: 22,
      user: 'Administrator',
      alias: 'win-dup',
      os: 'windows',
      password: 'other',
    }),
  });
  expect(busyRes.status).toBe(409);
  const busyJson = await busyRes.json();
  expect(busyJson.error.code).toBe('BUSY');

  await page.getByRole('button', { name: '取消', exact: true }).click();
  await expect.poll(() => app.cancelCalls.length).toBe(1);
  await expect(page.getByRole('heading', { level: 1, name: '连一台新电脑' })).toBeVisible();
  await expect(page.getByLabel(/对方地址/)).toHaveValue(TARGET_IP);
  await expect(page.getByLabel(/对方登录账号/)).toHaveValue('Administrator');
  await app.assertZeroMarkerLeak(page);
});
