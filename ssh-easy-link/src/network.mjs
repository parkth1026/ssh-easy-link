import net from 'node:net';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';

export function localIps() {
  const ips = [];
  for (const list of Object.values(os.networkInterfaces()))
    for (const a of list ?? [])
      if (a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.') && !ips.includes(a.address)) ips.push(a.address);
  return ips;
}

export const isV4 = ip => /^\d{1,3}(\.\d{1,3}){3}$/.test(ip) && ip.split('.').every(part => Number(part) <= 255);

const REASONS = { ECONNREFUSED: '连接被拒绝（端口没开）。', EHOSTUNREACH: '主机不可达。', ENETUNREACH: '网络不可达。', ECONNRESET: '连接被重置。' };

/** TCP reachability only; never evidence of SSH authentication. */
export function tcp(ip, port, timeoutMs = 4000) {
  return new Promise(resolve => {
    const socket = net.connect({ host: ip, port });
    const done = (ok, detail) => { socket.destroy(); clearTimeout(timer); resolve({ ok, detail }); };
    const timer = setTimeout(() => done(false, 'TCP 超时。'), timeoutMs);
    socket.once('connect', () => done(true, 'TCP 已连通；尚未证明 SSH 认证成功。'));
    socket.once('error', error => done(false, REASONS[error.code] ?? error.message));
  });
}

/** System OpenSSH first (System32\OpenSSH, Program Files\OpenSSH), then PATH — never Git's bundled ssh by accident. */
export function findTool(name, env = process.env) {
  const override = env[`SSH_EASY_LINK_${name.toUpperCase().replaceAll('-', '_')}`];
  if (override) return override;
  const windir = env.SystemRoot || env.windir || 'C:\\Windows';
  const dirs = [path.join(windir, 'System32', 'OpenSSH'), path.join(env.ProgramFiles || 'C:\\Program Files', 'OpenSSH'),
    ...(env.PATH || env.Path || '').split(path.delimiter)];
  for (const dir of dirs) {
    const candidate = path.join(dir.replace(/^"|"$/g, ''), name + '.exe');
    if (dir && fs.existsSync(candidate)) return candidate;
  }
  throw new Error(`找不到 ${name}.exe，请检查系统 OpenSSH 安装。`);
}
