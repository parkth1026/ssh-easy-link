import { test, expect, HOSTS, ALIASES, QUICK } from './fixtures.mjs';

const report = (action, executed, rows) => ({
  SchemaVersion: 2,
  Version: '0.3.0',
  Role: 'connect',
  Action: action,
  Machine: 'DESKTOP-HOME',
  User: 'xiaoming',
  Time: '2026-12-09T14:02:11+08:00',
  Executed: executed,
  Success: true,
  Rows: rows,
  Meta: { needsAdmin: false },
});

const planReport = (action, steps) => report(action, false, [
  ...steps.map(Detail => ({ Stage: '变更计划', State: 'PLAN', Detail })),
  { Stage: '诊断', State: 'INFO', Detail: '这个诊断不是变更计划' },
]);

const applied = action => ({
  ...report(action, true, [{ Stage: '执行', State: 'PASS', Detail: '已完成' }]),
  Backup: 'fixture-backup',
});

const testPassed = () => report('test', true, [
  { Stage: 'ssh -G', State: 'PASS', Detail: '配置有效' },
  { Stage: 'TCP', State: 'PASS', Detail: '能连通' },
  { Stage: '主机校验', State: 'PASS', Detail: 'known_hosts' },
  { Stage: '公钥认证', State: 'PASS', Detail: 'publickey' },
  { Stage: 'whoami', State: 'PASS', Detail: 'fixture-user' },
  { Stage: 'hostname', State: 'PASS', Detail: 'WIN-NODE-1' },
]);

function callsFor(app, alias, action) {
  const route = `/api/hosts/${alias}/${action}`;
  return app.calls.filter(call => call.method === 'POST' && decodeURIComponent(call.path) === route);
}

function applyCalls(app, alias, action) {
  return callsFor(app, alias, action).filter(call => call.body?.apply === true);
}

async function expectRequest(app, alias, action, body) {
  await expect.poll(() => callsFor(app, alias, action).some(call =>
    Object.entries(body).every(([key, value]) => call.body?.[key] === value)
  )).toBe(true);
}

async function expectPlans(dialog, steps) {
  await expect(dialog.locator('.plan li')).toHaveText(steps);
  await expect(dialog.getByText('这个诊断不是变更计划', { exact: true })).toHaveCount(0);
}

async function openDetail(page, app, alias) {
  app.setHosts(HOSTS);
  app.setQuick(QUICK);
  await app.open(page);
  await expect(page.getByRole('button', { name: '全部测试', exact: true })).toBeEnabled();
  await page.getByRole('link', { name: alias, exact: true }).click();
  await expect(page.getByRole('heading', { name: alias, exact: true })).toBeVisible();
}

async function openEdit(page, field) {
  await page.locator('.row')
    .filter({ has: page.getByText(field, { exact: true }) })
    .getByRole('button', { name: '修改', exact: true }).click();
  return page.getByRole('dialog');
}

function invalidAlias(message) {
  return { status: 400, body: { error: {
    code: 'INVALID_FIELD', message, fields: { newAlias: message },
  } } };
}

