import { afterEach, expect, test } from '../m1/harness.mjs';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { startSandboxWeb } from '../m2/helpers.mjs';

let ctx;
const servers = [];

async function closeServers() {
  while (servers.length > 0) {
    const { srv, sockets } = servers.pop();
    for (const sock of sockets) {
      sock.destroy();
    }
    await new Promise(resolve => srv.close(() => resolve()));
  }
}

afterEach(async () => {
  await closeServers();
  await ctx?.cleanup();
  ctx = null;
});

function listenTcp(onSocket) {
  return new Promise((resolve, reject) => {
    const sockets = new Set();
    const srv = net.createServer(socket => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
      socket.on('error', () => {});
      onSocket(socket);
    });
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      servers.push({ srv, sockets });
      resolve(srv.address().port);
    });
  });
}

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

function firstExternalIPv4() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const item of list ?? []) {
      if (item.family === 'IPv4' && !item.internal && !item.address.startsWith('169.254.')) {
        return item.address;
      }
    }
  }
  return '127.0.0.1';
}

test('AC-002 /api/pair/ready 拒绝本机地址、非法地址与非法端口（400 INVALID_FIELD）', async () => {
  ctx = await startSandboxWeb('');

  const loopbackRes = await ctx.request('/api/pair/ready?ip=127.0.0.1&port=22');
  expect(loopbackRes.status).toBe(400);
  expect(loopbackRes.json.error.code).toBe('INVALID_FIELD');
  expect(typeof loopbackRes.json.error.fields?.ip).toBe('string');

  const lanIp = firstExternalIPv4();
  const lanRes = await ctx.request(`/api/pair/ready?ip=${encodeURIComponent(lanIp)}&port=22`);
  expect(lanRes.status).toBe(400);
  expect(lanRes.json.error.code).toBe('INVALID_FIELD');

  const badIpRes = await ctx.request('/api/pair/ready?ip=999.999.999.999&port=22');
  expect(badIpRes.status).toBe(400);
  expect(badIpRes.json.error.code).toBe('INVALID_FIELD');

  const badPortRes = await ctx.request('/api/pair/ready?ip=192.0.2.20&port=70000');
  expect(badPortRes.status).toBe(400);
  expect(badPortRes.json.error.code).toBe('INVALID_FIELD');
});

test('AC-002 /api/pair/ready 精确区分 PORT_CLOSED、NOT_SSH、PASSWORD_DISABLED 与本机 sshd 就绪指纹', async () => {
  ctx = await startSandboxWeb('', {
    SSH_EASY_LINK_TEST_DIAL_HOST: '127.0.0.1',
  });

  const closedPort = await getUnusedLocalPort();
  const closedRes = await ctx.request(`/api/pair/ready?ip=192.0.2.20&port=${closedPort}`);
  expect(closedRes.status).toBe(200);
  expect(closedRes.json).toEqual({ ready: false, reason: 'PORT_CLOSED' });

  const httpPort = await listenTcp(socket => {
    socket.write('HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n');
    socket.end();
  });
  const notSshRes = await ctx.request(`/api/pair/ready?ip=192.0.2.20&port=${httpPort}`);
  expect(notSshRes.status).toBe(200);
  expect(notSshRes.json).toEqual({ ready: false, reason: 'NOT_SSH' });

  const liveRes = await ctx.request('/api/pair/ready?ip=192.0.2.20&port=22');
  expect(liveRes.status).toBe(200);
  expect(liveRes.json.ready).toBe(true);
  expect(liveRes.json.detectedOs).toBe('windows');
  expect(liveRes.json.hostKey?.fingerprint?.startsWith('SHA256:')).toBe(true);

  await ctx.cleanup();
  ctx = null;

  const fakeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sel-m3-probe-fake-'));
  try {
    const fakeSsh = path.join(fakeDir, 'fake-ssh.cmd');
    fs.writeFileSync(
      fakeSsh,
      '@echo off\r\necho debug1: Authentications that can continue: publickey 1>&2\r\nexit /b 255\r\n',
      'utf8',
    );
    const bannerPort = await listenTcp(socket => {
      socket.write('SSH-2.0-OpenSSH_9.6p1 Ubuntu-3ubuntu13\r\n');
      socket.on('data', () => socket.end());
    });
    const fakeKeyscan = path.join(fakeDir, 'fake-keyscan.cmd');
    fs.writeFileSync(
      fakeKeyscan,
      '@echo off\r\necho 192.0.2.20 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAILM+rvN+ot98qgEN796jTiQfZfG1KaT0PtFDJ/XFSqti\r\nexit /b 0\r\n',
      'utf8',
    );

    ctx = await startSandboxWeb('', {
      SSH_EASY_LINK_TEST_DIAL_HOST: '127.0.0.1',
      SSH_EASY_LINK_SSH: fakeSsh,
      SSH_EASY_LINK_SSH_KEYSCAN: fakeKeyscan,
    });

    const pwDisabledRes = await ctx.request(`/api/pair/ready?ip=192.0.2.20&port=${bannerPort}`);
    expect(pwDisabledRes.status).toBe(200);
    expect(pwDisabledRes.json).toEqual({ ready: false, reason: 'PASSWORD_DISABLED' });
  } finally {
    await ctx?.cleanup();
    ctx = null;
    fs.rmSync(fakeDir, { recursive: true, force: true });
  }
});
