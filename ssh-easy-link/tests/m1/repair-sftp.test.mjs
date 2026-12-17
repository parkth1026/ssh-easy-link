import test from 'node:test';
import assert from 'node:assert/strict';
import { startSandboxWeb } from '../m2/helpers.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { sandbox, run } from './helpers.mjs';

test('repair-sftp previews, appends once and restores typed machine Path', t => {
  const box = sandbox();
  t.after(box.cleanup);
  const env = { ...box.env, SSH_EASY_LINK_LOCAL_SANDBOX: box.root, SSH_EASY_LINK_FAKE_ADMIN: '1' };
  const file = path.join(box.root, 'sftp.json');
  const before = { Exists: true, Kind: 'REG_EXPAND_SZ', Raw: '%SystemRoot%\\System32;' + 'C:\\tools;'.repeat(300) };
  const fixture = { Path: before, Directory: 'C:\\Program Files\\OpenSSH', Effective: 'forcecommand none\nsubsystem other other.exe\nSubsystem sftp sftp-server.exe -R' };
  fs.writeFileSync(file, JSON.stringify(fixture));
  const cli = (...args) => run(['accept', ...args, '--json', '--lang', 'en'], { env });
  const preview = cli('repair-sftp');
  assert.equal(preview.code, 2, preview.json?.Meta?.code ?? preview.json?.Rows?.[0]?.Stage);
  assert.equal(preview.json.Meta.needsAdmin, true);
  assert.match(preview.stdout, /read-only/);
  assert.ok(!preview.stdout.includes('tools'));
  assert.ok(!fs.existsSync(path.join(box.data, 'backups')));
  const apply = cli('repair-sftp', '--apply');
  assert.equal(apply.code, 0);
  const read = () => JSON.parse(fs.readFileSync(file)).Path;
  const after = { ...before, Raw: before.Raw + fixture.Directory };
  assert.deepEqual(read(), after);
  assert.equal(cli('repair-sftp', '--apply').code, 0);
  assert.equal(fs.readdirSync(path.join(box.data, 'backups')).length, 1);
  const manifest = path.join(apply.json.Backup, 'manifest.json');
  const restore = (...args) => cli('restore', '--manifest', manifest, ...args);
  assert.equal(restore().code, 2);
  const writePath = Path => fs.writeFileSync(file, JSON.stringify({ ...fixture, Path }));
  writePath({ ...after, Raw: after.Raw + ';C:\\extra' });
  assert.equal(restore('--apply').json.Meta.code, 'SFTP_PATH_DRIFT');
  assert.ok(read().Raw.endsWith('extra'));
  writePath(after);
  const original = fs.readFileSync(manifest);
  for (const mutate of [
    m => { m.MachinePath.Before.Raw = 'C:\\other'; },
    m => { m.MachinePath.Directory = 'C:\\other'; },
    m => { m.MachinePath.After.Kind = 'REG_SZ'; },
    m => { m.CreatedRules.push('other'); },
    m => { m.OperatorSid = 'invalid'; },
    m => { m.MachinePath = null; },
    m => { m.MachinePath.Key = 'other'; },
  ]) {
    const m = JSON.parse(original);
    mutate(m);
    fs.writeFileSync(manifest, JSON.stringify(m));
    assert.equal(restore('--apply').code, 1);
    assert.deepEqual(read(), after);
  }
  fs.writeFileSync(manifest, original);
  env.SSH_EASY_LINK_FAKE_ADMIN = '0';
  assert.equal(restore('--apply').json.Meta.code, 'NEEDS_ADMIN');
  env.SSH_EASY_LINK_FAKE_ADMIN = '1';
  delete env.SSH_EASY_LINK_LOCAL_SANDBOX;
  assert.equal(restore('--apply').json.Meta.code, 'SFTP_UNAVAILABLE');
  env.SSH_EASY_LINK_LOCAL_SANDBOX = box.root;
  const reverted = restore('--apply');
  assert.equal(reverted.code, 0);
  assert.deepEqual(read(), before);
  const undo = path.join(reverted.json.Backup, 'manifest.json');
  assert.equal(cli('restore', '--manifest', undo, '--apply').code, 0);
  assert.deepEqual(read(), after);
  assert.equal(restore('--apply').code, 0);
  assert.deepEqual(read(), before);
});

