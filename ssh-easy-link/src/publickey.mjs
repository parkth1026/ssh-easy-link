import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createNew, escapeRegex, hex32 } from './fsutil.mjs';
import { findTool } from './network.mjs';
import { requireSuccess } from './runner.mjs';

/** One single-line OpenSSH public key (C# PublicKey record). */
export class PublicKey {
  constructor(line, type, blob, fingerprint) { Object.assign(this, { line, type, blob, fingerprint }); }

  static parse(text) {
    const line = String(text).trim();
    if (line.includes('PRIVATE KEY') || /[\r\n]/.test(line)) throw new Error('只接受完整单行 .pub 公钥，不能是私钥或多行。');
    const m = /^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521))\s+([A-Za-z0-9+/]+={0,2})(?:\s+[^\r\n]*)?$/.exec(line);
    if (!m) throw new Error('不支持或无效的公钥格式。');
    const bytes = Buffer.from(m[2], 'base64');
    if (bytes.length < 8) throw new Error('公钥过短。');
    const size = bytes.readUInt32BE(0);
    if (size > 80 || size + 4 >= bytes.length || bytes.subarray(4, 4 + size).toString('ascii') !== m[1]) throw new Error('公钥类型与内容不一致。');
    const fingerprint = 'SHA256:' + createHash('sha256').update(bytes).digest('base64').replace(/=+$/, '');
    return new PublicKey(line, m[1], m[2], fingerprint);
  }

  /** Same type+blob already present (ignoring comments, keeping options such as from=)? */
  presentIn(existing) {
    const pattern = new RegExp(`(?:^|\\s)${escapeRegex(this.type)}\\s+${escapeRegex(this.blob)}(?:\\s|$)`);
    return existing.split('\n').some(l => !l.trimStart().startsWith('#') && pattern.test(l));
  }

  static merge(existing, key) {
    if (key.presentIn(existing)) return existing;
    return existing.replace(/[\r\n]+$/, '') + (existing.trim() === '' ? '' : '\r\n') + key.line + '\r\n';
  }

  /** Cross-checks parsing and fingerprint with the real ssh-keygen. */
  async validate(runner) {
    const temp = path.join(os.tmpdir(), 'ssh-link-key-' + hex32());
    try {
      createNew(temp, this.line + '\n');
      const result = requireSuccess(await runner.run(findTool('ssh-keygen'), ['-lf', temp, '-E', 'sha256']), 'OpenSSH 公钥校验');
      if (!result.stdout.includes(this.fingerprint)) throw new Error('OpenSSH 指纹不一致。');
    } finally { fs.rmSync(temp, { force: true }); }
  }
}
