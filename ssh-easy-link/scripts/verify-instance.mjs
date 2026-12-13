import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { EXE, PACKAGE } from '../tests/m1/helpers.mjs';

const file = process.env.SSH_EASY_LINK_CHILD_REPORT || 'artifacts/verify/instance-' + randomUUID() + '.json';
const results = Object.fromEntries([
  'build', 'launch', 'process', 'owner', 'instance', 'unauthorized', 'hostsBefore',
  'browser', 'emptyList', 'reload', 'openPair', 'form', 'browserClosed', 'noSubmit', 'hostsAfter', 'cleanup',
].map(name => [name, 'NOT_RUN']));
const report = { feature: 'hosts-add', status: 'FAIL', results, observed: {} };

async function step(name, run) {
  results[name] = 'FAIL';
  const value = await run();
  results[name] = 'PASS';
  return value;
}

function sha256(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

async function checkHosts(web, phase) {
  const response = await web.request('/api/hosts');
  assert.equal(response.status, 200);
  assert.ok(Array.isArray(response.json.hosts));
  report.observed[phase] = response.json.hosts.length;
  assert.deepEqual(response.json.hosts, []);
}

async function doctor(web) {
  await step('process', () => {
    const { child } = web.proc;
    assert.equal(child.exitCode, null);
    assert.equal(child.signalCode, null);
    process.kill(child.pid, 0);
    assert.equal(child.spawnfile, EXE);
    assert.equal(sha256(child.spawnfile), report.exeSha256);
  });
  await step('owner', () => {
    const owner = JSON.parse(fs.readFileSync(path.join(web.box.data, 'web-instance', 'owner.json'), 'utf8'));
    assert.ok(web.token && web.port > 0);
    assert.equal(owner.port, web.port);
    assert.equal(owner.token, web.token);
  });
  await step('instance', async () => {
    const response = await web.request('/api/instance');
    report.observed.authorizedStatus = response.status;
    assert.equal(response.status, 200);
    assert.deepEqual(response.json, { ready: true, address: new URL(web.url).hostname, port: web.port });
  });
  await step('unauthorized', async () => {
    const denied = await web.request('/api/instance', { authorized: false });
    report.observed.unauthorizedStatus = denied.status;
    assert.equal(denied.status, 403);
    assert.equal(denied.json.error.code, 'BAD_TOKEN');
  });
  await step('hostsBefore', () => checkHosts(web, 'hostsBefore'));
}

async function drive(web) {
  const { browser, expect } = await step('browser', async () => {
    const { chromium, expect } = await import('@playwright/test');
    return { browser: await chromium.launch({ headless: true }), expect };
  });
  report.observed.pairRequests = 0;
  try {
    const page = await step('emptyList', async () => {
      const page = await browser.newPage();
      page.setDefaultTimeout(10000);
      page.on('request', request => {
        if (new URL(request.url()).pathname === '/api/pair/link') report.observed.pairRequests++;
      });
      await page.goto(web.url);
      await expect(page.getByRole('heading', { name: '还没有连好的电脑' })).toBeVisible();
      await expect(page.locator('.hcard')).toHaveCount(0);
      return page;
    });
    await step('reload', async () => {
      assert.ok(!page.url().includes('#t='));
      await page.reload();
      await expect(page.getByRole('heading', { name: '还没有连好的电脑' })).toBeVisible();
      assert.ok(!page.url().includes('#t='));
    });
    await step('openPair', async () => {
      await page.getByRole('button', { name: '连一台新电脑' }).click();
      await expect(page.getByRole('heading', { name: '连一台新电脑' })).toBeVisible();
      await expect(page.getByRole('heading', { name: '还没有连好的电脑' })).toHaveCount(0);
    });
    await step('form', async () => {
      const card = page.getByRole('region', { name: '在这台电脑填写对方信息' });
      await expect(card).toBeVisible();
      for (const field of [card.getByLabel(/对方地址/), card.getByLabel(/对方登录账号/)]) {
        await expect(field).toBeVisible();
        await expect(field).toBeEditable();
        await expect(field).toHaveValue('');
      }
      await expect(card.getByRole('button', { name: '先填对方地址与账号' })).toBeDisabled();
    });
  } finally {
    await step('browserClosed', () => browser.close());
  }
  await step('noSubmit', () => assert.equal(report.observed.pairRequests, 0));
  await step('hostsAfter', () => checkHosts(web, 'hostsAfter'));
}

try {
  delete process.env.DEBUG;
  delete process.env.PWDEBUG;
  await step('build', () => {
    if (!process.env.SSH_EASY_LINK_TEST_RUN) execFileSync(process.execPath, ['scripts/build.mjs'], {
      cwd: PACKAGE, env: { ...process.env, CI: '1' }, stdio: 'ignore', windowsHide: true,
    });
    report.exeSha256 = sha256(EXE);
  });
  results.launch = 'FAIL';
  const { withLab } = await import('../tests/lab/lab.mjs');
  let sandbox, child, verificationError;
  await withLab({}, async ({ web }) => {
    results.launch = 'PASS';
    sandbox = web.box.root;
    child = web.proc.child;
    results.cleanup = 'FAIL';
    try {
      await doctor(web);
      await drive(web);
    } catch (error) {
      verificationError = error;
    }
  });
  assert.ok(child.exitCode !== null || child.signalCode !== null);
  assert.ok(!fs.existsSync(sandbox));
  results.cleanup = 'PASS';
  if (verificationError) throw verificationError;
  if (Object.values(results).every(value => value === 'PASS')) report.status = 'PASS';
} catch {
  report.status = 'FAIL';
}

try {
  const target = path.join(PACKAGE, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  assert.deepEqual(JSON.parse(fs.readFileSync(target, 'utf8')), report);
  console.log(report.status, 'ssh-easy-link/' + file);
  if (report.status !== 'PASS') process.exitCode = 1;
} catch {
  console.error('FAIL 验证报告写入或回读失败');
  process.exitCode = 1;
}