test('repair-sftp refuses unsafe effective configurations and conflicting paths', t => {
  const box = sandbox();
  t.after(box.cleanup);
  const env = { ...box.env, SSH_EASY_LINK_LOCAL_SANDBOX: box.root, SSH_EASY_LINK_FAKE_ADMIN: '1' };
  const file = path.join(box.root, 'sftp.json');
  const effective = 'forcecommand none\nsubsystem other other.exe\nsubsystem sftp sftp-server';
  const fixture = { Directory: 'C:\\Windows\\System32\\OpenSSH', Effective: effective,
    Path: { Exists: true, Kind: 'REG_SZ', Raw: 'C:\\tools' } };
  const check = (extra, code, ...args) => {
    const data = JSON.stringify({ ...fixture, ...extra });
    fs.writeFileSync(file, data);
    const result = run(['accept', 'repair-sftp', '--apply', '--json', ...args], { env });
    assert.equal(result.code, code);
    assert.equal(fs.readFileSync(file, 'utf8'), data);
    assert.ok(!fs.existsSync(path.join(box.data, 'backups')));
    return result;
  };
  for (const Effective of [
    '', 'forcecommand none', effective.replace('none', 'internal-sftp'),
    effective.replace('sftp sftp-server', 'SFTP sftp-server'),
    effective + '\nsubsystem sftp internal-sftp', effective + ' & echo',
    effective.replace('sftp-server', 'C:/custom/sftp-server.exe'),
  ]) check({ Effective }, 1);
  check({ Matched: effective.replace('sftp-server', 'custom.exe') }, 1,
    '--user', 'sel_nonexistent_probe_user', '--peer-ip', '192.0.2.10');
  check({ Conflicts: ['C:\\TOOLS'] }, 1);
  check({ Path: { ...fixture.Path, Raw: 'C:\\' + 'a'.repeat(32764) } }, 1);
  const internal = effective.replace('sftp-server', 'internal-sftp -R');
  check({ Effective: internal, Conflicts: ['C:\\tools'] }, 1);
  check({ Effective: internal, Path: { ...fixture.Path, Raw: 'relative' } }, 1);
  const present = check({
    Effective: internal,
    Path: { ...fixture.Path, Raw: 'C:\\tools;c:/windows/system32/openssh/;' + fixture.Directory },
    Conflicts: ['C:\\tools'],
  }, 0, '--lang', 'en');
  assert.deepEqual(present.json.Rows.map(row => row.State), ['WARN', 'INFO']);
  assert.match(present.stdout, /already contains/);
  assert.match(present.stdout, /connect test/);
  assert.match(present.stdout, /read-only/);
  check({ Path: { ...fixture.Path, Raw: 'c:/WINDOWS/system32/openssh/' } }, 0);
  check({ Path: { Exists: true, Kind: 'REG_EXPAND_SZ', Raw: '%SystemRoot%\\System32\\OpenSSH' } }, 0);
  env.SSH_EASY_LINK_FAKE_ADMIN = '0';
  check({}, 1);
  env.SSH_EASY_LINK_SANDBOX_PLATFORM = 'linux';
  env.SSH_EASY_LINK_FAKE_ADMIN = '1';
  check({}, 1);
});

test('internal-sftp appends the Windows service directory and requires CLI restore', async t => {
  const web = await startSandboxWeb('');
  t.after(() => web.cleanup());
  const env = { ...web.env, SSH_EASY_LINK_LOCAL_SANDBOX: web.box.root, SSH_EASY_LINK_FAKE_ADMIN: '1' };
  const file = path.join(web.box.root, 'sftp.json');
  const fixture = {
    Directory: 'C:\\Windows\\System32\\OpenSSH',
    Effective: 'forcecommand none\nsubsystem sftp internal-sftp -R',
    Path: { Exists: true, Kind: 'REG_SZ', Raw: 'C:\\tools' },
  };
  fs.writeFileSync(file, JSON.stringify(fixture));
  const applied = run(['accept', 'repair-sftp', '--apply', '--json'], { env });
  assert.equal(applied.code, 0);
  const after = JSON.parse(fs.readFileSync(file)).Path;
  assert.deepEqual(after, { ...fixture.Path, Raw: fixture.Path.Raw + ';' + fixture.Directory });
  const manifest = path.join(applied.json.Backup, 'manifest.json');
  const refused = run(['connect', 'restore', '--manifest', manifest, '--json'], { env });
  assert.equal(refused.code, 1);
  assert.match(refused.stdout, /accept restore/);
  const id = path.basename(applied.json.Backup);
  for (const apply of [false, true]) {
    const { json } = await web.request('/api/backups/' + encodeURIComponent(id) + '/restore', { body: { apply } });
    assert.equal(json.Success, false);
    assert.equal(json.Executed, false);
    assert.deepEqual(json.Rows.map(row => row.State), ['FAIL']);
    assert.match(json.Rows[0].Detail, /accept restore --manifest/);
  }
  assert.deepEqual(JSON.parse(fs.readFileSync(file)).Path, after);
});
