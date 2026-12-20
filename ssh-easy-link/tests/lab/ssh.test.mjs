import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { withLab } from './lab.mjs';

for (const [title, tempPassword] of [
  ['API 使用已有密码登录配对，退出后重连并撤销授权', false],
  ['API 配对后关闭临时密码登录，退出后重连并撤销授权', true],
]) {
  test(title, async () => {
    await withLab({ tempPassword }, async ({ web, peer, body, verifyReconnect }) => {
      const { status, json } = await web.request('/api/pair/link', { body });
      assert.equal(status, 200);
      assert.equal(json.Success, true);
      assert.equal(json.Meta.alias, body.alias);
      assert.equal(json.Meta.remoteHost, peer.hostname);
      assert.equal(json.Meta.passwordLoginRestored, true);
      assert.equal(json.Meta.sshdRestarted, tempPassword);
      const expected = ['password', 'install', 'publickey', 'whoami', 'publickey', 'hostname'];
      if (tempPassword) expected.push('publickey', 'restore', 'publickey', 'whoami');
      assert.deepEqual(peer.events, expected);
      peer.setFault('hostname-wait-for-eof');
      await verifyReconnect();
    });
  });
}

test('Automatic copy distinguishes write failure from contention', () =>
  withLab({}, async ({ web, body }) => {
    fs.mkdirSync(web.clipboardFile);
    const { json } = await web.request('/api/pair/link', { body });
    assert.equal(json.Success, true);
    assert.equal(json.Meta.clipboard, 'failed');
    assert.deepEqual(fs.readdirSync(web.clipboardFile), []);
    fs.rmdirSync(web.clipboardFile);
    const text = `ssh ${body.alias}`;
    const retry = await web.request('/api/clipboard', { body: { purpose: 'final', text } });
    assert.deepEqual(retry.json, { ok: true });
    assert.equal(JSON.parse(fs.readFileSync(web.clipboardFile, 'utf8')).text, text);
  }));