test('O6 改名：重名和非法字符原位阻止，全部计划行在确认前显示', async ({ page, app }, testInfo) => {
  const alias = ALIASES.ok;
  const repeated = '名字已被占用，请换一个。';
  const invalid = '名字含非法字符，请换一个。';
  const next = '验证电脑';
  const steps = [
    `~/.ssh/config：受管区块 ${alias} 改名为 ${next}`,
    '改之前备份 ~/.ssh/config',
  ];
  app.setPlan(alias, 'rename', invalidAlias(repeated));
  app.setApply(alias, 'rename', applied('rename'));
  await openDetail(page, app, alias);
  let dialog = await openEdit(page, '名字');
  await expect(dialog.getByRole('heading', { name: '给这台电脑改名' })).toBeVisible();
  let field = dialog.getByLabel(/^新名字/);
  let confirm = dialog.getByRole('button', { name: '改名', exact: true });
  await expect(field).toBeFocused();
  await field.fill(ALIASES.rawOpen);
  await expectRequest(app, alias, 'rename', { newAlias: ALIASES.rawOpen, apply: false });
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(dialog.getByText(repeated, { exact: true })).toBeVisible();
  await expect(confirm).toBeDisabled();
  expect(applyCalls(app, alias, 'rename')).toHaveLength(0);
  await page.screenshot({ path: testInfo.outputPath('O6-duplicate.png'), fullPage: true });

  app.setPlan(alias, 'rename', invalidAlias(invalid));
  await field.fill('bad alias');
  await expectRequest(app, alias, 'rename', { newAlias: 'bad alias', apply: false });
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(dialog.getByText(invalid, { exact: true })).toBeVisible();
  await expect(confirm).toBeDisabled();
  expect(applyCalls(app, alias, 'rename')).toHaveLength(0);

  app.setPlan(alias, 'rename', planReport('rename', steps));
  await field.fill(next);
  await expectRequest(app, alias, 'rename', { newAlias: next, apply: false });
  await expectPlans(dialog, steps);
  await expect(field).not.toHaveAttribute('aria-invalid', 'true');
  await expect(confirm).toBeEnabled();
  expect(applyCalls(app, alias, 'rename')).toHaveLength(0);
  await page.screenshot({ path: testInfo.outputPath('O6-valid-plan.png'), fullPage: true });
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(applyCalls(app, alias, 'rename')).toHaveLength(0);

  dialog = await openEdit(page, '名字');
  field = dialog.getByLabel(/^新名字/);
  confirm = dialog.getByRole('button', { name: '改名', exact: true });
  await field.fill(next);
  await expectPlans(dialog, steps);
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expectRequest(app, alias, 'rename', { newAlias: next, apply: true });
  expect(applyCalls(app, alias, 'rename')).toHaveLength(1);
});

test('O7 修改连接信息：先显示计划，保存后才执行并完整测试', async ({ page, app }, testInfo) => {
  const alias = ALIASES.ok;
  const host = HOSTS.find(item => item.alias === alias);
  const user = 'fixture-user';
  const steps = [
    `~/.ssh/config：受管区块 ${alias} 的账号 ${host.user} → ${user}`,
    '改之前备份 ~/.ssh/config',
    '用 ssh -G 复核生效配置',
  ];
  app.setPlan(alias, 'edit', planReport('edit', steps));
  app.setApply(alias, 'edit', applied('edit'));
  app.setTest(alias, testPassed());
  await openDetail(page, app, alias);
  const dialog = await openEdit(page, '对方地址与端口');
  await expect(dialog.getByRole('heading', { name: '修改对方连接信息' })).toBeVisible();
  await expect(dialog.getByLabel('对方地址 (IP)', { exact: true })).toHaveValue(host.ip);
  await expect(dialog.getByLabel('端口', { exact: true })).toHaveValue(String(host.port));
  const account = dialog.getByLabel('对方账号', { exact: true });
  await expect(account).toHaveValue(host.user);
  await account.fill(user);
  await expectRequest(app, alias, 'edit', { user, apply: false });
  await expectPlans(dialog, steps);
  const confirm = dialog.getByRole('button', { name: '保存并测试', exact: true });
  await expect(confirm).toBeEnabled();
  expect(applyCalls(app, alias, 'edit')).toHaveLength(0);
  await page.screenshot({ path: testInfo.outputPath('O7.png'), fullPage: true });
  await confirm.click();
  await expectRequest(app, alias, 'edit', { user, apply: true });
  expect(applyCalls(app, alias, 'edit')).toHaveLength(1);
  const appliedCall = applyCalls(app, alias, 'edit')[0];
  const planned = callsFor(app, alias, 'edit').find(call =>
    call.body?.apply === false && call.body.user === user
  );
  expect(appliedCall.body).toEqual({ ...planned.body, apply: true });
  await expect.poll(() =>
    callsFor(app, alias, 'test').some(call => app.calls.indexOf(call) > app.calls.indexOf(appliedCall))
  ).toBe(true);
});

