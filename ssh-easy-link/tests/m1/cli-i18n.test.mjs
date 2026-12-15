import { afterEach, expect, test } from './harness.mjs';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { run, sandbox } from './helpers.mjs';

const HAN_RE = /\p{Script=Han}/u;

let box;

afterEach(() => {
  box?.cleanup();
  box = null;
});

function cleanEnv(baseEnv, overrides = {}) {
  return {
    ...baseEnv,
    COMPUTERNAME: 'TEST-BOX',
    USERDOMAIN: '',
    USERNAME: 'dev',
    USER: 'dev',
    SSH_EASY_LINK_LANG: '',
    ...overrides,
  };
}

function managedEntry(alias, ip, port = 22, user = 'dev') {
  const tag = alias.toLowerCase();
  return [
    `# BEGIN WINDOWS-SSH-LINK ${tag}`,
    '# os: windows',
    `Host ${alias}`,
    `    HostName ${ip}`,
    `    User ${user}`,
    `    Port ${port}`,
    '    IdentityFile "~/.ssh/id_ed25519_ssh_link"',
    '    IdentitiesOnly yes',
    '    ServerAliveInterval 30',
    '    ServerAliveCountMax 3',
    'Host *',
    `# END WINDOWS-SSH-LINK ${tag}`,
    '',
  ].join('\n');
}

async function allocateClosedPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(err => (err ? reject(err) : resolve(port)));
    });
  });
}

test('--help supports --lang en, SSH_EASY_LINK_LANG=en, and default Chinese fallback', () => {
  box = sandbox('');
  const env = cleanEnv(box.env);

  const helpAfter = run(['--help', '--lang', 'en'], { env });
  expect(helpAfter.code).toBe(0);
  expect(HAN_RE.test(helpAfter.stdout)).toBe(false);
  expect(helpAfter.stdout).toContain('--lang zh|en');
  expect(helpAfter.stdout).toContain('connect list');
  expect(helpAfter.stdout).toContain('accept status');
  expect(helpAfter.stdout).toContain('backups');

  const helpBefore = run(['--lang', 'en', '--help'], { env });
  expect(helpBefore.code).toBe(0);
  expect(helpBefore.stdout).toBe(helpAfter.stdout);

  const helpEnv = run(['--help'], { env: cleanEnv(box.env, { SSH_EASY_LINK_LANG: 'en' }) });
  expect(helpEnv.code).toBe(0);
  expect(helpEnv.stdout).toBe(helpAfter.stdout);

  const helpOverride = run(['--help', '--lang', 'zh'], { env: cleanEnv(box.env, { SSH_EASY_LINK_LANG: 'en' }) });
  expect(helpOverride.code).toBe(0);
  expect(HAN_RE.test(helpOverride.stdout)).toBe(true);
  expect(helpOverride.stdout).toContain('--lang zh|en');

  const helpDefault = run(['--help'], { env: cleanEnv(box.env, { LANG: 'en_US.UTF-8', LC_ALL: 'C.UTF-8' }) });
  expect(helpDefault.code).toBe(0);
  expect(HAN_RE.test(helpDefault.stdout)).toBe(true);
});

test('connect list --check --lang en localizes human output and JSON Why without mutating state', async () => {
  const closedPort = await allocateClosedPort();
  const cfg = managedEntry('office', '192.0.2.10', closedPort, 'dev') + `Host manual-box\n    HostName 192.0.2.20\n    Port ${closedPort}\n`;
  box = sandbox(cfg);
  const env = cleanEnv(box.env, { SSH_EASY_LINK_TEST_DIAL_HOST: '127.0.0.1' });

  const textEn = run(['connect', 'list', '--check', '--lang', 'en'], { env });
  expect(textEn.code).toBe(0);
  expect(HAN_RE.test(textEn.stdout)).toBe(false);
  expect(textEn.stdout).toContain('[managed]');
  expect(textEn.stdout).toContain('[manual]');
  expect(textEn.stdout).toContain('Check:');

  const jsonEn = run(['connect', 'list', '--check', '--json', '--lang', 'en'], { env });
  expect(jsonEn.code).toBe(0);
  expect(jsonEn.json.results.length).toBe(2);
  expect(jsonEn.json.results[0].state).toBe('unreachable');
  expect(HAN_RE.test(jsonEn.json.results[0].why)).toBe(false);

  const jsonZh = run(['connect', 'list', '--check', '--json'], { env });
  expect(jsonZh.code).toBe(0);
  expect(HAN_RE.test(jsonZh.json.results[0].why)).toBe(true);
});

