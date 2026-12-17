import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { FAKE_SSH, SSH_KEYSCAN, makeKey, managedBlock, runAsync, sandbox } from './helpers.mjs';
import { startPeer } from '../lab/peer.mjs';

const ip = '127.0.0.1';
const alias = 'sel-test';

for (const sftp of [true, false]) {
  test(`connect test with system OpenSSH, SFTP enabled=${sftp}`, async t => {
    const box = sandbox();
    t.after(box.cleanup);
    for (const name of Object.keys(box.env)) {
      if (/^SSH_EASY_LINK_(FAKE_|SSH|TEST_DIAL_HOST)/.test(name)) delete box.env[name];
    }
    const peer = await startPeer({ sftp });
    t.after(() => peer.close());
    const { port, user, hostname, fingerprint } = peer;
    const { key, line } = makeKey(box.ssh, 'id_ed25519_ssh_link');
    peer.authorizedKeys.add(line.split(' ').slice(0, 2).join(' '));
    fs.writeFileSync(box.config, managedBlock(alias, { ip, port, user, key }) + '    StdinNull yes\n');
    const { stdout } = await promisify(execFile)(SSH_KEYSCAN, ['-T', '3', '-p', String(port), '-t', 'ecdsa', ip],
      { env: box.env, windowsHide: true, timeout: 8000 });
    fs.writeFileSync(box.knownHosts, stdout);
    const target = path.join(box.root, 'target.json');
    const data = JSON.stringify({
      Format: 'WindowsSshLinkTarget', Version: 1, Computer: hostname, Alias: alias, Ip: ip, Port: port, User: user,
      HostKeys: [{ Line: stdout.trim().split(' ').slice(1).join(' '), Fingerprint: fingerprint }],
    });
    fs.writeFileSync(target, data);
    for (const args of [['--alias', alias], ['--target-file', target]]) {
      const lang = args[0] === '--alias' ? 'zh' : 'en';
      const r = await runAsync(['connect', 'test', ...args, '--json', '--lang', lang], { env: box.env });
      if (lang === 'en') assert.doesNotMatch(r.json.Rows.at(-1).Detail, /[一-鿿]/);
      assert.deepEqual(r.json.Rows.map(x => x.Stage).slice(-3), ['whoami', 'hostname', 'SFTP 子系统']);
      assert.equal(r.json.Rows.at(-1).State, sftp ? 'PASS' : 'FAIL');
      assert.equal(r.code, sftp ? 0 : 1);
      assert.equal(r.json.Success, sftp);
      if (!sftp) assert.match(r.json.Rows.at(-1).Remedy, /Subsystem sftp/);
    }
    assert.equal(fs.readFileSync(target, 'utf8'), data);
    fs.writeFileSync(target, JSON.stringify({ ...JSON.parse(data), Computer: 'other-node' }));
    const mismatch = await runAsync(['connect', 'test', '--target-file', target, '--json'], { env: box.env });
    assert.equal(mismatch.json.Rows.at(-1).Stage, 'hostname');
    assert.equal(mismatch.code, 1);
    assert.equal(peer.events.filter(e => e === 'sftp').length, sftp ? 2 : 0);
  });
}

test('SFTP checks strict options, sanitizes output and reaps stalled process trees', async t => {
  const box = sandbox();
  t.after(box.cleanup);
  const peer = await startPeer();
  t.after(() => peer.close());
  const { key } = makeKey(box.ssh);
  fs.writeFileSync(box.config, managedBlock(alias, { ip, port: peer.port, key }));
  const log = path.join(box.root, 'calls');
  for (const mode of ['ok', 'banner', 'nonzero', 'hang', 'hang-exit']) {
    fs.writeFileSync(log, '');
    const env = { ...box.env, SSH_EASY_LINK_SSH: FAKE_SSH, FAKE_SSH_MODE: 'ok', FAKE_SSH_LOG: log, FAKE_SFTP: mode };
    const r = await runAsync(['connect', 'test', '--alias', alias, '--json'], { env, timeout: 16000 });
    const row = r.json.Rows.at(-1);
    assert.equal(row.Stage, 'SFTP 子系统');
    assert.equal(row.State, mode === 'ok' ? 'PASS' : 'FAIL');
    assert.doesNotMatch(r.stdout + r.stderr, /untrusted-marker/);
    const calls = fs.readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const probes = calls.filter(args => args.includes('-s'));
    assert.equal(probes.length, 1);
    assert.deepEqual(probes[0].slice(-6), ['-o', 'StdinNull=no', '-T', '-s', alias, 'sftp']);
    assert.deepEqual(probes[0].slice(0, -6), calls.find(args => args.at(-1) === 'whoami').slice(0, -2));
    if (mode.startsWith('hang')) {
      assert.match(row.Detail, /超时/);
      for (const suffix of ['.pid', '.grandchild.pid']) {
        const pid = Number(fs.readFileSync(log + suffix, 'utf8'));
        assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
      }
    }
  }
});
