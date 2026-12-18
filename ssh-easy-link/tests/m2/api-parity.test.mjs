import { afterEach, expect, test } from '../m1/harness.mjs';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { localHostKey, makeKey, managedBlock, run, runAsync, sandbox } from '../m1/helpers.mjs';
import { ensureBuiltExe, startSandboxWeb, waitFor } from './helpers.mjs';

let webCtx;
let cliBox;

afterEach(async () => {
  await webCtx?.cleanup();
  webCtx = null;
  cliBox?.cleanup();
  cliBox = null;
});

function normalizeReport(report) {
  expect(typeof report.Time).toBe('string');
  expect(report.Time).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
  const copy = { ...report, Time: '<ISO>' };
  if ('Backup' in copy && copy.Backup) {
    copy.Backup = '<BACKUP>';
  }
  return copy;
}

function seedConfig(box, { port = 1 } = {}) {
  const key = makeKey(box.ssh, 'fixture');
  const text = managedBlock('office', {
    ip: '127.0.0.1',
    port,
    user: 'golden-nobody',
    key: key.key,
  }) + '\nHost hand\n    HostName 127.0.0.1\n    Port 1\n    User golden-nobody\n';
  fs.writeFileSync(box.config, text, 'utf8');
  const hostId = port === 22 ? '127.0.0.1' : `[127.0.0.1]:${port}`;
  const keyParts = key.line.trim().split(/\s+/);
  fs.writeFileSync(box.knownHosts, `${hostId} ${keyParts[0]} ${keyParts[1]}\n`, 'utf8');
  return key;
}

async function setupPair({ port = 1 } = {}) {
  const exe = ensureBuiltExe();
  webCtx = await startSandboxWeb('');
  cliBox = sandbox('');
  const webKey = seedConfig(webCtx.box, { port });
  fs.writeFileSync(cliBox.config, fs.readFileSync(webCtx.box.config, 'utf8').replaceAll(
    webKey.key.replace(/\\/g, '/'),
    path.join(cliBox.ssh, 'fixture').replace(/\\/g, '/'),
  ), 'utf8');
  fs.copyFileSync(webKey.key, path.join(cliBox.ssh, 'fixture'));
  fs.copyFileSync(webKey.pub, path.join(cliBox.ssh, 'fixture.pub'));
  fs.copyFileSync(webCtx.box.knownHosts, cliBox.knownHosts);
  return {
    exe,
    runCli: args => run(args, { exe, env: cliBox.env }),
  };
}

function normalizeRows(report, sshDir) {
  const norm = normalizeReport(report);
  const slashDir = sshDir.replace(/\\/g, '/');
  const backDir = sshDir;
  norm.Rows = norm.Rows.map(r => ({
    ...r,
    Detail: r.Detail.replaceAll(slashDir, '<SSH>').replaceAll(backDir, '<SSH>'),
  }));
  return norm;
}

test('网页各计划接口返回与 CLI --json 逐字段一致的 SchemaVersion=2 Report，且不改磁盘', async () => {
  const { runCli } = await setupPair();
  const before = fs.readFileSync(webCtx.box.config, 'utf8');
  const cases = [
    ['office', 'rename', { newAlias: '新名字', apply: false }, ['--new-alias', '新名字']],
    ['office', 'edit', { user: 'other', apply: false }, ['--user', 'other']],
    ['office', 'retrust', { fingerprint: 'SHA256:' + 'A'.repeat(43), apply: false }, ['--fingerprint', 'SHA256:' + 'A'.repeat(43)]],
    ['office', 'repair', { apply: false }, []],
    ['office', 'remove', { revokeRemote: false, apply: false }, []],
    ['office', 'remove', { revokeRemote: true, apply: false }, ['--revoke-remote']],
    ['hand', 'adopt', { apply: false }, []],
  ];

  for (const [alias, action, body, flags] of cases) {
    const httpRes = await webCtx.request(`/api/hosts/${encodeURIComponent(alias)}/${action}`, { body });
    const cliRes = runCli(['connect', action, '--alias', alias, ...flags, '--json']);
    expect(httpRes.status).toBe(200);
    expect(cliRes.code).toBe(2);
    expect(httpRes.json.Executed).toBe(false);
    expect(httpRes.json.Rows.every(r => r.State === 'PLAN')).toBe(true);
    expect(normalizeRows(httpRes.json, webCtx.box.ssh)).toEqual(normalizeRows(cliRes.json, cliBox.ssh));
    expect(fs.readFileSync(webCtx.box.config, 'utf8')).toBe(before);
  }
});

