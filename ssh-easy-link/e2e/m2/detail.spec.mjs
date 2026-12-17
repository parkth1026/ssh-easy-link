import { test, expect, HOSTS, ALIASES, QUICK } from './fixtures.mjs';

const { ok, down, auth, rawOpen } = ALIASES;
const QUICK_LABEL = {
  ok: '能连上', unreachable: '连不上', auth_failed: '免密失效',
  hostkey_changed: '身份变了', port_open: '端口已通',
};
const labels = ['配置有效', '能连通', '对方身份没变', '免密登录', '账号与主机匹配', 'SFTP 子系统'];
const row = (Stage, State, Detail, Remedy) => ({
  Stage, State, Detail, ...(Remedy ? { Remedy } : {}),
});
const report = (alias, Rows) => ({
  SchemaVersion: 2, Version: '0.3.0', Role: 'connect', Action: 'test',
  Machine: 'DESKTOP-HOME', User: 'xiaoming', Time: '2026-12-09T14:02:11.000+08:00',
  Executed: true, Success: Rows.every(r => r.State !== 'FAIL'), Rows, Meta: { Alias: alias },
});
const hostOf = alias => HOSTS.find(h => h.alias === alias);
const configured = alias => {
  const host = hostOf(alias);
  return row('ssh -G', 'PASS', `${host.user}@${host.ip}:${host.port}`);
};
const tcpPass = alias => row('TCP', 'PASS', `${hostOf(alias).ip}:${hostOf(alias).port} 已连通。`);
const identityPass = () => row('主机校验', 'PASS', '对方电脑的主机指纹与 known_hosts 记录一致。');
const successReport = alias => report(alias, [
  configured(alias), tcpPass(alias), identityPass(),
  row('公钥认证', 'PASS', '已用钥匙免密登录（BatchMode，不会弹密码）。'),
  row('whoami', 'PASS', hostOf(alias).user.toLowerCase()),
  row('hostname', 'PASS', 'FIXTURE-NODE'),
  row('SFTP 子系统', 'PASS', 'SFTP v3 握手成功，未测试写入权限。'),
]);
const tcpFailure = report(down, [
  configured(down),
  row('TCP', 'FAIL', `${hostOf(down).ip}:${hostOf(down).port} 连接超时。`, '确认对方电脑开机、IP 没变。'),
  row('主机校验', 'SKIP', 'TCP 未通过，不尝试登录。'),
  row('公钥认证', 'SKIP', 'TCP 未通过，不尝试登录。'),
]);
const authFailure = report(auth, [
  configured(auth), tcpPass(auth), identityPass(),
  row('公钥认证', 'FAIL', '对方电脑不认这台电脑的钥匙了。', '重新配对。'),
]);
const checkCalls = (app, alias) => app.calls.filter(r =>
  r.method === 'POST' && decodeURIComponent(r.path) === `/api/hosts/${alias}/test`);
const card = (page, alias) => page.locator('.hcard').filter({
  has: page.getByRole('link', { name: alias, exact: true }),
});
const checks = page => page.locator('.checks li');
const screenshot = (page, info, scene) => page.screenshot({
  path: info.outputPath(`${scene}.png`), fullPage: true,
});

function configure(app) {
  app.setHosts(HOSTS);
  app.setQuick(QUICK);
  app.setTest(ok, successReport(ok));
  app.setTest(down, tcpFailure);
  app.setTest(auth, authFailure);
  app.setTest(rawOpen, successReport(rawOpen));
}

async function openDetail(page, app, alias) {
  await app.open(page);
  await expect(card(page, alias).locator('.pill')).toHaveText(
    QUICK_LABEL[QUICK.find(r => r.alias === alias).state],
  );
  await card(page, alias).getByRole('link', { name: alias, exact: true }).click();
  await expect(page.getByRole('heading', { name: alias, exact: true })).toBeVisible();
}

async function expectChecks(page) {
  await expect(checks(page)).toHaveCount(6);
  for (let i = 0; i < labels.length; i++) {
    await expect(checks(page).nth(i)).toBeVisible();
    await expect(checks(page).nth(i)).toContainText(labels[i]);
  }
}