for (const en of [false, true]) {
  test(`O8 copy feedback stays inside the identity dialog (${en ? 'en' : 'zh'})`, async ({ page, app }) => {
    await page.setViewportSize({ width: 700, height: 540 });
    app.setHosts(HOSTS);
    app.setQuick(QUICK);
    const url = new URL(app.url);
    if (en) url.search = '?lang=en';
    await page.goto(url.toString());
    await page.getByRole('button', { name: (en ? 'Copy ssh ' : '复制 ssh ') + ALIASES.ok, exact: true }).click();
    await expect(page.locator('.toasts:popover-open .toast')).toBeVisible();

    const card = page.locator('.hcard').filter({ has: page.getByRole('link', { name: ALIASES.changed, exact: true }) });
    const compare = card.getByRole('button', { name: en ? 'Compare Key' : /指纹|身份/ });
    await compare.click();
    const dialog = page.getByRole('dialog');
    const copy = dialog.getByRole('button', { name: en ? 'Copy' : '复制', exact: true });
    const trust = dialog.getByRole('button', { name: en ? 'Trust New Key' : '信任新身份' });
    const status = dialog.getByRole('status');
    await page.route('**/api/clipboard', route => route.fulfill({
      json: { ok: false, reason: 'busy', process: 'fixture-sync.exe' },
    }), { times: 1 });
    for (const message of [/fixture-sync\.exe/, en ? /^Copied to clipboard$/ : /^已复制到剪贴板$/]) {
      await copy.click();
      await expect(status).toHaveText(message);
      await expect(status).toBeInViewport({ ratio: 0.95 });
      await expect(copy).toBeFocused();
      await expect(dialog.getByRole('checkbox')).not.toBeChecked();
      await expect(trust).toBeDisabled();
    }
    await dialog.getByRole('button', { name: en ? 'Do Not Connect' : '先不连' }).click();
    await compare.click();
    await expect(dialog).toBeVisible();
    await expect(status).toBeEmpty();
    expect(applyCalls(app, ALIASES.changed, 'retrust')).toHaveLength(0);
  });
}

