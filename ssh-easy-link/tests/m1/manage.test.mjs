// AC-002: connect rename|edit|retrust|repair|remove|adopt plan first (no --apply → Executed=false, exit 2, one PLAN row
// per step, no file touched) and execute with --apply (backup first). Wrong requests fail directly without a plan.
// Network targets are only the local sshd on 127.0.0.1 (with the nonexistent account golden-nobody) and the closed
// port 127.0.0.1:1, so nothing ever asks for a password.
import { afterEach, beforeAll, describe, expect, test } from './harness.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { localHostKey, makeKey, managedBlock, run, sandbox } from './helpers.mjs';

let box, hostKey;
beforeAll(() => { hostKey = localHostKey(); });
afterEach(() => box?.cleanup());

const WRONG_KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const HAND = 'Host hand\n    HostName 192.0.2.30\n    User xiaoming\n\n';

/** Sandbox with: office → 127.0.0.1:22 (golden-nobody), gone → 127.0.0.1:1, hand → hand-written. */
function setup({ known = null } = {}) {
  box = sandbox();
  const { key } = makeKey(box.ssh, 'id_ed25519_ssh_link');
  fs.writeFileSync(box.config, managedBlock('office', { ip: '127.0.0.1', user: 'golden-nobody', key }) + '\n' +
    managedBlock('gone', { ip: '127.0.0.1', port: 1, user: 'golden-nobody', key }) + '\n' + HAND);
  if (known !== null) fs.writeFileSync(box.knownHosts, known);
  return box;
}
const snapshot = () => ({
  config: fs.readFileSync(box.config),
  known: fs.existsSync(box.knownHosts) ? fs.readFileSync(box.knownHosts) : null,
  backups: fs.existsSync(path.join(box.data, 'backups')) ? fs.readdirSync(path.join(box.data, 'backups')) : [],
});
const cli = args => run([...args, '--json'], { env: box.env });

function expectPlanOnly(args, minSteps) {
  const before = snapshot();
  const r = cli(args);
  expect(r.code).toBe(2);
  expect(r.json.Executed).toBe(false);
  expect(r.json.Success).toBe(true);
  expect(r.json.Rows.length).toBeGreaterThanOrEqual(minSteps);
  for (const row of r.json.Rows) { expect(row.State).toBe('PLAN'); expect(row.Stage).toBe('变更计划'); }
  expect(typeof r.json.Meta.needsAdmin).toBe('boolean');
  expect(snapshot()).toEqual(before);
  return r.json;
}
function expectBackup(report, ...files) {
  expect(report.Executed).toBe(true);
  expect(typeof report.Backup).toBe('string');
  const manifest = JSON.parse(fs.readFileSync(path.join(report.Backup, 'manifest.json'), 'utf8'));
  expect(manifest.Version).toBe(2);
  expect(typeof manifest.What).toBe('string');
  for (const file of files) expect(manifest.Files.some(f => f.Path.toLowerCase() === file.toLowerCase())).toBe(true);
  return manifest;
}

describe('rename', () => {
  test('计划两行、不改文件；执行后改名并备份', () => {
    setup();
    const plan = expectPlanOnly(['connect', 'rename', '--alias', 'office', '--new-alias', '办公室电脑'], 2);
    expect(plan.Rows.map(r => r.Detail)).toEqual(['~/.ssh/config：受管区块 office 改名为 办公室电脑', '改之前备份 ~/.ssh/config']);
    const r = cli(['connect', 'rename', '--alias', 'office', '--new-alias', '办公室电脑', '--apply']);
    expect(r.code).toBe(0);
    expectBackup(r.json, box.config);
    const text = fs.readFileSync(box.config, 'utf8');
    expect(text).toContain('# BEGIN WINDOWS-SSH-LINK 办公室电脑\nHost 办公室电脑\n');
    expect(text).not.toContain('office');
  });
  test('新名字已被占用：直接 FAIL，退出码 1，不出计划', () => {
    setup();
    for (const taken of ['gone', 'hand', 'HAND']) {
      const r = cli(['connect', 'rename', '--alias', 'office', '--new-alias', taken]);
      expect(r.code).toBe(1);
      expect(r.json.Rows.some(row => row.State === 'PLAN')).toBe(false);
      expect(r.json.Meta.code).toBe('INVALID_FIELD');
    }
  });
  test('新名字非法：直接 FAIL', () => {
    setup();
    const r = cli(['connect', 'rename', '--alias', 'office', '--new-alias', 'a b']);
    expect(r.code).toBe(1);
    expect(r.json.Meta.code).toBe('INVALID_FIELD');
  });
});

