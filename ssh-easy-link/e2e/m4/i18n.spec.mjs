import {
  test,
  expect,
  PRIMARY_IP,
  MAC_IP,
  SAMPLE_NEW_PUBKEY,
  DEFAULT_BACKUPS,
  row,
  report,
  uacCancelledReport,
  assertNoHorizontalScroll,
} from './fixtures.mjs';

const ALLOWED_CJK_TOKENS = [
  '中文',
  '办公室电脑',
  '设计部三楼渲染主机-mac-studio',
  '重装后的电脑',
];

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

test('M4 EN mode: Incoming Access (active, local check, all dialogs, stopped, macOS) and Backups & Restore have zero CJK leaks and zero horizontal scroll', async ({ page, app }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 800 });

  app.setLocalCheck(
    report('check', true, [
      row('SSH 服务', 'PASS', 'sshd · 自动启动'),
      row('端口监听', 'PASS', 'TCP 22'),
      row('防火墙规则', 'FAIL', '缺少 WindowsSshLink-Any-22'),
      row('钥匙文件权限', 'PASS', 'administrators_authorized_keys'),
    ]),
  );

  const nowIso = new Date().toISOString();
  app.setBackups([
    { ...DEFAULT_BACKUPS[0], time: nowIso },
    DEFAULT_BACKUPS[1],
    {
      id: '20261207-091500',
      time: '2026-12-07T09:15:00+08:00',
      what: '修改本机默认终端',
      format: 2,
      files: ['~/terminal-shell.txt'],
      restorable: true,
    },
    DEFAULT_BACKUPS[2],
  ]);

  await app.open(page);
  await page.getByRole('button', { name: 'EN', exact: true }).click();
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Incoming Access', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Incoming Access', exact: true })).toBeVisible();
  await assertZeroCjkLeak(page, 'M4 Inbound active initial');
  await assertNoHorizontalScroll(page);

  await page.locator('.card').first().locator('.row').nth(2).locator('button').click();
  await expect(page.locator('.in-check-panel .checks li')).toHaveCount(4);
  await assertZeroCjkLeak(page, 'M4 Inbound local check expanded');

  await page.locator('.in-master-row input[role="switch"]').click();
  let dlg = page.getByRole('dialog');
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('.plan li')).toHaveCount(1);
  await assertZeroCjkLeak(page, 'M4 Inbound disable service dialog');
  await dlg.locator('button[value="cancel"]').click();
  await expect(dlg).toBeHidden();

  await page.locator('.card').nth(1).locator('button.danger').first().click();
  dlg = page.getByRole('dialog');
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('.plan li')).toHaveCount(1);
  await assertZeroCjkLeak(page, 'M4 Inbound remove-key dialog');
  await dlg.locator('button[value="cancel"]').click();
  await expect(dlg).toBeHidden();

  await page.locator('.card').nth(1).locator('.row').last().locator('button').click();
  dlg = page.getByRole('dialog');
  await expect(dlg).toBeVisible();
  await assertZeroCjkLeak(page, 'M4 Inbound add-key dialog empty');
  const keyArea = dlg.locator('textarea');
  await keyArea.fill('bad-key');
  await expect(keyArea).toHaveAttribute('aria-invalid', 'true');
  await assertZeroCjkLeak(page, 'M4 Inbound add-key dialog invalid error');
  await keyArea.fill(SAMPLE_NEW_PUBKEY);
  await expect(dlg.locator('.plan li')).toHaveCount(1);
  await assertZeroCjkLeak(page, 'M4 Inbound add-key dialog plan');
  await dlg.locator('button[value="cancel"]').click();
  await expect(dlg).toBeHidden();

  app.setRoute('POST', '/api/local/password-login', () => uacCancelledReport('password-login'), 'apply');
  await page.locator('.card').nth(2).locator('input[role="switch"]').click();
  dlg = page.getByRole('dialog');
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('.plan li')).toHaveCount(2);
  await assertZeroCjkLeak(page, 'M4 Inbound password-login dialog');
  await dlg.locator('footer button[type="submit"]').click();
  await expect(dlg).toBeHidden();
  await expect(page.locator('.banner.bad[role="alert"]')).toBeVisible();
  await assertZeroCjkLeak(page, 'M4 Inbound UAC cancelled error banner');
  app.clearRoute('POST', '/api/local/password-login', 'apply');

  await page.locator('.card').nth(2).locator('.row').nth(1).locator('button').click();
  dlg = page.getByRole('dialog');
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('.plan li')).toHaveCount(1);
  await assertZeroCjkLeak(page, 'M4 Inbound peers dialog any');
  await dlg.locator('input[type="radio"]').nth(1).check();
  const peersInput = dlg.locator('input[type="text"]');
  await peersInput.fill('999.1.1.1');
  await expect(peersInput).toHaveAttribute('aria-invalid', 'true');
  await assertZeroCjkLeak(page, 'M4 Inbound peers dialog error');
  await peersInput.fill(`${PRIMARY_IP}, 192.0.2.40`);
  await expect(dlg.locator('.plan li')).toHaveCount(1);
  await assertZeroCjkLeak(page, 'M4 Inbound peers dialog selected plan');
  await dlg.locator('button[value="cancel"]').click();
  await expect(dlg).toBeHidden();

  await page.locator('.card').nth(3).locator('input[role="switch"]').click();
  dlg = page.getByRole('dialog');
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('.plan li')).toHaveCount(1);
  await assertZeroCjkLeak(page, 'M4 Inbound autostart dialog');
  await dlg.locator('button[value="cancel"]').click();
  await expect(dlg).toBeHidden();

  await page.locator('.card').nth(3).locator('.row').nth(1).locator('button').click();
  dlg = page.getByRole('dialog');
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('.plan li')).toHaveCount(3);
  await assertZeroCjkLeak(page, 'M4 Inbound port dialog plan');
  const portInput = dlg.locator('input[type="text"]');
  await portInput.fill('70000');
  await expect(portInput).toHaveAttribute('aria-invalid', 'true');
  await assertZeroCjkLeak(page, 'M4 Inbound port dialog error');
  await dlg.locator('button[value="cancel"]').click();
  await expect(dlg).toBeHidden();

  await page.setViewportSize({ width: 700, height: 800 });
  await assertZeroCjkLeak(page, 'M4 Inbound active 700x800');
  await assertNoHorizontalScroll(page);
  await page.setViewportSize({ width: 1280, height: 800 });

  app.patchLocal({ keys: [], passwordLogin: true });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.locator('.card').nth(1).locator('.row')).toHaveCount(1);
  await page.locator('.card').nth(2).locator('input[role="switch"]').click();
  dlg = page.getByRole('dialog');
  await expect(dlg).toBeVisible();
  await assertZeroCjkLeak(page, 'M4 Inbound zero-keys dialog');
  await dlg.locator('footer button').click();
  await expect(dlg).toBeHidden();

  app.patchLocal({ service: { installed: true, running: false, autostart: true, port: 22 } });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.locator('.card.empty h2')).toBeVisible();
  await assertZeroCjkLeak(page, 'M4 Inbound stopped state');
  await page.locator('.card.empty button').click();
  dlg = page.getByRole('dialog');
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('.plan li')).toHaveCount(2);
  await assertZeroCjkLeak(page, 'M4 Inbound enable service dialog');
  await dlg.locator('button[value="cancel"]').click();
  await expect(dlg).toBeHidden();

  app.setLocal({
    platform: 'macos',
    computer: 'MAC-NODE',
    user: 'design',
    ips: [{ addr: MAC_IP, label: '局域网 · 推荐', preferred: true }],
    service: { installed: true, running: false, port: 22, managedBy: 'system-settings' },
    passwordLogin: true,
    peers: [],
    keys: [],
  });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.locator('.banner.info')).toBeVisible();
  await assertZeroCjkLeak(page, 'M4 Inbound macOS off');

  app.patchLocal({ service: { installed: true, running: true, port: 22, managedBy: 'system-settings' } });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByText(`ssh design@${MAC_IP}`, { exact: true })).toBeVisible();
  await assertZeroCjkLeak(page, 'M4 Inbound macOS on');

  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Backups & Restore', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Backups & Restore', exact: true })).toBeVisible();
  await expect(page.locator('.card .row')).toHaveCount(4);
  await assertZeroCjkLeak(page, 'M4 Backups list');
  await assertNoHorizontalScroll(page);

  await page.locator('.card .row').nth(1).locator('button').click();
  dlg = page.getByRole('dialog');
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('.plan li')).toHaveText(['sshd_config']);
  await assertZeroCjkLeak(page, 'M4 Backups restore dialog');
  await assertNoHorizontalScroll(page);
  await dlg.locator('button[value="cancel"]').click();
  await expect(dlg).toBeHidden();

  await page.setViewportSize({ width: 700, height: 800 });
  await assertZeroCjkLeak(page, 'M4 Backups list 700x800');
  await assertNoHorizontalScroll(page);
});