test('O8 指纹变化：安全按钮先获焦，勾选才允许信任新身份', async ({ page, app }, testInfo) => {
  const alias = ALIASES.ok;
  const old = 'SHA256:q3Vb8w1mK0x9Yt2Lr7cZpN4eHs6aFjD5uGi8oQwE1kU';
  const fresh = 'SHA256:Lk4n0Q8sZp2Wv5Rr1Yd7Ht3Gc6Bm9Xe2Ja0Uf8Ko5Ni';
  const formatSha256Fingerprint = fp => 'SHA256: ' + fp.slice('SHA256:'.length).replace(/(.{4})(?=.)/g, '$1 ');
  const steps = [
    `核对新指纹 ${fresh}`,
    '替换 ~/.ssh/known_hosts 的旧指纹',
    '改之前备份 ~/.ssh/known_hosts',
  ];
  app.setFingerprint(alias, { old, new: fresh });
  app.setPlan(alias, 'retrust', planReport('retrust', steps));
  app.setApply(alias, 'retrust', applied('retrust'));
  await openDetail(page, app, alias);
  await page.getByRole('button', { name: '重新确认身份', exact: true }).click();
  let dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: '对方电脑的身份变了' })).toBeVisible();
  await expect(dialog.getByText('原来', { exact: true })).toBeVisible();
  await expect(dialog.getByText('现在', { exact: true })).toBeVisible();
  await expect(dialog.locator('.fp')).toHaveText([formatSha256Fingerprint(old), formatSha256Fingerprint(fresh)]);
  await expectRequest(app, alias, 'retrust', { fingerprint: fresh, apply: false });
  await expectPlans(dialog, steps);
  let safe = dialog.getByRole('button', { name: '先不连', exact: true });
  let confirm = dialog.getByRole('button', { name: '信任新身份', exact: true });
  let acknowledged = dialog.getByRole('checkbox', { name: '我确认对方电脑重装过系统' });
  await expect(safe).toBeFocused();
  await expect(acknowledged).not.toBeChecked();
  await expect(confirm).toBeDisabled();
  await page.screenshot({ path: testInfo.outputPath('O8-locked.png'), fullPage: true });
  await page.keyboard.press('Enter');
  await expect(dialog).toBeHidden();
  expect(applyCalls(app, alias, 'retrust')).toHaveLength(0);

  await page.getByRole('button', { name: '重新确认身份', exact: true }).click();
  dialog = page.getByRole('dialog');
  safe = dialog.getByRole('button', { name: '先不连', exact: true });
  confirm = dialog.getByRole('button', { name: '信任新身份', exact: true });
  acknowledged = dialog.getByRole('checkbox', { name: '我确认对方电脑重装过系统' });
  await expect(safe).toBeFocused();
  await expect(acknowledged).not.toBeChecked();
  await expect(confirm).toBeDisabled();
  await expectPlans(dialog, steps);
  await dialog.getByRole('button', { name: '复制', exact: true }).click();
  await expect.poll(() => app.calls.some(call => call.method === 'POST'
    && call.path === '/api/clipboard' && call.body?.purpose === 'final'
    && call.body.text === fresh)).toBe(true);
  await acknowledged.check();
  await expect(confirm).toBeEnabled();
  await acknowledged.uncheck();
  await expect(confirm).toBeDisabled();
  await acknowledged.check();
  await expect(confirm).toBeEnabled();
  expect(applyCalls(app, alias, 'retrust')).toHaveLength(0);
  await page.screenshot({ path: testInfo.outputPath('O8-checked.png'), fullPage: true });
  await confirm.click();
  await expectRequest(app, alias, 'retrust', { fingerprint: fresh, apply: true });
  expect(applyCalls(app, alias, 'retrust')).toHaveLength(1);
});

test('O9 删除：默认取消焦点，收回钥匙选项影响计划，不确认不删除', async ({ page, app }, testInfo) => {
  const alias = ALIASES.ok;
  const localSteps = [
    `~/.ssh/config：删除受管区块 ${alias}`,
    '~/.ssh/known_hosts：删除该连接的主机指纹',
    '改之前备份 ~/.ssh/config 与 ~/.ssh/known_hosts',
  ];
  const bothSteps = ['先收回放在对方电脑上的钥匙（收不回也继续删本机配置）', ...localSteps];
  app.setPlan(alias, 'remove', planReport('remove', bothSteps));
  app.setApply(alias, 'remove', applied('remove'));
  await openDetail(page, app, alias);
  await page.getByRole('button', { name: '删除', exact: true }).click();
  let dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: `删除「${alias}」？` })).toBeVisible();
  let cancel = dialog.getByRole('button', { name: '取消', exact: true });
  let revoke = dialog.getByRole('checkbox', { name: '同时收回放在对方电脑上的钥匙（推荐）' });
  await expect(cancel).toBeFocused();
  await expect(revoke).toBeChecked();
  await expectRequest(app, alias, 'remove', { revokeRemote: true, apply: false });
  await expectPlans(dialog, bothSteps);
  expect(applyCalls(app, alias, 'remove')).toHaveLength(0);
  await page.screenshot({ path: testInfo.outputPath('O9.png'), fullPage: true });
  await page.keyboard.press('Enter');
  await expect(dialog).toBeHidden();
  expect(applyCalls(app, alias, 'remove')).toHaveLength(0);

  await page.getByRole('button', { name: '删除', exact: true }).click();
  dialog = page.getByRole('dialog');
  cancel = dialog.getByRole('button', { name: '取消', exact: true });
  revoke = dialog.getByRole('checkbox', { name: '同时收回放在对方电脑上的钥匙（推荐）' });
  await expect(cancel).toBeFocused();
  await expect(revoke).toBeChecked();
  await expectPlans(dialog, bothSteps);
  app.setPlan(alias, 'remove', planReport('remove', localSteps));
  await revoke.uncheck();
  await expectRequest(app, alias, 'remove', { revokeRemote: false, apply: false });
  await expectPlans(dialog, localSteps);
  expect(applyCalls(app, alias, 'remove')).toHaveLength(0);
  await dialog.getByRole('button', { name: '删除', exact: true }).click();
  await expectRequest(app, alias, 'remove', { revokeRemote: false, apply: true });
  expect(applyCalls(app, alias, 'remove')).toHaveLength(1);
});