describe('edit', () => {
  test('只改账号：计划后执行，ssh -G 复核并备份', () => {
    setup();
    expectPlanOnly(['connect', 'edit', '--alias', 'office', '--user', 'xiaoming'], 3);
    const r = cli(['connect', 'edit', '--alias', 'office', '--user', 'xiaoming', '--apply']);
    expect(r.code).toBe(0);
    expectBackup(r.json, box.config);
    expect(fs.readFileSync(box.config, 'utf8')).toContain('Host office\n    HostName 127.0.0.1\n    User xiaoming\n    Port 22\n');
  });
  test('改端口：读取新指纹并按 --fingerprint 严格比对，写 known_hosts', () => {
    setup();
    expectPlanOnly(['connect', 'edit', '--alias', 'gone', '--port', '22', '--fingerprint', hostKey.fingerprint], 4);
    const r = cli(['connect', 'edit', '--alias', 'gone', '--port', '22', '--fingerprint', hostKey.fingerprint, '--apply']);
    expect(r.code).toBe(0);
    expectBackup(r.json, box.config, box.knownHosts);
    expect(r.json.Rows.find(row => row.Stage === '主机指纹').State).toBe('PASS');
    expect(fs.readFileSync(box.knownHosts, 'utf8')).toContain('127.0.0.1 ' + hostKey.line);
  });
  test('指纹不符：不改任何文件', () => {
    setup();
    const before = snapshot();
    const r = cli(['connect', 'edit', '--alias', 'gone', '--port', '22', '--fingerprint', 'SHA256:' + 'A'.repeat(43), '--apply']);
    expect(r.code).toBe(1);
    expect(fs.readFileSync(box.config)).toEqual(before.config);
    expect(fs.existsSync(box.knownHosts)).toBe(false);
  });
});

describe('retrust', () => {
  test('删掉旧指纹、写入核对过的新指纹并备份', () => {
    setup({ known: `127.0.0.1 ${WRONG_KEY}\n192.0.2.30 ${WRONG_KEY}\n` });
    expectPlanOnly(['connect', 'retrust', '--alias', 'office', '--fingerprint', hostKey.fingerprint], 3);
    const r = cli(['connect', 'retrust', '--alias', 'office', '--fingerprint', hostKey.fingerprint, '--apply']);
    expect(r.code).toBe(0);
    expectBackup(r.json, box.knownHosts);
    expect(fs.readFileSync(box.knownHosts, 'utf8')).toBe(`192.0.2.30 ${WRONG_KEY}\n127.0.0.1 ${hostKey.line}\n`);
  });
  test('对方现在的指纹与 --fingerprint 不同：FAIL，不改文件', () => {
    setup({ known: `127.0.0.1 ${WRONG_KEY}\n` });
    const r = cli(['connect', 'retrust', '--alias', 'office', '--fingerprint', 'SHA256:' + 'B'.repeat(43), '--apply']);
    expect(r.code).toBe(1);
    expect(fs.readFileSync(box.knownHosts, 'utf8')).toBe(`127.0.0.1 ${WRONG_KEY}\n`);
  });
});

describe('repair', () => {
  test('计划不改文件；执行时对方连不上就停在 TCP，不弹密码', () => {
    setup({ known: `[127.0.0.1]:1 ${hostKey.line}\n` });
    const plan = expectPlanOnly(['connect', 'repair', '--alias', 'gone'], 3);
    expect(plan.Rows.some(row => row.Detail.includes('密码'))).toBe(true);
    const before = snapshot();
    const r = cli(['connect', 'repair', '--alias', 'gone', '--apply']);
    expect(r.code).toBe(1);
    expect(r.json.Executed).toBe(true);
    expect(r.json.Rows.find(row => row.State === 'FAIL').Stage).toBe('TCP');
    expect(r.stderr).not.toMatch(/password/i);
    expect(snapshot().config).toEqual(before.config);
  });
  test('known_hosts 里没有对方指纹：直接 FAIL，提示先 retrust', () => {
    setup();
    const r = cli(['connect', 'repair', '--alias', 'office']);
    expect(r.code).toBe(1);
    expect(r.json.Rows[0].Remedy).toContain('retrust');
  });
});