test('rename、edit、adopt、remove 确认执行后与 CLI --apply --json 一致并生成 v2 备份', async () => {
  const { runCli } = await setupPair();
  const steps = [
    ['office', 'rename', { newAlias: '测试电脑' }, ['--new-alias', '测试电脑']],
    ['测试电脑', 'edit', { user: 'other' }, ['--user', 'other']],
    ['hand', 'adopt', {}, []],
    ['测试电脑', 'remove', { revokeRemote: false }, []],
  ];

  for (const [alias, action, body, flags] of steps) {
    const endpoint = `/api/hosts/${encodeURIComponent(alias)}/${action}`;
    const before = fs.readFileSync(webCtx.box.config, 'utf8');
    const plan = await webCtx.request(endpoint, { body: { ...body, apply: false } });
    expect(plan.status).toBe(200);
    expect(fs.readFileSync(webCtx.box.config, 'utf8')).toBe(before);

    const httpApplied = await webCtx.request(endpoint, { body: { ...body, apply: true } });
    const cliApplied = runCli(['connect', action, '--alias', alias, ...flags, '--apply', '--json']);
    expect(httpApplied.status).toBe(200);
    expect(cliApplied.code).toBe(0);
    expect(httpApplied.json.Executed).toBe(true);
    expect(httpApplied.json.Success).toBe(true);
    expect(fs.existsSync(path.join(httpApplied.json.Backup, 'manifest.json'))).toBe(true);
    expect(normalizeRows(httpApplied.json, webCtx.box.ssh)).toEqual(normalizeRows(cliApplied.json, cliBox.ssh));
  }

  const httpList = await webCtx.request('/api/hosts');
  const cliList = runCli(['connect', 'list', '--json']);
  expect(httpList.status).toBe(200);
  expect(httpList.json).toEqual(cliList.json);
  expect(httpList.json.hosts.map(h => [h.alias, h.managed])).toEqual([['hand', true]]);
});

test('字段错误、不存在别名与手写未接管条目分别映射为 400 / 404 / 409', async () => {
  await setupPair();
  const before = fs.readFileSync(webCtx.box.config, 'utf8');

  const duplicate = await webCtx.request('/api/hosts/office/rename', {
    body: { newAlias: 'hand', apply: false },
  });
  expect(duplicate.status).toBe(400);
  expect(duplicate.json.error.code).toBe('INVALID_FIELD');
  expect(typeof duplicate.json.error.fields.newAlias).toBe('string');

  const missing = await webCtx.request('/api/hosts/missing/test', { body: {} });
  expect(missing.status).toBe(404);
  expect(missing.json.error.code).toBe('NO_SUCH_HOST');

  const notManaged = await webCtx.request('/api/hosts/hand/rename', {
    body: { newAlias: 'taken-over', apply: false },
  });
  expect(notManaged.status).toBe(409);
  expect(notManaged.json.error.code).toBe('NOT_MANAGED');

  expect(fs.readFileSync(webCtx.box.config, 'utf8')).toBe(before);
});

test('quick-check 与完整测试接口返回与 CLI 相同的检查结果', async () => {
  const { runCli } = await setupPair();

  const httpQuick = await webCtx.request('/api/hosts/quick-check', { body: {} });
  const cliQuick = runCli(['connect', 'list', '--check', '--json']);
  expect(httpQuick.status).toBe(200);
  expect(httpQuick.json).toEqual({ results: cliQuick.json.results });
  expect(httpQuick.json.results.map(r => r.state)).toEqual(['unreachable', 'unreachable']);

  const httpTest = await webCtx.request('/api/hosts/office/test', { body: {} });
  const cliTest = runCli(['connect', 'test', '--alias', 'office', '--json']);
  expect(httpTest.status).toBe(200);
  expect(httpTest.json.Success).toBe(false);
  expect(normalizeRows(httpTest.json, webCtx.box.ssh)).toEqual(normalizeRows(cliTest.json, cliBox.ssh));
});

