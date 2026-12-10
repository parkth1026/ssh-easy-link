import { createHmac } from 'node:crypto';
import { findTool } from './network.mjs';
import { requireSuccess } from './runner.mjs';
import { noLinks, readTextOr, isFile } from './fsutil.mjs';
import { PublicKey } from './publickey.mjs';

/** One known_hosts line for a host id and a public key line (comment dropped). */
export function hostLine(hostId, keyLine) {
  const pub = PublicKey.parse(keyLine);
  return `${hostId} ${pub.type} ${pub.blob}`;
}

/** Does one known_hosts host field (comma list, plain or |1|salt|hash) name this host id? */
function fieldMatches(field, hostId) {
  return field.split(',').some(entry => {
    if (entry.startsWith('|1|')) {
      const [, , salt, hash] = entry.split('|');
      try { return createHmac('sha1', Buffer.from(salt, 'base64')).update(hostId).digest('base64') === hash; } catch { return false; }
    }
    return entry.toLowerCase() === hostId.toLowerCase();
  });
}

/** Lines of known_hosts that name the host, as { index, marker, type, blob }. */
export function entriesFor(text, hostId) {
  const found = [];
  text.split('\n').forEach((raw, index) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const cols = line.split(/\s+/);
    const marker = cols[0].startsWith('@') ? cols.shift() : null;
    if (cols.length >= 1 && fieldMatches(cols[0], hostId)) found.push({ index, marker, type: cols[1], blob: cols[2] });
  });
  return found;
}

/**
 * C# Engine.KnownHostsWith: known_hosts text with the confirmed keys appended. Any existing entry for the host that is
 * not one of `allowedKeys` stops the operation — we never silently replace a host identity.
 */
export async function knownHostsWith(runner, knownHostsPath, hostId, allowedKeys, keys) {
  noLinks(knownHostsPath);
  const old = readTextOr(knownHostsPath);
  if (isFile(knownHostsPath)) {
    const found = await runner.run(findTool('ssh-keygen'), ['-F', hostId, '-f', knownHostsPath]);
    if (found.exitCode !== 0 && found.exitCode !== 1) requireSuccess(found, '查询 known_hosts');
    for (const line of found.stdout.split('\n').filter(l => l.trim() && !l.startsWith('#'))) {
      const cols = line.trim().split(/\s+/);
      if (cols[0].startsWith('@')) throw new Error('该主机已有 CA/撤销策略，需人工核实。');
      if (cols.length < 3 || !allowedKeys.some(k => { const p = PublicKey.parse(k.Line); return p.type === cols[1] && p.blob === cols[2]; }))
        throw new Error('已有主机指纹冲突；不自动删除或覆盖，请在目标本机确认是否重装/换机/IP复用。');
    }
  }
  let text = old;
  for (const k of keys) {
    const line = hostLine(hostId, k.Line);
    if (!text.split('\n').some(l => l.replace(/\r$/, '') === line)) text = text.replace(/[\r\n]+$/, '') + (text.length === 0 ? '' : '\r\n') + line + '\r\n';
  }
  return text;
}

/** known_hosts text without any line for the host. Refuses CA / revoked markers (those are policy, not ours to drop). */
export function withoutHost(text, hostId) {
  const entries = entriesFor(text, hostId);
  if (entries.some(e => e.marker)) throw new Error('该主机已有 CA/撤销策略，需人工核实。');
  const drop = new Set(entries.map(e => e.index));
  return text.split('\n').filter((_, i) => !drop.has(i)).join('\n');
}

/** Trusted keys for a host as target HostKeys entries ({ Line, Fingerprint }). */
export function trustedKeys(text, hostId) {
  return entriesFor(text, hostId).filter(e => !e.marker && e.type && e.blob).flatMap(e => {
    try { const p = PublicKey.parse(`${e.type} ${e.blob}`); return [{ Line: p.line, Fingerprint: p.fingerprint }]; } catch { return []; }
  });
}
