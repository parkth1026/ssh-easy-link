import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import ssh2 from 'ssh2';
import { waitFor } from '../m2/helpers.mjs';
import { withLab } from './lab.mjs';
import { generateLabKey } from './peer.mjs';

function readState(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
}

function dedicatedKey(ssh) {
  return readState(path.join(ssh, 'id_ed25519_ssh_link.pub')).trim().split(/\s+/).slice(0, 2).join(' ');
}

async function cancelDuringInstall({ web, peer, body }) {
  const deadline = performance.now() + 20_000;
  while (!peer.events.includes('install')) {
    assert.ok(performance.now() < deadline, '等待远端安装超时');
    await delay(25);
  }
  const busy = await waitFor(web.request('/api/pair/link', { body }), 8_000, '并发请求超时');
  assert.equal(busy.status, 409);
  assert.equal(busy.json?.error?.code, 'BUSY');
  const res = await waitFor(web.request('/api/pair/cancel', { body: {} }), 8_000, '取消请求超时');
  assert.equal(res.status, 200);
  assert.ok(res.json?.cancelled === true);
}

async function failedLink({ web, body, peer }, { cancel = false, retained = false } = {}) {
  const other = generateLabKey();
  const unrelated = other.type + ' ' + other.getPublicSSH().toString('base64');
  peer.authorizedKeys.add(unrelated);
  const { config, knownHosts, ssh } = web.box;
  const before = [config, knownHosts].map(readState);
  const start = peer.events.length;
  const [response] = await Promise.all([
    waitFor(web.request('/api/pair/link', { body }), cancel ? 30_000 : 60_000, '配对请求超时'),
    cancel && cancelDuringInstall({ web, peer, body }),
  ]);

  assert.equal(response.status, 200);
  assert.ok(!response.text.includes(body.password), '报告泄露测试口令');
  const report = response.json;
  assert.ok(report?.Success === false && report.Rows.some(row => row.State === 'FAIL'), '未报告配对失败');
  assert.ok(readState(config) === before[0], '本机 SSH 配置未恢复');
  assert.ok(readState(knownHosts) === before[1], '本机主机信任记录未恢复');
  assert.ok(peer.authorizedKeys.has(unrelated), '误删原有授权');
  assert.equal(peer.authorizedKeys.size, retained ? 2 : 1);
  if (retained) {
    const installed = dedicatedKey(ssh);
    assert.ok(installed !== unrelated && peer.authorizedKeys.has(installed), '未找到本次安装的公钥');
  }
  assert.ok(!peer.events.slice(start).includes('publickey'), '意外通过公钥认证');
  return report;
}

function checkStage(report, stage, state = 'FAIL') {
  assert.ok(report.Rows.some(row => row.Stage === stage && row.State === state), stage + ' 应为 ' + state);
}

test('错误口令不安装公钥，允许重新输入', () => withLab({}, async lab => {
  const body = { ...lab.body, password: lab.body.password + 'x' };
  const report = await failedLink({ ...lab, body });
  checkStage(report, '密码认证');
  assert.ok(report.Meta?.retry === 'password');
  assert.ok(lab.peer.events.includes('password'));
  assert.ok(!lab.peer.events.includes('install'));
}));

test('主机指纹不匹配时不发送口令', () => withLab({}, async lab => {
  const fingerprint = 'SHA256:' + randomBytes(32).toString('base64').replace(/=$/, '');
  const report = await failedLink({ ...lab, body: { ...lab.body, fingerprint } });
  checkStage(report, '主机指纹');
  assert.ok(!lab.peer.events.includes('password'));
  assert.ok(!lab.peer.events.includes('install'));
}));

for (const fault of ['reject-key', 'revoke-fails']) {
  const retained = fault === 'revoke-fails';
  test(retained ? '撤销失败时明确警告并保留本机回退结果' : '公钥认证被拒后只撤销本次授权', () =>
    withLab({ fault }, async lab => {
      const report = await failedLink(lab, { retained });
      const { events } = lab.peer;
      assert.ok(events.includes('install') && events.indexOf('revoke') > events.indexOf('install'));
      checkStage(report, '公钥认证');
      checkStage(report, '回滚', retained ? 'WARN' : 'PASS');
      assert.ok(report.Meta?.rolledBack === !retained);
    }));
}

test('安装挂起时拒绝并发配对，取消后可重新配对', () => withLab({ fault: 'hold-install' }, async lab => {
  const report = await failedLink(lab, { cancel: true });
  checkStage(report, '取消');
  assert.ok(report.Meta?.cancelled === true && report.Executed === false);
  lab.peer.setFault('none');
  const result = await lab.web.request('/api/pair/link', { body: lab.body });
  assert.ok(result.status === 200 && result.json?.Success === true);
  assert.ok(lab.peer.authorizedKeys.has(dedicatedKey(lab.web.box.ssh)));
  assert.ok(lab.peer.events.includes('publickey'));
}));

