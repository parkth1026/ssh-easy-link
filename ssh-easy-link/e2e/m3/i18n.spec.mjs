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

const ALLOWED_CJK_TOKENS = [
  '中文',
  '办公室电脑',
  '设计部三楼渲染主机-mac-studio',
  '重装后的电脑',
];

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

test('M3 EN mode: Pair Workspace form, OS tabs, clipboard busy fallback, validation errors, failure banners, running view, and done view have zero CJK leaks', async ({ page, app }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 800 });

  app.setBootstrap('windows', port => {
    const install = `powershell -nop -ep Bypass -c "Write-Host 'Install OpenSSH (fixture)'"`;
    const config = `powershell -nop -ep Bypass -c "sv p ${port};Write-Host 'Ready'"`;
    return {
      kind: 'command',
      shell: 'windows',
      steps: [
        { id: 'install', label: '安装 OpenSSH', text: install, length: install.length },
        { id: 'config', label: '配置并开启 SSH', text: config, length: config.length },
      ],
    };
  });

  await app.open(page);
  await page.getByRole('button', { name: 'EN', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'My Connections', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Pair a Computer', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Pair a Computer', exact: true })).toBeVisible();
  await assertZeroCjkLeak(page, 'M3 Pair form initial Windows');
  await assertNoHorizontalScroll(page);

  app.setClipboardBusy('rdpclip.exe');
  await page.locator('.card-remote .code button').first().click();
  await expect(page.locator('.manual-fallback')).toBeVisible();
  await assertZeroCjkLeak(page, 'M3 Pair clipboard busy fallback');
  app.setClipboardBusy(null);

  await page.locator('label[for="pair-os-macos"]').click();
  await assertZeroCjkLeak(page, 'M3 Pair form macOS');
  await page.locator('label[for="pair-os-linux"]').click();
  await assertZeroCjkLeak(page, 'M3 Pair form Linux');
  await page.locator('label[for="pair-os-windows"]').click();

  await page.setViewportSize({ width: 700, height: 800 });
  await assertZeroCjkLeak(page, 'M3 Pair form 700x800');
  await assertNoHorizontalScroll(page);
  await page.setViewportSize({ width: 1280, height: 800 });

  const ipInput = page.locator('#pair-ip');
  const userInput = page.locator('#pair-user');
  const pwInput = page.locator('#pair-pw');

  await ipInput.fill(LOCAL_IP);
  await expect(ipInput).toHaveAttribute('aria-invalid', 'true');
  await assertZeroCjkLeak(page, 'M3 Pair local IP validation error');

  await ipInput.fill(`${TARGET_IP}:70000`);
  await expect(ipInput).toHaveAttribute('aria-invalid', 'true');
  await assertZeroCjkLeak(page, 'M3 Pair port validation error');

  app.setProbe({ ready: false, reason: 'PORT_CLOSED' });
  app.setLinkResult(
    report(
      'link',
      true,
      [row('TCP', 'FAIL', `连不上 ${TARGET_IP}:22（密码未发送）。`)],
      { retry: 'bootstrap' },
    ),
  );

  await ipInput.fill(TARGET_IP);
  await userInput.fill('Administrator');
  await pwInput.fill(MARKER_PW);

  await page.locator('.alias-inline button').click();
  const aliasInput = page.locator('#pair-alias');
  await aliasInput.fill(ALIASES.raw);
  await expect(aliasInput).toHaveAttribute('aria-invalid', 'true');
  await assertZeroCjkLeak(page, 'M3 Pair duplicate alias error');

  await aliasInput.fill('bad*alias');
  await expect(aliasInput).toHaveAttribute('aria-invalid', 'true');
  await assertZeroCjkLeak(page, 'M3 Pair invalid alias error');

  await aliasInput.fill('win-target-box');
  await expect(aliasInput).not.toHaveAttribute('aria-invalid', 'true');

  await expect(page.locator('.pair-escape button')).toBeVisible();
  await page.locator('.pair-escape button').click();
  await expect(page.locator('.card-mine [role="alert"]')).toBeVisible();
  await assertZeroCjkLeak(page, 'M3 Pair bootstrap failure banner');

  app.setProbe({ ready: true, detectedOs: 'windows', hostKey: { fingerprint: TARGET_FP } });
  app.setLinkResult(
    report(
      'link',
      true,
      [
        row('TCP', 'PASS', `${TARGET_IP}:22 已连通`),
        row('密码认证', 'FAIL', '密码不对，或者账号不存在。'),
      ],
      { retry: 'password' },
    ),
  );
  await page.locator('.card-mine [role="alert"] button').click();
  await expect(page.locator('#start-pair')).toBeEnabled();
  await page.locator('#start-pair').click();
  await expect(page.locator('.card-mine [role="alert"]')).toBeVisible();
  await assertZeroCjkLeak(page, 'M3 Pair password failure banner');

  app.setLinkResult(
    report(
      'link',
      true,
      [
        row('TCP', 'PASS', `${TARGET_IP}:22 已连通`),
        row('公钥放置', 'FAIL', '写入远端公钥或权限失败。'),
        row('回滚', 'PASS', '已恢复对方 sshd_config 并重启 sshd。'),
      ],
      { retry: 'all', rolledBack: true },
    ),
  );
  await pwInput.fill(MARKER_PW);
  await page.locator('#start-pair').click();
  await expect(page.locator('.card-mine [role="alert"]')).toBeVisible();
  await assertZeroCjkLeak(page, 'M3 Pair rolled-back failure banner');
  await app.assertZeroMarkerLeak(page);
});

