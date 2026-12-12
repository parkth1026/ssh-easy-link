import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from '@playwright/test';
import { withLab } from './lab.mjs';

for (const { title, options, label, detail, status } of [
  {
    title: '浏览器确认临时密码登录已关闭，退出后按别名免密登录',
    options: { tempPassword: true }, label: '临时密码登录已关回', detail: 'sshd 已重启', status: 'pass',
  },
  {
    title: '浏览器显示保留原有登录设置，退出后按别名免密登录',
    options: { tempPassword: false }, label: '已保留原有登录设置', status: 'wait',
  },
  {
    title: '浏览器警告未确认临时密码登录已关闭，退出后按别名免密登录',
    options: { tempPassword: true, fault: 'restore-fails' },
    status: 'warn',
    label: '未确认临时密码登录已关闭',
    detail: '请检查对方电脑的密码登录设置',
  },
]) {
  test(title, () =>
    withLab(options, async ({ web, body, peer, verifyReconnect }) => {
      let step = '启动浏览器';
      let browser;
      try {
        browser = await chromium.launch({ headless: true });
        const page = await browser.newPage();
        step = '打开配对页';
        await page.goto(web.url);
        await page.getByRole('button', { name: '连一台新电脑' }).first().click();
        const card = page.getByRole('region', { name: '在这台电脑填写对方信息' });
        step = '探测 SSH';
        await card.getByLabel(/对方地址/).fill(body.ip + ':' + body.port);
        await page.getByText('✓ SSH 已就绪', { exact: true }).waitFor();
        step = '填写账号、测试口令和别名';
        await card.getByLabel(/对方登录账号/).fill(body.user);
        await card.getByPlaceholder('对方电脑的开机/登录密码', { exact: true }).fill(body.password);
        await card.getByRole('button', { name: '改名', exact: true }).click();
        await card.getByLabel('给它起个名字').fill(body.alias);
        step = '提交配对';
        await card.getByRole('button', { name: /开始连接/ }).click();
        step = '等待配对成功';
        await page.getByRole('heading', { name: '已连好「' + body.alias + '」', exact: true })
          .waitFor({ timeout: 60_000 });
        await page.getByText('✓ 免密已通', { exact: true }).waitFor();
        await page.getByText('ssh ' + body.alias, { exact: true }).waitFor();
        const checks = page.getByRole('listitem');
        assert.ok(await checks.filter({ hasText: '免密码登录通过' }).getByText('publickey').isVisible());
        const result = checks.filter({ hasText: label });
        assert.ok(await result.getByText(label, { exact: true }).isVisible());
        if (detail) assert.ok(await result.getByText(detail, { exact: true }).isVisible());
        assert.ok(await result.and(page.locator('li.' + status)).locator('.ic').isVisible());
        if (status !== 'pass') {
          assert.equal(await checks.filter({ hasText: /临时密码登录已关回|sshd 已重启/ }).count(), 0);
        }
      } catch {
        throw new Error('浏览器配对失败，阶段为' + step);
      } finally {
        await browser?.close().catch(() => { throw new Error('浏览器未正常关闭'); });
      }

      for (const event of ['password', 'install', 'publickey', 'whoami', 'hostname']) {
        assert.ok(peer.events.includes(event), '缺少远端事件 ' + event);
      }
      assert.equal(peer.events.includes('restore'), options.tempPassword);
      await verifyReconnect();
    }));
}