test('O2: 已全通的受管详情默认折叠，展开显示六项检查；连接与复制走后台', async ({ page, app }, info) => {
  configure(app);
  await openDetail(page, app, ok);
  await expect(checks(page).last()).toContainText('未执行');
  await page.getByRole('button', { name: '再测一次' }).click();
  await expect(page.getByText(`ssh ${ok}`, { exact: true })).toBeVisible();
  await expect(page.getByText('6 项检查全部通过')).toBeVisible();
  await expect(page.getByText('查看明细')).toBeVisible();
  await expect(page.locator('.checks li:visible')).toHaveCount(0);
  await screenshot(page, info, 'O2');

  await page.getByText('查看明细', { exact: true }).click();
  await expectChecks(page);
  await expect(checks(page).filter({ hasText: '配置有效' })).toContainText('ssh -G');
  await expect(checks(page).filter({ hasText: '对方身份没变' })).toContainText('known_hosts');
  await expect(checks(page).filter({ hasText: '免密登录' })).toContainText('publickey');
  await page.getByText('查看明细', { exact: true }).click();
  await expect(page.locator('.checks li:visible')).toHaveCount(0);

  await page.getByRole('button', { name: '连接', exact: true }).click();
  await expect.poll(() => app.terminalCalls).toContain(`ssh ${ok}`);
  const command = page.locator('.code').filter({ hasText: `ssh ${ok}` });
  await command.getByRole('button', { name: '复制', exact: true }).click();
  await expect.poll(() => app.calls).toEqual(expect.arrayContaining([
    expect.objectContaining({ method: 'POST', path: '/api/clipboard', body: { text: `ssh ${ok}`, purpose: 'final' } }),
  ]));
  await expect.poll(() => app.clipboardCalls).toEqual(expect.arrayContaining([
    expect.objectContaining({
      text: `ssh ${ok}`, purpose: 'final',
      formats: expect.arrayContaining(['ExcludeClipboardContentFromMonitorProcessing']),
    }),
  ]));
  await expect(command.getByRole('button', { name: '已复制' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '对方连接信息' })).toBeVisible();
  await expect(page.getByText('对方身份指纹')).toBeVisible();
  await expect(page.getByRole('button', { name: '删除', exact: true })).toBeVisible();
});

test('O3: 完整测试进行中自动展开，禁止重复提交，完成后重新折叠', async ({ page, app }, info) => {
  configure(app);
  await openDetail(page, app, ok);
  await expect(checks(page).last()).toContainText('未执行');
  await page.getByRole('button', { name: '再测一次' }).click();
  await expect(page.getByText('6 项检查全部通过')).toBeVisible();
  const before = checkCalls(app, ok).length;
  app.setTest(ok, successReport(ok), { hold: true });
  await page.getByRole('button', { name: '再测一次' }).click();
  await expect.poll(() => checkCalls(app, ok).length).toBe(before + 1);
  await expect(page.getByRole('button', { name: '再测一次' })).toBeDisabled();
  await expect(page.getByText(/正在测试/)).toBeVisible();
  await expectChecks(page);
  await screenshot(page, info, 'O3');

  app.releaseTest();
  await expect(page.getByText('6 项检查全部通过')).toBeVisible();
  await expect(page.getByRole('button', { name: '再测一次' })).toBeEnabled();
  await expect(page.locator('.checks li:visible')).toHaveCount(0);
});

test('O4: TCP 失败展开检查，异常横幅提供改地址与再测一次', async ({ page, app }, info) => {
  configure(app);
  await openDetail(page, app, down);
  const banner = page.locator('.banner.bad');
  await expect(banner).toContainText(`连不上 ${hostOf(down).ip}:${hostOf(down).port}`);
  await expect(banner).toContainText('对方可能关机或换了 IP');
  await expect(banner.getByRole('button', { name: '改地址' })).toBeVisible();
  await expect(banner.getByRole('button', { name: '再测一次' })).toBeVisible();
  await expect(banner.locator('.pri')).toContainText('改地址');
  await expect(page.getByRole('button', { name: '连接', exact: true })).not.toHaveClass(/\bpri\b/);
  await expectChecks(page);
  await expect(checks(page).filter({ hasText: '能连通' })).toHaveClass(/\bfail\b/);
  await expect(checks(page).filter({ hasText: '免密登录' })).toHaveClass(/\bwait\b/);
  await screenshot(page, info, 'O4');

  await banner.getByRole('button', { name: '改地址' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: /修改.*连接|改.*地址/ })).toBeVisible();
  await dialog.getByRole('button', { name: '取消' }).click();
  await expect(banner).toBeVisible();
  expect(app.calls.some(r => r.body?.apply === true)).toBe(false);
});

