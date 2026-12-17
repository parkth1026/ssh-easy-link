import { test, expect, HOSTS, ALIASES, QUICK } from './fixtures.mjs';

const ALLOWED_CJK_TOKENS = [
  '中文',
  '办公室电脑',
  '设计部三楼渲染主机-mac-studio',
  '重装后的电脑',
];

const row = (Stage, State, Detail, Remedy) => ({
  Stage,
  State,
  Detail,
  ...(Remedy ? { Remedy } : {}),
});

const report = (action, executed, rows, meta = { needsAdmin: false }) => ({
  SchemaVersion: 2,
  Version: '0.3.0',
  Role: 'connect',
  Action: action,
  Machine: 'DEMO-PC',
  User: 'ops',
  Time: '2026-12-09T14:02:11+08:00',
  Executed: executed,
  Success: rows.every(r => r.State !== 'FAIL'),
  Rows: rows,
  Meta: meta,
});

const planReport = (action, steps, needsAdmin = false) =>
  report(
    action,
    false,
    steps.map(Detail => row('变更计划', 'PLAN', Detail)),
    { needsAdmin },
  );

async function assertNoHorizontalScroll(page) {
  const overflow = await page.evaluate(() => {
    const roots = new Set([
      document.documentElement,
      document.body,
      ...document.querySelectorAll('main, aside, dialog[open]'),
    ]);
    for (const el of document.querySelectorAll('*')) {
      if (['auto', 'scroll'].includes(getComputedStyle(el).overflowX)) roots.add(el);
    }
    return [...roots]
      .filter(el => el.getClientRects().length && el.scrollWidth > el.clientWidth + 1)
      .map(el => ({
        tag: el.tagName.toLowerCase(),
        className: String(el.className),
        excess: el.scrollWidth - el.clientWidth,
      }));
  });
  expect(overflow).toEqual([]);
}

async function assertZeroCjkLeak(page, label = '') {
  const leaks = await page.evaluate(tokens => {
    const strip = raw => {
      let out = raw || '';
      for (const tok of tokens) {
        out = out.split(tok).join('');
      }
      return out;
    };
    const found = [];
    const bodyMatches = strip(document.body?.innerText ?? '').match(/[^\n]*[\u4e00-\u9fff][^\n]*/g);
    if (bodyMatches) {
      found.push(...bodyMatches.map(line => `body: ${line.trim()}`));
    }
    for (const dlg of document.querySelectorAll('dialog[open]')) {
      const dlgMatches = strip(dlg.innerText ?? '').match(/[^\n]*[\u4e00-\u9fff][^\n]*/g);
      if (dlgMatches) {
        found.push(...dlgMatches.map(line => `dialog: ${line.trim()}`));
      }
    }
    for (const toast of document.querySelectorAll('#toasts .toast')) {
      const toastMatches = strip(toast.innerText ?? '').match(/[^\n]*[\u4e00-\u9fff][^\n]*/g);
      if (toastMatches) {
        found.push(...toastMatches.map(line => `toast: ${line.trim()}`));
      }
    }
    for (const el of document.querySelectorAll('[aria-label], [title], [placeholder]')) {
      if (el.closest('dialog:not([open])')) continue;
      for (const attr of ['aria-label', 'title', 'placeholder']) {
        const val = strip(el.getAttribute(attr) ?? '');
        if (/[\u4e00-\u9fff]/.test(val)) {
          found.push(`${el.tagName.toLowerCase()}[${attr}]: ${val}`);
        }
      }
    }
    return found;
  }, ALLOWED_CJK_TOKENS);
  expect(leaks, label || 'Expected zero CJK characters in EN mode').toEqual([]);
}