test('M3 EN mode: Pair running view and done view (including clipboard-busy manual fallback) have zero CJK leaks and zero horizontal scroll', async ({ page, app }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  app.setBootstrap('windows', port => {
    const install = `powershell -nop -ep Bypass -c "Write-Host 'Install OpenSSH (fixture)'"`;
    const config = `powershell -nop -ep Bypass -c "sv p ${port};Write-Host 'Ready'"`;
    return {
      kind: 'command',
      shell: 'windows',
      steps: [
        { id: 'install', label: '安装 OpenSSH', text: install, length: install.length },
        { id: 'config', label: '配置并开启 SSH', text: config, length: config.length },
      ],
    };
  });
  app.setProbe({ ready: true, detectedOs: 'windows', hostKey: { fingerprint: TARGET_FP } });
  app.setClipboardBusy('rdpclip.exe');
  app.holdLink();

  const queryUrl = new URL(app.url);
  queryUrl.search = '?lang=en';
  await page.goto(queryUrl.toString());

  await page.getByRole('button', { name: 'Pair a Computer', exact: true }).click();
  await page.locator('#pair-ip').fill(TARGET_IP);
  await expect(page.locator('#start-pair')).toBeDisabled();
  await page.locator('#pair-user').fill('Administrator');
  await page.locator('#pair-pw').fill(MARKER_PW);
  await expect(page.locator('#start-pair')).toBeEnabled();
  await page.locator('#start-pair').click();

  await expect(page.locator('.pair-solo .wcard h2')).toBeVisible();
  await assertZeroCjkLeak(page, 'M3 Pair running view');
  await assertNoHorizontalScroll(page);

  app.releaseLink();
  await expect(page.locator('.done-hero h2')).toBeVisible();
  await expect(page.locator('.manual-fallback')).toBeVisible();
  await assertZeroCjkLeak(page, 'M3 Pair done view');
  await assertNoHorizontalScroll(page);

  await page.setViewportSize({ width: 700, height: 800 });
  await assertZeroCjkLeak(page, 'M3 Pair done view 700x800');
  await assertNoHorizontalScroll(page);
  await app.assertZeroMarkerLeak(page);
});
