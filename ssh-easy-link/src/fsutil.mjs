import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { native } from './platform/index.mjs';

const REPARSE_POINT = 0x400;
export const hex32 = () => randomUUID().replaceAll('-', '');
export const sha256Hex = bytes => createHash('sha256').update(bytes).digest('hex').toUpperCase();
export const exists = file => fs.existsSync(file);
export const isFile = file => { try { return fs.statSync(file).isFile(); } catch { return false; } };

/** Refuses any symbolic link / junction / other reparse point on the path (C# Files.NoLinks). */
export function noLinks(file) {
  for (let p = path.resolve(file); ; p = path.dirname(p)) {
    const attributes = native.fileAttributes(p);
    if (attributes !== null && (attributes & REPARSE_POINT)) throw new Error(`拒绝修改符号链接/联接：${p}`);
    if (path.dirname(p) === p) return;
  }
}

/** Text as File.ReadAllText reads it: BOM-aware, UTF-8 by default. */
export function readText(file) {
  const bytes = fs.readFileSync(file);
  if (bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) return bytes.subarray(3).toString('utf8');
  if (bytes[0] === 0xFF && bytes[1] === 0xFE) return bytes.subarray(2).toString('utf16le');
  return bytes.toString('utf8');
}
export const readTextOr = (file, fallback = '') => (isFile(file) ? readText(file) : fallback);

/** Writes UTF-8 without BOM through a sibling temp file; an existing file is swapped with ReplaceFileW so it keeps its DACL. */
export function atomicWrite(file, content) {
  file = path.resolve(file);
  noLinks(file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.ssh-link-${hex32()}`;
  try {
    fs.writeFileSync(temp, content, { encoding: 'utf8', flag: 'wx' });
    if (fs.existsSync(file)) native.replaceFile(file, temp);
    else fs.renameSync(temp, file);
  } finally {
    if (fs.existsSync(temp)) fs.rmSync(temp, { force: true });
  }
}

/** Creates a new file and fails if it already exists. */
export function createNew(file, text) {
  noLinks(file);
  fs.writeFileSync(file, text, { encoding: 'utf8', flag: 'wx' });
}

/** Line terminator to use when adding lines to existing text: keep what the file uses; CRLF for a new file (C# default). */
export const eolOf = text => (text.includes('\r\n') ? '\r\n' : text.includes('\n') ? '\n' : '\r\n');

/** Windows path equality (case-insensitive, normalised). */
export const samePath = (a, b) => Boolean(a && b) && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
export const escapeRegex = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
