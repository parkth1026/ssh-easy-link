// v2 backups (C# Backup.cs): per change a directory under <data>\backups holding manifest.json and N.bin copies of the
// original bytes, with owner/DACL (SDDL) and SHA256 per file. New fields `What` and `Created` are additive; the C#
// version ignores unknown fields, so both programs can still restore each other's backups.
import fs from 'node:fs';
import path from 'node:path';
import * as acl from './acl.mjs';
import { native } from './platform/index.mjs';
import { atomicWrite, noLinks, hex32, samePath, sha256Hex, readText } from './fsutil.mjs';
import { isoLocal, machineName } from './report.mjs';

const stamp = date => {
  const pad = n => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
};

export class Snapshot {
  constructor(paths, purpose, what = null) {
    const now = new Date();
    this.directory = path.join(paths.backups, `${stamp(now)}-${hex32()}`);
    noLinks(this.directory);
    fs.mkdirSync(this.directory, { recursive: true });
    // Backup contents must not inherit arbitrary access from the parent folder.
    acl.set(this.directory, acl.me(), [acl.me(), acl.ADMIN, acl.SYSTEM], { inherit: true });
    this.manifest = { Version: 2, Machine: machineName(), OperatorSid: acl.me(), Purpose: purpose, What: what ?? purpose, Created: isoLocal(now, { milliseconds: true }),
      Files: [], CreatedRules: [], Notes: [] };
    this.save();
  }
  get manifestPath() { return path.join(this.directory, 'manifest.json'); }
  save() { atomicWrite(this.manifestPath, JSON.stringify(this.manifest, null, 2)); }

  track(file) {
    file = path.resolve(file);
    noLinks(file);
    if (this.manifest.Files.some(f => samePath(f.Path, file))) return;
    const copy = `${this.manifest.Files.length}.bin`;
    const entry = { Path: file, Existed: fs.existsSync(file), Copy: copy };
    if (entry.Existed) {
      entry.Sddl = acl.sddl(file);
      const bytes = fs.readFileSync(file);
      fs.writeFileSync(path.join(this.directory, copy), bytes);
      entry.Sha256 = sha256Hex(bytes);
    }
    this.manifest.Files.push(entry);
    this.save();
  }
}

export function validateManifest(m, dir) {
  if (m.Version !== 2 || m.Machine !== machineName() || m.OperatorSid !== acl.me()) throw new Error('备份版本、所属电脑或操作员不匹配。');
  if (!Array.isArray(m.Files) || !Array.isArray(m.CreatedRules)) throw new Error('备份条目无效。');
  for (const f of m.Files) {
    noLinks(f.Path);
    if (!path.isAbsolute(f.Path) || !/^[a-zA-Z]:\\|^\\\\/.test(f.Path)) throw new Error('备份路径必须为绝对路径。');
    if (!/^\d+\.bin$/.test(f.Copy)) throw new Error('备份条目无效。');
    const bin = path.join(dir, f.Copy);
    noLinks(bin);
    if (f.Existed && (!fs.existsSync(bin) || sha256Hex(fs.readFileSync(bin)) !== f.Sha256)) throw new Error('备份不完整或字节校验失败。');
    if (f.Existed && f.Sddl == null) throw new Error('备份缺少 ACL。');
    if (f.Sddl != null && !native.validSddl(f.Sddl)) throw new Error('备份 ACL 无法解析。');
  }
  const unique = new Set(m.Files.map(f => path.resolve(f.Path).toLowerCase()));
  if (unique.size !== m.Files.length) throw new Error('备份包含重复路径。');
}

/** Puts back the original bytes (no text conversion) and owner/DACL; files that did not exist are deleted again. */
export function restoreFiles(m, dir) {
  validateManifest(m, dir);
  for (const f of m.Files) {
    if (f.Existed) {
      fs.mkdirSync(path.dirname(f.Path), { recursive: true });
      fs.copyFileSync(path.join(dir, f.Copy), f.Path);
      acl.restore(f.Path, f.Sddl);
    } else if (fs.existsSync(f.Path)) fs.rmSync(f.Path, { force: true });
  }
}

export function readManifest(file) { return JSON.parse(readText(file)); }

function timeFromId(id) {
  const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/.exec(id);
  return m ? isoLocal(new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6])) : null;
}

/** Newest first. v1 (old script) backups are listed but marked not restorable. */
export function listBackups(paths) {
  if (!fs.existsSync(paths.backups)) return [];
  const home = paths.home.toLowerCase();
  const show = file => (file.toLowerCase().startsWith(home + path.sep) ? '~/' + path.relative(paths.home, file).replaceAll('\\', '/') : file);
  const items = [];
  for (const id of fs.readdirSync(paths.backups)) {
    const dir = path.join(paths.backups, id), manifestPath = path.join(dir, 'manifest.json');
    if (!fs.existsSync(manifestPath)) continue;
    let m;
    try { m = readManifest(manifestPath); } catch { m = null; }
    const format = Number(m?.Version) || 1;
    let restorable = false;
    if (m && format === 2) { try { validateManifest(m, dir); restorable = true; } catch { restorable = false; } }
    const fallbackTime = timeFromId(id) ?? isoLocal(fs.statSync(manifestPath).mtime);
    const time = m?.Created ?? fallbackTime;
    const parsedTime = Date.parse(time);
    const timestamp = Number.isFinite(parsedTime) ? parsedTime : Date.parse(fallbackTime);
    const birthtime = fs.statSync(dir).birthtimeMs;
    // Older backups only recorded seconds; recover the fraction from their directory's original creation time when available.
    const sortTime = timestamp % 1000 === 0 && Math.floor(birthtime / 1000) === Math.floor(timestamp / 1000) ? birthtime : timestamp;
    const item = {
      id, time, what: format === 2 ? (m?.What ?? m?.Purpose ?? null) : null,
      format, files: (m?.Files ?? []).map(f => show(String(f.Path ?? f.path ?? ''))).filter(Boolean), restorable, manifest: manifestPath,
    };
    items.push({ sortTime, item });
  }
  return items.sort((a, b) => b.sortTime - a.sortTime || (a.item.id < b.item.id ? 1 : a.item.id > b.item.id ? -1 : 0)).map(({ item }) => item);
}