test('O10 接管原有配置：完整计划先展示，取消不执行，确认才接管', async ({ page, app }, testInfo) => {
  const alias = ALIASES.rawOpen;
  const steps = [
    `~/.ssh/config：给手写的 Host ${alias} 加上受管标记，原有内容一行不改`,
    '改之前备份 ~/.ssh/config',
  ];
  app.setPlan(alias, 'adopt', planReport('adopt', steps));
  app.setApply(alias, 'adopt', applied('adopt'));
  await openDetail(page, app, alias);
  await expect(page.getByText('原有手写配置（只读）', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '交给本程序管理', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: `交给本程序管理「${alias}」？` })).toBeVisible();
  await expectRequest(app, alias, 'adopt', { apply: false });
  await expectPlans(dialog, steps);
  await expect(dialog.getByRole('button', { name: '取消', exact: true })).toBeFocused();
  expect(applyCalls(app, alias, 'adopt')).toHaveLength(0);
  await page.screenshot({ path: testInfo.outputPath('O10.png'), fullPage: true });
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(applyCalls(app, alias, 'adopt')).toHaveLength(0);
  await page.getByRole('button', { name: '交给本程序管理', exact: true }).click();
  await expectPlans(dialog, steps);
  await dialog.getByRole('button', { name: '交给本程序管理', exact: true }).click();
  await expectRequest(app, alias, 'adopt', { apply: true });
  expect(applyCalls(app, alias, 'adopt')).toHaveLength(1);
});

test('O14 重新配对弹窗：计划阶段不传密码，密码显示切换和取消', async ({ page, app }, testInfo) => {
  const alias = ALIASES.auth;
  const steps = [
    '重新放入公钥并修复权限',
    '免密复测通过后自动关回临时密码登录',
  ];
  app.setPlan(alias, 'repair', planReport('repair', steps));
  await openDetail(page, app, alias);
  await page.getByRole('button', { name: '重新配对', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: `重新配对「${alias}」` })).toBeVisible();
  await expectRequest(app, alias, 'repair', { apply: false });
  await expectPlans(dialog, steps);
  const password = dialog.getByPlaceholder('只用一次，不保存', { exact: true });
  await expect(password).toBeFocused();
  await expect(password).toHaveValue('');
  await expect(password).toHaveAttribute('type', 'password');
  await page.screenshot({ path: testInfo.outputPath('O14.png'), fullPage: true });
  await dialog.getByRole('button', { name: '显示', exact: true }).click();
  await expect(password).toHaveAttribute('type', 'text');
  await dialog.getByRole('button', { name: '隐藏', exact: true }).click();
  await expect(password).toHaveAttribute('type', 'password');
  await expect(dialog.getByRole('button', { name: '开始重新配对', exact: true })).toBeVisible();
  for (const call of callsFor(app, alias, 'repair')) {
    expect(call.body).toEqual({ apply: false });
  }
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(applyCalls(app, alias, 'repair')).toHaveLength(0);
});