async function probeMethods(peer) {
  const client = new ssh2.Client();
  let methods;
  const start = peer.events.length;
  try {
    client.connect({
      host: '127.0.0.1', port: peer.port, username: peer.user, readyTimeout: 5000,
      hostVerifier: key => 'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=$/, '') === peer.fingerprint,
      authHandler(available) {
        if (available === null) return 'none';
        methods = available;
        return false;
      },
    });
    await assert.rejects(once(client, 'ready'), { level: 'client-authentication' });
    assert.ok(methods?.includes('publickey'), '未收到服务端认证方式');
    assert.ok(!peer.events.slice(start).includes('password'));
    return methods;
  } finally {
    const closed = once(client, 'close');
    client.end();
    await closed;
  }
}

for (const [fault, title, restored, passwordEnabled] of [
  ['none', '恢复后关闭临时密码登录，公钥仍可用', true, false],
  ['restore-fails', '恢复失败时明确警告，密码登录仍开启且公钥可用', false, true],
  ['restore-unconfirmed', '恢复脚本报告成功但密码登录仍开启时明确警告', false, true],
  ['restore-wrong-user', '恢复后密码登录已关闭但账号不匹配时明确警告', false, false],
]) {
  test(title, () =>
    withLab({ fault, tempPassword: true }, async ({ web, body, peer, verifyReconnect }) => {
      const { status, json } = await web.request('/api/pair/link', { body });
      assert.equal(status, 200);
      assert.equal(json.Success, true);
      assert.ok(peer.events.includes('restore'));
      assert.equal((await probeMethods(peer)).includes('password'), passwordEnabled);
      assert.equal(peer.events.slice(peer.events.indexOf('restore')).includes('whoami'), !passwordEnabled);
      checkStage(json, '恢复密码登录', restored ? 'PASS' : 'WARN');
      assert.equal(json.Meta.passwordLoginRestored, restored);
      assert.equal(json.Meta.sshdRestarted, restored);
      peer.setFault('none');
      await verifyReconnect();
    }));
}

function checkUnconfirmed(report, events) {
  assert.ok(events.includes('install') && !events.includes('revoke'));
  assert.ok(report.Success === false && report.Meta?.retry === 'all');
  checkStage(report, '公钥放置');
  assert.ok(report.Meta.rolledBack !== true && !report.Rows.some(row => row.Stage === '回滚' && row.State === 'PASS'));
}

test('安装后断线时远端已新增授权，不能误报成功、已回滚或口令错误', () =>
  withLab({ fault: 'drop-after-install' }, async lab => {
    const report = await failedLink(lab, { retained: true });
    checkUnconfirmed(report, lab.peer.events);
  }));

async function pair({ web, body, peer }) {
  const result = await web.request('/api/pair/link', { body });
  assert.ok(result.status === 200 && result.json?.Success === true);
  const key = dedicatedKey(web.box.ssh);
  assert.ok(peer.authorizedKeys.size === 1 && peer.authorizedKeys.has(key));
  return key;
}

test('修复丢失的授权，重复修复不增加授权，修复断线不撤销原有公钥', () =>
  withLab({}, async lab => {
    const { web, body, peer } = lab;
    const key = await pair(lab);
    assert.ok(peer.authorizedKeys.delete(key));
    const endpoint = '/api/hosts/' + body.alias + '/repair';
    const request = { body: { apply: true, password: body.password } };
    for (const fault of ['none', 'none', 'drop-after-install']) {
      if (fault !== 'none') peer.setFault(fault);
      const start = peer.events.length;
      const response = await web.request(endpoint, request);
      const events = peer.events.slice(start);
      assert.equal(response.status, 200);
      assert.ok(peer.authorizedKeys.size === 1 && peer.authorizedKeys.has(key));
      assert.ok(!events.includes('revoke'));
      if (fault === 'none') {
        assert.ok(response.json?.Success === true && response.json.Executed === true);
        assert.ok(events.includes('install') && events.includes('publickey'));
      } else {
        checkUnconfirmed(response.json, events);
      }
    }
  }));

test('同一把公钥已获授权，新增别名时认证被拒也不撤销原授权', () =>
  withLab({}, async lab => {
    await pair(lab);
    lab.peer.setFault('reject-key');
    const start = lab.peer.events.length;
    const body = { ...lab.body, alias: 'sel-lab-second' };
    const report = await failedLink({ ...lab, body }, { retained: true });
    checkStage(report, '公钥放置', 'PASS');
    checkStage(report, '公钥认证');
    const events = lab.peer.events.slice(start);
    assert.ok(events.includes('install') && !events.includes('revoke'));
  }));
