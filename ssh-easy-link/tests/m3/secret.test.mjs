import { afterEach, expect, test } from '../m1/harness.mjs';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { startSandboxWeb } from '../m2/helpers.mjs';

let ctx;
afterEach(async () => {
  await ctx?.cleanup();
  ctx = null;
});

function getUnusedLocalPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function countMarkerInDir(dirPath, marker) {
  if (!fs.existsSync(dirPath)) return 0;
  let total = 0;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      total += countMarkerInDir(full, marker);
    } else if (entry.isFile()) {
      const text = fs.readFileSync(full, 'utf8');
      if (text.includes(marker)) total += 1;
    }
  }
  return total;
}

test('AC-003 端口不通时立即中止且从不调用 askpass；连本机 sshd 不存在用户时走内存 askpass 返回 retry:password 且全程零密码落盘', async () => {
  const markerPassword = 'SelSecretMarker_AC003_8vK4pQ9w_NeverOnDisk';
  const nonexistentUser = '__sel_no_such_user_ac003__';

  const tempWork = fs.mkdtempSync(path.join(process.env.TEMP || process.env.TMP || '.', 'sel-ac003-tmp-'));
  const auditFile = path.join(tempWork, 'askpass-audit.jsonl');

  try {
    ctx = await startSandboxWeb('', {
      SSH_EASY_LINK_TEST_DIAL_HOST: '127.0.0.1',
      SSH_EASY_LINK_ASKPASS_AUDIT: auditFile,
      TEMP: tempWork,
      TMP: tempWork,
    });

    const closedPort = await getUnusedLocalPort();
    const closedRes = await ctx.request('/api/pair/link', {
      body: {
        ip: '192.0.2.20',
        port: closedPort,
        user: nonexistentUser,
        alias: 'win-closed-port',
        os: 'windows',
        password: markerPassword,
      },
    });
    expect(closedRes.status).toBe(200);
    expect(closedRes.json.SchemaVersion).toBe(2);
    expect(closedRes.json.Success).toBe(false);
    expect(closedRes.json.Meta?.retry).toBe('bootstrap');
    expect(closedRes.text.includes(markerPassword)).toBe(false);
    expect(fs.existsSync(auditFile)).toBe(false);

    const authRes = await ctx.request('/api/pair/link', {
      body: {
        ip: '192.0.2.20',
        port: 22,
        user: nonexistentUser,
        alias: 'win-nonexistent-user',
        os: 'windows',
        password: markerPassword,
      },
    });
    expect(authRes.status).toBe(200);
    expect(authRes.json.SchemaVersion).toBe(2);
    expect(authRes.json.Success).toBe(false);
    expect(authRes.json.Meta?.retry).toBe('password');
    expect(authRes.text.includes(markerPassword)).toBe(false);

    expect(fs.existsSync(auditFile)).toBe(true);
    const auditLines = fs.readFileSync(auditFile, 'utf8').trim().split(/\r?\n/).filter(Boolean);
    expect(auditLines.length).toBe(1);
    const boxRoot = ctx.box.root;
    await ctx.proc.stop();
    const exited = await ctx.proc.exit;
    expect(String(exited.stdout ?? '').includes(markerPassword)).toBe(false);
    expect(String(exited.stderr ?? '').includes(markerPassword)).toBe(false);

    const sandboxRootHits = countMarkerInDir(boxRoot, markerPassword);
    const tempDirHits = countMarkerInDir(tempWork, markerPassword);
    expect(sandboxRootHits).toBe(0);
    expect(tempDirHits).toBe(0);
  } finally {
    await ctx?.cleanup();
    ctx = null;
    fs.rmSync(tempWork, { recursive: true, force: true });
  }
});