test('O5: 手写原有配置只读，可连接、复制、完整测试；不能直接修改或删除', async ({ page, app }, info) => {
  configure(app);
  await openDetail(page, app, rawOpen);
  await expect(page.getByText('原有手写配置（只读）')).toBeVisible();
  await expect(page.getByRole('button', { name: '交给本程序管理', exact: true })).toBeVisible();
  await expect(page.getByText('还没做过完整 6 项测试')).toBeVisible();
  await expect(page.getByText('仅确认了端口已通。')).toBeVisible();
  await expect(page.getByRole('button', { name: '修改', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '删除', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '重新确认身份' })).toHaveCount(0);
  await screenshot(page, info, 'O5');

  await page.getByRole('button', { name: '连接', exact: true }).click();
  await expect.poll(() => app.terminalCalls).toContain(`ssh ${rawOpen}`);
  const command = page.locator('.code').filter({ hasText: `ssh ${rawOpen}` });
  await command.getByRole('button', { name: '复制', exact: true }).click();
  await expect.poll(() => app.clipboardCalls).toEqual(expect.arrayContaining([
    expect.objectContaining({ text: `ssh ${rawOpen}`, purpose: 'final' }),
  ]));
  const before = checkCalls(app, rawOpen).length;
  await page.getByRole('button', { name: '完整测试' }).click();
  await expect.poll(() => checkCalls(app, rawOpen).length).toBe(before + 1);
  await expect(page.getByText('6 项检查全部通过')).toBeVisible();
  await expect(page.getByRole('button', { name: '修改', exact: true })).toHaveCount(0);
  expect(app.calls.some(r => r.body?.apply === true)).toBe(false);
});

test('O13: 免密失效明确指出失败层，提供就地重新配对入口', async ({ page, app }, info) => {
  configure(app);
  await openDetail(page, app, auth);
  const banner = page.locator('.banner.bad');
  await expect(banner).toContainText('对方不认这台电脑的钥匙了');
  await expect(banner).toContainText('输一次对方密码即可重新放好');
  await expect(banner.getByRole('button', { name: '重新配对' })).toBeVisible();
  await expect(banner.locator('.pri')).toContainText('重新配对');
  await expect(page.getByRole('button', { name: '连接', exact: true })).not.toHaveClass(/\bpri\b/);
  await expectChecks(page);
  await expect(checks(page).filter({ hasText: '对方身份没变' })).toHaveClass(/\bpass\b/);
  await expect(checks(page).filter({ hasText: '免密登录' })).toHaveClass(/\bfail\b/);
  await expect(checks(page).filter({ hasText: '账号与主机匹配' })).toHaveClass(/\bwait\b/);
  await screenshot(page, info, 'O13');

  await banner.getByRole('button', { name: '重新配对' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: `重新配对「${auth}」` })).toBeVisible();
  await expect(dialog.getByRole('button', { name: '取消' })).toBeVisible();
  await dialog.getByRole('button', { name: '取消' }).click();
  await expect(banner).toBeVisible();
  expect(app.calls.some(r => r.body?.apply === true)).toBe(false);
});

test('SFTP 拒绝与免密登录分开显示，旧报告不推断握手成功', async ({ page, app }) => {
  configure(app);
  const rows = successReport(ok).Rows.slice(0, -1);
  app.setTest(ok, report(ok, rows));
  await openDetail(page, app, ok);
  const retest = page.getByRole('button', { name: '再测一次' });
  await retest.click();
  await expect(retest).toBeEnabled();
  await expect(checks(page).last()).toContainText('未执行');
  app.setTest(ok, report(ok, [...rows, row('SFTP 子系统', 'FAIL', '未收到有效的 SFTP v3 VERSION 帧。',
    '请检查对方 sshd 的 Subsystem sftp 配置、服务程序路径和日志。若对方使用 Windows，请在对方电脑运行 accept repair-sftp --json 预览。')]));
  await retest.click();
  await expect(checks(page).last()).toHaveClass('fail');
  await expect(page.locator('.ph .pill')).toHaveText('SFTP 检查失败');
  await expect(checks(page).last()).toContainText('Subsystem sftp');
  await expect(checks(page).last()).toContainText('accept repair-sftp --json');
  await expect(checks(page).filter({ hasText: '免密登录' })).toHaveClass('pass');
  await expect(page.getByText('免密失效', { exact: true })).toHaveCount(0);
});