test('connect rename plan, error, apply, and backups keep Stage and manifest.json invariant under --lang en', () => {
  box = sandbox(managedEntry('office', '192.0.2.10', 22, 'dev'));
  const env = cleanEnv(box.env);

  const planJson = run(['connect', 'rename', '--alias', 'office', '--new-alias', 'studio', '--json', '--lang', 'en'], { env });
  expect(planJson.code).toBe(2);
  expect(planJson.json.SchemaVersion).toBe(2);
  expect(planJson.json.Rows.every(r => r.Stage === '变更计划' && r.State === 'PLAN')).toBe(true);
  expect(planJson.json.Rows.every(r => !HAN_RE.test(r.Detail))).toBe(true);

  const planText = run(['connect', 'rename', '--alias', 'office', '--new-alias', 'studio', '--lang', 'en'], { env });
  expect(planText.code).toBe(2);
  expect(HAN_RE.test(planText.stdout)).toBe(false);

  const missingJson = run(['connect', 'rename', '--alias', 'no-such-box', '--new-alias', 'studio', '--json', '--lang', 'en'], { env });
  expect(missingJson.code).toBe(1);
  expect(missingJson.json.SchemaVersion).toBe(2);
  expect(missingJson.json.Meta.code).toBe('NO_SUCH_HOST');
  expect(missingJson.json.Meta.field).toBe('alias');
  expect(missingJson.json.Rows[0].Stage).toBe('操作错误');
  expect(missingJson.json.Rows[0].State).toBe('FAIL');
  expect(HAN_RE.test(missingJson.json.Rows[0].Detail)).toBe(false);
  expect(HAN_RE.test(missingJson.json.Rows[0].Remedy)).toBe(false);

  const applyText = run(['connect', 'rename', '--alias', 'office', '--new-alias', 'studio', '--apply', '--lang', 'en'], { env });
  expect(applyText.code).toBe(0);
  expect(HAN_RE.test(applyText.stdout)).toBe(false);

  const backupsEn = run(['backups', '--json', '--lang', 'en'], { env });
  expect(backupsEn.code).toBe(0);
  expect(backupsEn.json.backups.length).toBe(1);
  expect(HAN_RE.test(backupsEn.json.backups[0].what)).toBe(false);

  const backupsTextEn = run(['backups', '--lang', 'en'], { env });
  expect(backupsTextEn.code).toBe(0);
  expect(HAN_RE.test(backupsTextEn.stdout)).toBe(false);

  const manifestRaw = JSON.parse(fs.readFileSync(backupsEn.json.backups[0].manifest, 'utf8'));
  expect(HAN_RE.test(manifestRaw.What)).toBe(true);
});

test('accept status --lang en localizes human output and JSON IP labels', () => {
  box = sandbox('');
  const localDir = path.join(box.root, 'local-sandbox');
  fs.mkdirSync(localDir, { recursive: true });
  const env = cleanEnv(box.env, { SSH_EASY_LINK_LOCAL_SANDBOX: localDir });

  const statusText = run(['accept', 'status', '--lang', 'en'], { env });
  expect(statusText.code).toBe(0);
  expect(HAN_RE.test(statusText.stdout)).toBe(false);
  expect(statusText.stdout).toContain('Platform:');
  expect(statusText.stdout).toContain('Service:');

  const statusJson = run(['accept', 'status', '--json', '--lang', 'en'], { env });
  expect(statusJson.code).toBe(0);
  for (const ip of statusJson.json.ips) {
    expect(HAN_RE.test(ip.label)).toBe(false);
  }
});

test('invalid --lang returns exit 1 with English Detail and canonical Stage', () => {
  box = sandbox('');
  const env = cleanEnv(box.env);

  const badJson = run(['connect', 'list', '--json', '--lang', 'fr'], { env });
  expect(badJson.code).toBe(1);
  expect(badJson.json.SchemaVersion).toBe(2);
  expect(badJson.json.Rows[0].Stage).toBe('参数/环境错误');
  expect(badJson.json.Rows[0].State).toBe('FAIL');
  expect(HAN_RE.test(badJson.json.Rows[0].Detail)).toBe(false);

  const badText = run(['connect', 'list', '--lang', 'fr'], { env });
  expect(badText.code).toBe(1);
  expect(HAN_RE.test(badText.stdout)).toBe(false);
});