test('同实例合并慢快检与完整测试，CLI 每次实时探测', async () => {
  let connections = 0;
  const sockets = new Set();
  let signal;
  const server = net.createServer(socket => {
    connections++;
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    socket.once('data', () => signal?.(socket));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    webCtx = await startSandboxWeb('');
    const port = server.address().port;
    const config = managedBlock('demo', {
      ip: '127.0.0.1', port, user: 'sel_nonexistent_probe_user',
      key: path.join(webCtx.box.ssh, 'fixture'),
    });
    fs.writeFileSync(webCtx.box.config, config);
    const read = async () => (await webCtx.request('/api/hosts?status=1')).json.hosts[0];
    const post = endpoint => webCtx.request(endpoint, { body: {} });
    const quick = '/api/hosts/quick-check';
    expect((await read()).refreshing).toBe(false);
    expect(connections).toBe(0);
    const banner = () => waitFor(new Promise(resolve => { signal = resolve; }), 5000, '未收到握手');
    const started = performance.now();
    const hello = banner();
    const first = post(quick);
    await hello;
    expect((await read()).refreshing).toBe(true);
    const second = post(quick);
    const results = await Promise.all([first, second]);
    expect(performance.now() - started).toBeLessThan(6000);
    expect(results[0].json.results[0].state).toBe('unreachable');
    expect(results[1].json).toEqual(results[0].json);
    expect(connections).toBe(2);
    expect(Boolean((await read()).checkedAt)).toBe(true);
    expect((await webCtx.request(quick, { body: { missingOnly: true } })).json.results).toEqual([]);
    const fullHello = banner();
    const tests = [post('/api/hosts/demo/test'), post('/api/hosts/demo/test')];
    const socket = await fullHello;
    expect((await read()).testing).toBe(true);
    socket.destroy();
    const reports = await Promise.all(tests);
    expect(reports[0].status).toBe(200);
    expect(reports[0].json.Time === reports[1].json.Time).toBe(true);
    expect(connections).toBe(4);
    expect((await read()).report.Success).toBe(false);
    fs.writeFileSync(webCtx.box.config, `Host demo\n HostName 127.0.0.1\n Port ${port}\n`);
    expect((await read()).result).toBe(undefined);
    for (let i = 0; i < 2; i++) {
      const cli = await runAsync(['connect', 'list', '--check', '--json'], { env: webCtx.env });
      expect(cli.json.results[0].state).toBe('port_open');
    }
    expect(connections).toBe(6);
  } finally {
    for (const socket of sockets) socket.destroy();
    server.close();
  }
});

test('指纹对比与 retrust 确认执行与 CLI Report 完全一致，且仅写沙箱 known_hosts', async () => {
  const { runCli } = await setupPair({ port: 22 });
  const fingerprint = localHostKey().fingerprint;
  const before = fs.readFileSync(webCtx.box.knownHosts, 'utf8');

  const comparison = await webCtx.request('/api/hosts/office/fingerprint');
  expect(comparison.status).toBe(200);
  expect(comparison.json.new).toBe(fingerprint);
  expect(comparison.json.old).not.toBe(fingerprint);

  const httpPlan = await webCtx.request('/api/hosts/office/retrust', {
    body: { fingerprint, apply: false },
  });
  const cliPlan = runCli(['connect', 'retrust', '--alias', 'office', '--fingerprint', fingerprint, '--json']);
  expect(httpPlan.status).toBe(200);
  expect(normalizeRows(httpPlan.json, webCtx.box.ssh)).toEqual(normalizeRows(cliPlan.json, cliBox.ssh));
  expect(fs.readFileSync(webCtx.box.knownHosts, 'utf8')).toBe(before);

  const httpApply = await webCtx.request('/api/hosts/office/retrust', {
    body: { fingerprint, apply: true },
  });
  const cliApply = runCli(['connect', 'retrust', '--alias', 'office', '--fingerprint', fingerprint, '--apply', '--json']);
  expect(httpApply.status).toBe(200);
  expect(httpApply.json.Success).toBe(true);
  expect(normalizeRows(httpApply.json, webCtx.box.ssh)).toEqual(normalizeRows(cliApply.json, cliBox.ssh));
  expect(fs.readFileSync(webCtx.box.knownHosts, 'utf8')).not.toBe(before);
  expect(fs.existsSync(path.join(httpApply.json.Backup, 'manifest.json'))).toBe(true);
});