describe('remove', () => {
  test('删除受管区块与不再使用的指纹，备份两份文件', () => {
    setup({ known: `127.0.0.1 ${hostKey.line}\n192.0.2.30 ${WRONG_KEY}\n` });
    expectPlanOnly(['connect', 'remove', '--alias', 'office'], 3);
    expectPlanOnly(['connect', 'remove', '--alias', 'gone'], 2);
    // gone (127.0.0.1:1) has its own host id [127.0.0.1]:1, so 127.0.0.1 stays for office.
    const r = cli(['connect', 'remove', '--alias', 'office', '--apply']);
    expect(r.code).toBe(0);
    expectBackup(r.json, box.config, box.knownHosts);
    const config = fs.readFileSync(box.config, 'utf8');
    expect(config).not.toContain('office');
    expect(config.startsWith('# BEGIN WINDOWS-SSH-LINK gone\n')).toBe(true);
    expect(config).toContain(HAND);
    expect(fs.readFileSync(box.knownHosts, 'utf8')).toBe(`192.0.2.30 ${WRONG_KEY}\n`);
  });
  test('--revoke-remote 收不回钥匙只给 WARN，本机照常删除', () => {
    setup({ known: `127.0.0.1 ${hostKey.line}\n` });
    const plan = expectPlanOnly(['connect', 'remove', '--alias', 'office', '--revoke-remote'], 4);
    expect(plan.Rows[0].Detail).toContain('收回');
    const r = cli(['connect', 'remove', '--alias', 'office', '--revoke-remote', '--apply']);
    expect(r.code).toBe(0);
    expect(r.json.Rows.find(row => row.Stage === '收回对方电脑上的钥匙').State).toBe('WARN');
    expect(fs.readFileSync(box.config, 'utf8')).not.toContain('Host office');
  });
});

describe('adopt', () => {
  test('手写条目加上受管标记，原内容不动', () => {
    setup();
    expectPlanOnly(['connect', 'adopt', '--alias', 'hand'], 2);
    const r = cli(['connect', 'adopt', '--alias', 'hand', '--apply']);
    expect(r.code).toBe(0);
    expectBackup(r.json, box.config);
    expect(fs.readFileSync(box.config, 'utf8')).toContain('# BEGIN WINDOWS-SSH-LINK hand\n' + HAND.trimEnd() + '\n# END WINDOWS-SSH-LINK hand\n\n');
    const list = cli(['connect', 'list']);
    expect(list.json.hosts.find(h => h.alias === 'hand').managed).toBe(true);
  });
  test('HostName 带大写也能接管（ssh -G 会把它转成小写）', () => {
    setup();
    fs.appendFileSync(box.config, 'Host upper\n    HostName MyBox.example\n    User xiaoming\n\n');
    const r = cli(['connect', 'adopt', '--alias', 'upper', '--apply']);
    expect(r.code).toBe(0);
    expect(fs.readFileSync(box.config, 'utf8')).toContain('# BEGIN WINDOWS-SSH-LINK upper\nHost upper\n    HostName MyBox.example\n');
  });
  test('已受管的条目不能再接管', () => {
    setup();
    const r = cli(['connect', 'adopt', '--alias', 'office']);
    expect(r.code).toBe(1);
  });
});

describe('直接失败，不出计划', () => {
  const cases = [
    ['rename', ['--new-alias', 'x']],
    ['edit', ['--user', 'x']],
    ['remove', []],
    ['repair', []],
  ];
  test.each(cases)('%s 手写条目 → NOT_MANAGED', (action, extra) => {
    setup();
    const before = snapshot();
    const r = cli(['connect', action, '--alias', 'hand', ...extra]);
    expect(r.code).toBe(1);
    expect(r.json.Meta.code).toBe('NOT_MANAGED');
    expect(r.json.Rows.some(row => row.State === 'PLAN')).toBe(false);
    expect(snapshot()).toEqual(before);
  });
  test.each([...cases, ['retrust', ['--fingerprint', 'SHA256:' + 'A'.repeat(43)]], ['adopt', []]])('%s 别名不存在 → NO_SUCH_HOST', (action, extra) => {
    setup();
    const r = cli(['connect', action, '--alias', 'no-such', ...extra]);
    expect(r.code).toBe(1);
    expect(r.json.Meta.code).toBe('NO_SUCH_HOST');
    expect(r.json.Rows.some(row => row.State === 'PLAN')).toBe(false);
  });
});

describe('非管理员执行被连接端改动', () => {
  const elevated = run(['accept', 'check', '--json']).json?.Rows?.find(r => r.Stage === '管理员权限')?.State === 'PASS';
  test.skipIf(elevated)('accept serve|setup --apply 返回 FAIL「需要管理员权限」，不弹提权框、不改任何东西', () => {
    setup();
    const { pub } = makeKey(box.root, 'controller');
    for (const args of [['accept', 'serve', '--apply'], ['accept', 'setup', '--peer-ip', '192.0.2.20', '--user', 'golden-nobody', '--public-key-file', pub, '--apply']]) {
      const before = snapshot();
      const r = cli(args);
      expect(r.code).toBe(1);
      expect(r.json.Meta.code).toBe('NEEDS_ADMIN');
      expect(r.json.Rows[0].Detail).toContain('需要管理员权限');
      expect(snapshot()).toEqual(before);
    }
  });
});