test('M2 EN mode: ?lang=en and sidebar toggle translate host list, all detail states, all 6 dialogs, and disconnected views without CJK leaks or horizontal scroll', async ({ page, app }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 800 });

  const hostOk = HOSTS.find(h => h.alias === ALIASES.ok);
  const hostDown = HOSTS.find(h => h.alias === ALIASES.down);
  const hostAuth = HOSTS.find(h => h.alias === ALIASES.auth);
  const hostChanged = HOSTS.find(h => h.alias === ALIASES.changed);

  app.setHosts(HOSTS);
  app.setQuick(QUICK);
  const sshRows = [
    row('ssh -G', 'PASS', '配置有效'),
    row('TCP', 'PASS', '端口已通'),
    row('主机校验', 'PASS', '对方电脑的主机指纹与 known_hosts 记录一致。'),
    row('公钥认证', 'PASS', '已用钥匙免密登录（BatchMode，不会弹密码）。'),
    row('whoami', 'PASS', 'ops'),
    row('hostname', 'PASS', 'DEMO-PC'),
  ];
  app.setTest(ALIASES.ok, report('test', true, [
    ...sshRows, row('SFTP 子系统', 'PASS', 'SFTP v3 握手成功，未测试写入权限。'),
  ]));
  app.setTest(
    ALIASES.down,
    report('test', true, [
      row('ssh -G', 'PASS', `${hostDown.user}@${hostDown.ip}:${hostDown.port}`),
      row('TCP', 'FAIL', `${hostDown.ip}:${hostDown.port} 连接超时。`),
      row('主机校验', 'SKIP', 'TCP 未通过，不尝试登录。'),
      row('公钥认证', 'SKIP', 'TCP 未通过，不尝试登录。'),
    ]),
  );

  app.setPlan(
    ALIASES.ok,
    'rename',
    planReport('rename', [
      `~/.ssh/config：受管区块 ${ALIASES.ok} 改名为 office-win`,
      '改之前备份 ~/.ssh/config',
    ]),
  );
  app.setPlan(
    ALIASES.ok,
    'edit',
    planReport('edit', [
      `~/.ssh/config：受管区块 ${ALIASES.ok} 的地址 ${hostOk.ip} → 192.0.2.88，端口 22 → 2222，账号 ${hostOk.user} → ops`,
      '读取 [192.0.2.88]:2222 的主机指纹（首次信任并显示指纹），写入 ~/.ssh/known_hosts',
      '改之前备份 ~/.ssh/config 与 ~/.ssh/known_hosts',
      '用 ssh -G 复核生效配置',
    ]),
  );
  app.setPlan(
    ALIASES.changed,
    'retrust',
    planReport('retrust', [
      `读取 ${hostChanged.ip} 现在的主机指纹，必须与 SHA256:Lk4n0Q8sZp2Wv5Rr1Yd7Ht3Gc6Bm9Xe2Ja0Uf8Ko5Ni 一致，否则什么都不改`,
      `~/.ssh/known_hosts：删掉 ${hostChanged.ip} 的旧指纹，写入新指纹`,
      '改之前备份 ~/.ssh/known_hosts',
    ]),
  );
  app.setPlan(
    ALIASES.ok,
    'remove',
    planReport('remove', [
      `先用钥匙登录 ${hostOk.ip}，收回这台电脑放在那边的公钥（收不回也继续删本机配置）`,
      `~/.ssh/config：删除受管区块 ${ALIASES.ok}`,
      `~/.ssh/known_hosts：删除 ${hostOk.ip} 的主机指纹`,
      '改之前备份 ~/.ssh/config 与 ~/.ssh/known_hosts',
    ]),
  );
  app.setPlan(
    ALIASES.rawOpen,
    'adopt',
    planReport('adopt', [
      `~/.ssh/config：给手写的 Host ${ALIASES.rawOpen} 加上受管标记，原有内容一行不改`,
      '改之前备份 ~/.ssh/config',
    ]),
  );
  app.setPlan(
    ALIASES.auth,
    'repair',
    planReport('repair', [
      '使用密钥 ~/.ssh/id_ed25519_ssh_link',
      `用 ${hostAuth.user} 的密码登录 ${hostAuth.ip} 一次（只在 OpenSSH 自己的提示里输入），重新写入远端授权公钥并收紧权限`,
      '用公钥免密复测；对方临时开启的密码登录自动关回',
      '本机 ~/.ssh/config 与 ~/.ssh/known_hosts 不改',
    ]),
  );

  const queryUrl = new URL(app.url);
  queryUrl.search = '?lang=en';
  await page.goto(queryUrl.toString());

  await expect(page.getByRole('heading', { level: 1, name: 'My Connections', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Test All', exact: true })).toBeEnabled();
  await page.locator('details.adv summary').click();
  await assertZeroCjkLeak(page, 'M2 Host List via ?lang=en');
  await assertNoHorizontalScroll(page);

  await page.getByRole('group', { name: 'Language' }).getByRole('button', { name: '中文', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: '我能连的电脑', exact: true })).toBeVisible();
  await page.getByRole('group', { name: '语言' }).getByRole('button', { name: 'EN', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'My Connections', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Test All', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Test All', exact: true })).toBeEnabled();
  await assertZeroCjkLeak(page, 'M2 Host List after Test All toast');

  await page.setViewportSize({ width: 700, height: 800 });
  await assertZeroCjkLeak(page, 'M2 Host List 700x800');
  await assertNoHorizontalScroll(page);
  await page.setViewportSize({ width: 1280, height: 800 });

  await page.getByRole('link', { name: ALIASES.ok, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: ALIASES.ok, exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Retest', exact: true }).click();
  await page.locator('details.sum summary').click();
  await expect(page.locator('.checks li')).toHaveCount(6);
  await assertZeroCjkLeak(page, 'M2 Healthy Detail expanded checks');
  app.setTest(ALIASES.ok, report('test', true, [
    ...sshRows, row('SFTP 子系统', 'FAIL', 'SSH 子进程异常退出，SFTP 检查失败。',
      '请检查对方 sshd 的 Subsystem sftp 配置、服务程序路径和日志。若对方使用 Windows，请在对方电脑运行 accept repair-sftp --json 预览。'),
  ]));
  await page.getByRole('button', { name: 'Retest', exact: true }).click();
  await expect(page.locator('.checks li.fail')).toContainText('Subsystem sftp');
  await expect(page.locator('.checks li.fail')).toContainText('accept repair-sftp --json');
  await assertZeroCjkLeak(page, 'M2 SFTP failure');

  const editButtons = page.locator('.card').filter({ hasText: hostOk.ip }).getByRole('button');
  await editButtons.nth(0).click();
  let dlg = page.getByRole('dialog');
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('.plan li')).toHaveCount(2);
  await assertZeroCjkLeak(page, 'M2 Rename dialog');
  await assertNoHorizontalScroll(page);
  await dlg.locator('button[value="cancel"]').click();
  await expect(dlg).toBeHidden();

  await editButtons.nth(1).click();
  dlg = page.getByRole('dialog');
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('.plan li')).toHaveCount(4);
  await assertZeroCjkLeak(page, 'M2 Edit dialog');
  const portInput = dlg.locator('input').nth(1);
  await portInput.fill('70000');
  await expect(portInput).toHaveAttribute('aria-invalid', 'true');
  await assertZeroCjkLeak(page, 'M2 Edit dialog port error');
  await dlg.locator('button[value="cancel"]').click();
  await expect(dlg).toBeHidden();

  await page.locator('button.danger').click();
  dlg = page.getByRole('dialog');
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('.plan li')).toHaveCount(4);
  await assertZeroCjkLeak(page, 'M2 Remove dialog');
  await dlg.locator('button[value="cancel"]').click();
  await expect(dlg).toBeHidden();

  await page.locator('button.crumb').click();
  await expect(page.getByRole('heading', { level: 1, name: 'My Connections', exact: true })).toBeVisible();

  await page.getByRole('link', { name: ALIASES.down, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: ALIASES.down, exact: true })).toBeVisible();
  await assertZeroCjkLeak(page, 'M2 Unreachable Detail');
  await page.locator('.card .checks + .row button').click();
  await expect(page.locator('.banner.bad[role="alert"]')).toBeVisible();
  await assertZeroCjkLeak(page, 'M2 Unreachable Detail after full test error banner');
  await page.locator('button.crumb').click();

  await page.getByRole('link', { name: ALIASES.auth, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: ALIASES.auth, exact: true })).toBeVisible();
  await assertZeroCjkLeak(page, 'M2 Auth Failed Detail');
  await page.locator('.banner.bad button.pri').click();
  dlg = page.getByRole('dialog');
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('.plan li')).toHaveCount(4);
  await assertZeroCjkLeak(page, 'M2 Repair dialog');
  await dlg.locator('.pwrow button').click();
  await assertZeroCjkLeak(page, 'M2 Repair dialog password shown');
  await dlg.locator('button[value="cancel"]').click();
  await expect(dlg).toBeHidden();
  await page.locator('button.crumb').click();

  await page.getByRole('link', { name: ALIASES.changed, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: ALIASES.changed, exact: true })).toBeVisible();
  await assertZeroCjkLeak(page, 'M2 HostKey Changed Detail');
  await page.locator('.banner.bad button.pri').click();
  dlg = page.getByRole('dialog');
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('.plan li')).toHaveCount(3);
  await assertZeroCjkLeak(page, 'M2 Retrust dialog');
  await dlg.locator('button[value="cancel"]').click();
  await expect(dlg).toBeHidden();
  await page.locator('button.crumb').click();

  await page.getByRole('link', { name: ALIASES.rawOpen, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: ALIASES.rawOpen, exact: true })).toBeVisible();
  await assertZeroCjkLeak(page, 'M2 Unmanaged Detail');
  await page.locator('.banner.info button').click();
  dlg = page.getByRole('dialog');
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('.plan li')).toHaveCount(2);
  await assertZeroCjkLeak(page, 'M2 Adopt dialog');
  await dlg.locator('button[value="cancel"]').click();
  await expect(dlg).toBeHidden();

  await page.setViewportSize({ width: 700, height: 800 });
  await assertZeroCjkLeak(page, 'M2 Unmanaged Detail 700x800');
  await assertNoHorizontalScroll(page);
  await page.setViewportSize({ width: 1280, height: 800 });

  const badUrl = new URL(app.url);
  badUrl.search = '?lang=en';
  badUrl.hash = '#t=invalid-fixture-token';
  await page.goto(badUrl.toString());
  await expect(page.getByRole('heading', { level: 1, name: 'Session Authorization Expired', exact: true })).toBeVisible();
  await assertZeroCjkLeak(page, 'M2 Expired screen');

  const resumeUrl = new URL(await app.launchAgain());
  resumeUrl.search = '?lang=en';
  await page.goto(resumeUrl.toString());
  await expect(page.getByRole('heading', { level: 1, name: 'My Connections', exact: true })).toBeVisible();
  await app.stop();
  await expect(page.getByRole('heading', { level: 1, name: 'Cannot Connect to Local Service', exact: true })).toBeVisible();
  await assertZeroCjkLeak(page, 'M2 Disconnected screen');
  await assertNoHorizontalScroll(page);
});
