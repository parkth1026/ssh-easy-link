// ~/.ssh/config reading and in-place editing.
// Managed blocks keep the C# v2.1 format byte for byte:
//   # BEGIN WINDOWS-SSH-LINK <alias lowercased>
//   [# os: windows|macos|linux]
//   Host <alias> … Host *
//   # END WINDOWS-SSH-LINK <alias lowercased>
// Edits work on a line list that remembers every line's own terminator, so untouched bytes stay identical.
import fs from 'node:fs';
import path from 'node:path';
import { eolOf, escapeRegex, readText } from './fsutil.mjs';
import { isV4 } from './network.mjs';
import { aliasProblem, sameAlias } from './alias.mjs';
import { PublicKey } from './publickey.mjs';
import { UsageError } from './errors.mjs';

export const MARK = 'WINDOWS-SSH-LINK';
export const tagOf = alias => `${MARK} ${alias.toLowerCase()}`;

// ---------- Target (C# Target / single-target JSON file) ----------
export class Target {
  constructor(fields = {}) {
    this.Format = 'WindowsSshLinkTarget';
    this.Version = 1;
    this.Computer = '';
    this.Alias = '';
    this.Ip = '';
    this.Port = 22;
    this.User = '';
    this.HostKeys = [];
    this.Created = null;
    Object.assign(this, fields);
  }
  get HostId() { return hostIdOf(this.Ip, this.Port); }
  toJSON() {
    const { Format, Version, Computer, Alias, Ip, Port, User, HostKeys, Created } = this;
    return { Format, Version, Computer, Alias, Ip, Port, User, HostKeys, Created };
  }
}
export const hostIdOf = (ip, port) => (Number(port) === 22 ? ip : `[${ip}]:${port}`);

export function validateTarget(t) {
  if (!isV4(t.Ip)) throw new UsageError('目标必须为单一有效 IPv4。', { field: 'ip' });
  const problem = aliasProblem(t.Alias);
  if (problem) throw new UsageError(problem, { field: 'alias' });
  if (!/^[\p{L}\p{N}_.@\\-]+$/u.test(t.User)) throw new UsageError('目标用户名包含不支持字符。', { field: 'user' });
  if (!Number.isInteger(t.Port) || t.Port < 1 || t.Port > 65535) throw new UsageError('端口范围 1–65535。', { field: 'port' });
}

/** Reads a WindowsSshLinkTarget v1 JSON (property names case-insensitive, as System.Text.Json was configured). */
export function loadTarget(file) {
  if (fs.statSync(file).size > 1024 * 1024) throw new Error('目标文件过大。');
  const raw = JSON.parse(readText(file));
  const pick = (obj, name) => { const key = Object.keys(obj ?? {}).find(k => k.toLowerCase() === name.toLowerCase()); return key === undefined ? undefined : obj[key]; };
  const t = new Target({
    Format: pick(raw, 'Format') ?? 'WindowsSshLinkTarget', Version: pick(raw, 'Version') ?? 1, Computer: pick(raw, 'Computer') ?? '',
    Alias: pick(raw, 'Alias') ?? '', Ip: pick(raw, 'Ip') ?? '', Port: pick(raw, 'Port') ?? 22, User: pick(raw, 'User') ?? '',
    HostKeys: (pick(raw, 'HostKeys') ?? []).map(k => k && { Line: pick(k, 'Line'), Fingerprint: pick(k, 'Fingerprint') }),
    Created: pick(raw, 'Created') ?? null,
  });
  if (!['WindowsSshLinkTarget', 'WindowsSshWizardTarget'].includes(t.Format) || t.Version !== 1) throw new Error('目标文件格式不支持。');
  validateTarget(t);
  if (!Array.isArray(t.HostKeys) || t.HostKeys.length < 1 || t.HostKeys.length > 10) throw new Error('主机密钥数量异常。');
  for (const key of t.HostKeys)
    if (!key || !key.Line || PublicKey.parse(key.Line).fingerprint !== key.Fingerprint) throw new Error('目标文件公钥/指纹不一致。');
  return t;
}

// ---------- line model ----------
export function splitLines(text) {
  const lines = [];
  for (let i = 0; i < text.length;) {
    const j = text.indexOf('\n', i);
    if (j < 0) { lines.push({ text: text.slice(i), eol: '' }); break; }
    const cr = j > i && text[j - 1] === '\r';
    lines.push({ text: text.slice(i, cr ? j - 1 : j), eol: cr ? '\r\n' : '\n' });
    i = j + 1;
  }
  return lines;
}
export const joinLines = lines => lines.map(l => l.text + l.eol).join('');

/** OpenSSH-style argument split: whitespace separated, double/single quotes, backslash escapes. */
export function splitArgs(text) {
  const out = [];
  let current = null, quote = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\' && (text[i + 1] === quote || text[i + 1] === '\\')) current += text[++i];
      else if (c === quote) quote = null;
      else current += c;
    } else if (/\s/.test(c)) { if (current !== null) { out.push(current); current = null; } }
    else if (c === '"' || c === "'") { quote = c; current ??= ''; }
    else if (c === '\\' && i + 1 < text.length && /[\\"' ]/.test(text[i + 1])) { current = (current ?? '') + text[++i]; }
    else current = (current ?? '') + c;
  }
  if (current !== null) out.push(current);
  return out;
}

/** keyword/value of a config line, or null for blank and comment lines. Accepts `Key value` and `Key=value`. */
export function directive(lineText) {
  const m = /^(\s*)([A-Za-z][A-Za-z0-9]*)(\s*=\s*|\s+)(.*)$/.exec(lineText);
  if (!m || lineText.trimStart().startsWith('#')) return null;
  return { indent: m[1], keyword: m[2], separator: m[3], value: m[4], key: m[2].toLowerCase() };
}

const BEGIN = /^# BEGIN WINDOWS-SSH-LINK (.+)$/;
const END = /^# END WINDOWS-SSH-LINK (.+)$/;
const OS_LINE = /^#\s*os:\s*(windows|macos|linux)\s*$/i;
const concrete = pattern => pattern.length > 0 && !/[*?]/.test(pattern) && !pattern.startsWith('!');

/**
 * Parses one config text into blocks (managed regions) and sections (Host/Match … up to the next Host/Match).
 * A section never extends across a managed-block boundary for editing purposes (`end` is exclusive).
 */
export function parseConfig(text) {
  const lines = splitLines(text);
  const blocks = [];
  for (let i = 0; i < lines.length; i++) {
    const begin = BEGIN.exec(lines[i].text);
    if (!begin) continue;
    const tag = begin[1];
    const end = lines.findIndex((l, j) => j > i && END.exec(l.text)?.[1] === tag);
    if (end < 0) continue;
    const osLine = lines.slice(i + 1, end).find(l => OS_LINE.test(l.text));
    blocks.push({ tag, begin: i, end, os: osLine ? OS_LINE.exec(osLine.text)[1].toLowerCase() : null });
    i = end;
  }
  const blockAt = index => blocks.find(b => index > b.begin && index < b.end) ?? null;
  const sections = [];
  const includes = [];
  let current = null;
  lines.forEach((line, index) => {
    const d = directive(line.text);
    const isBoundary = BEGIN.test(line.text) || END.test(line.text);
    if (isBoundary && current) { current.end = Math.min(current.end ?? index, index); current.closedByMarker = true; }
    if (!d) return;
    if (d.key === 'host' || d.key === 'match') {
      if (current) current.end = Math.min(current.end ?? index, index);
      current = { kind: d.key, line: index, directive: d, patterns: d.key === 'host' ? splitArgs(d.value) : [], block: blockAt(index), options: {}, end: null };
      sections.push(current);
      return;
    }
    if (d.key === 'include') { includes.push(...splitArgs(d.value)); return; }
    if (current && !(d.key in current.options)) current.options[d.key] = { value: splitArgs(d.value)[0] ?? '', line: index };
  });
  if (current && current.end === null) current.end = lines.length;
  for (const s of sections) s.end ??= lines.length;
  return { text, lines, blocks, sections, includes };
}

const sectionManaging = (parsed, alias) => parsed.sections.find(s =>
  s.kind === 'host' && s.block && s.block.tag === alias.toLowerCase() && s.patterns.some(p => sameAlias(p, alias))) ?? null;

function hostEntries(parsed, { included = false } = {}) {
  const entries = [];
  for (const s of parsed.sections) {
    if (s.kind !== 'host') continue;
    for (const pattern of s.patterns) {
      if (!concrete(pattern)) continue;
      const managed = !included && Boolean(s.block && s.block.tag === pattern.toLowerCase());
      const option = key => s.options[key]?.value;
      const port = Number.parseInt(option('port') ?? '22', 10);
      entries.push({
        alias: pattern, ip: option('hostname') ?? pattern, port: Number.isFinite(port) ? port : 22, user: option('user') ?? null,
        os: managed ? (s.block.os ?? 'windows') : null, managed,
        identityFile: option('identityfile') ?? null, section: s, included,
      });
    }
  }
  return entries;
}

function expandInclude(pattern, sshDir, home) {
  let p = pattern.startsWith('~') ? path.join(home, pattern.slice(1)) : pattern;
  if (!path.isAbsolute(p)) p = path.join(sshDir, p);
  const dir = path.dirname(p), base = path.basename(p);
  if (!/[*?]/.test(base)) return [p];
  const re = new RegExp('^' + base.split('').map(c => (c === '*' ? '.*' : c === '?' ? '.' : escapeRegex(c))).join('') + '$', 'i');
  try { return fs.readdirSync(dir).filter(name => re.test(name)).sort().map(name => path.join(dir, name)); } catch { return []; }
}

/**
 * Every concrete Host in the config, in file order, first definition wins. Files pulled in through `Include` are
 * listed read-only (treated like hand-written entries).
 */
export function listHosts(text, { sshDir = null, home = null } = {}) {
  const parsed = parseConfig(text);
  const entries = hostEntries(parsed);
  if (sshDir) {
    const seenFiles = new Set();
    const visit = (patterns, depth) => {
      if (depth > 4) return;
      for (const pattern of patterns)
        for (const file of expandInclude(pattern, sshDir, home ?? path.dirname(sshDir))) {
          if (seenFiles.has(file.toLowerCase()) || !fs.existsSync(file)) continue;
          seenFiles.add(file.toLowerCase());
          const sub = parseConfig(readText(file));
          entries.push(...hostEntries(sub, { included: true }).map(e => ({ ...e, file })));
          visit(sub.includes, depth + 1);
        }
    };
    visit(parsed.includes, 0);
  }
  const seen = new Set();
  return entries.filter(e => !seen.has(e.alias.toLowerCase()) && seen.add(e.alias.toLowerCase()));
}

export const publicHost = (e, lastTest = null) => ({ alias: e.alias, ip: e.ip, port: e.port, user: e.user, os: e.os, managed: e.managed, lastTest });

// ---------- C# Config.Client: write/refresh one managed block at the top ----------
export function clientConfig(existing, t, key) {
  validateTarget(t);
  if (/[\r\n"\0]/.test(key)) throw new Error('私钥路径含非法字符。');
  const tag = tagOf(t.Alias);
  const pattern = new RegExp(`^# BEGIN ${escapeRegex(tag)}\\r?\\n[\\s\\S]*?^# END ${escapeRegex(tag)}\\r?\\n?`, 'gm');
  const found = existing.match(pattern) ?? [];
  if (found.length > 1) throw new Error('重复受管区块。');
  const osLine = found.length ? splitLines(found[0]).find(l => OS_LINE.test(l.text))?.text : null;
  const clean = existing.replace(pattern, '');
  if (parseConfig(clean).sections.some(s => s.kind === 'host' && s.patterns.some(p => sameAlias(p, t.Alias))))
    throw new UsageError('别名已由其他配置管理；换唯一别名或人工合并，不覆盖。', { field: 'alias' });
  const n = eolOf(existing);
  const body = [`# BEGIN ${tag}`, ...(osLine ? [osLine] : []), `Host ${t.Alias}`, `    HostName ${t.Ip}`, `    User ${t.User.replaceAll('\\', '\\\\')}`,
    `    Port ${t.Port}`, `    IdentityFile "${key.replaceAll('\\', '/')}"`, '    IdentitiesOnly yes', '    ServerAliveInterval 30', '    ServerAliveCountMax 3',
    'Host *', `# END ${tag}`];
  return body.join(n) + n + clean;
}

// ---------- management edits (all in place) ----------
export function findHost(text, alias, options) {
  return listHosts(text, options).find(e => sameAlias(e.alias, alias)) ?? null;
}

/** Is `name` already used by some Host (or managed tag) other than the one being renamed? */
export function aliasTaken(text, name, { except = null, ...options } = {}) {
  const parsed = parseConfig(text);
  if (parsed.blocks.some(b => b.tag === name.toLowerCase() && !(except && b.tag === except.toLowerCase()))) return true;
  return listHosts(text, options).some(e => sameAlias(e.alias, name) && !(except && sameAlias(e.alias, except)));
}

export function renameManaged(text, alias, newAlias) {
  const parsed = parseConfig(text);
  const section = sectionManaging(parsed, alias);
  if (!section) throw new UsageError(`「${alias}」不是本程序管理的连接。`, { code: 'NOT_MANAGED' });
  const lines = parsed.lines.map(l => ({ ...l }));
  const { block } = section;
  lines[block.begin].text = `# BEGIN ${tagOf(newAlias)}`;
  lines[block.end].text = `# END ${tagOf(newAlias)}`;
  const d = section.directive;
  lines[section.line].text = d.indent + d.keyword + d.separator + section.patterns.map(p => (sameAlias(p, alias) ? newAlias : p)).join(' ');
  return joinLines(lines);
}

/** Wraps a hand-written single-name Host section in managed markers without moving or rewriting its lines. */
export function adoptHost(text, alias) {
  const parsed = parseConfig(text);
  const section = parsed.sections.find(s => s.kind === 'host' && !s.block && s.patterns.some(p => sameAlias(p, alias)));
  if (!section) throw new UsageError(`在 ~/.ssh/config 里找不到可接管的「${alias}」。`, { code: 'NO_SUCH_HOST' });
  if (section.patterns.length !== 1)
    throw new UsageError(`「${alias}」和其他名字写在同一行 Host 里（${section.patterns.join(' ')}），先手动拆成单独的一段再接管。`);
  let last = section.end - 1;
  while (last > section.line && (parsed.lines[last].text.trim() === '' || parsed.lines[last].text.trimStart().startsWith('#'))) last--;
  const lines = parsed.lines.map(l => ({ ...l }));
  const n = lines[section.line].eol || eolOf(text);
  const tag = tagOf(section.patterns[0]);
  const after = lines[last];
  const endLine = { text: `# END ${tag}`, eol: after.eol || '' };
  if (!after.eol) after.eol = n;
  lines.splice(last + 1, 0, endLine);
  lines.splice(section.line, 0, { text: `# BEGIN ${tag}`, eol: n });
  return joinLines(lines);
}

/** Changes HostName / User / Port of a managed section in place; missing directives are added after the Host line. */
export function editManaged(text, alias, changes) {
  const parsed = parseConfig(text);
  const section = sectionManaging(parsed, alias);
  if (!section) throw new UsageError(`「${alias}」不是本程序管理的连接。`, { code: 'NOT_MANAGED' });
  const lines = parsed.lines.map(l => ({ ...l }));
  const n = lines[section.line].eol || eolOf(text);
  const values = { hostname: changes.ip, user: changes.user?.replaceAll('\\', '\\\\'), port: changes.port === undefined ? undefined : String(changes.port) };
  const names = { hostname: 'HostName', user: 'User', port: 'Port' };
  const inserts = [];
  for (const key of ['hostname', 'user', 'port']) {
    if (values[key] === undefined) continue;
    const existing = section.options[key];
    if (existing) {
      const d = directive(lines[existing.line].text);
      lines[existing.line].text = d.indent + d.keyword + d.separator + values[key];
    } else inserts.push({ text: `    ${names[key]} ${values[key]}`, eol: n });
  }
  if (inserts.length) {
    const anchor = Math.max(section.line, ...['hostname', 'user', 'port'].map(k => section.options[k]?.line ?? -1));
    if (!lines[anchor].eol) { lines[anchor].eol = n; inserts[inserts.length - 1].eol = ''; }
    lines.splice(anchor + 1, 0, ...inserts);
  }
  return joinLines(lines);
}

/** Deletes a managed block (and one blank line right after it, so blank lines do not pile up). */
export function removeManaged(text, alias) {
  const parsed = parseConfig(text);
  const section = sectionManaging(parsed, alias);
  if (!section) throw new UsageError(`「${alias}」不是本程序管理的连接。`, { code: 'NOT_MANAGED' });
  const { block } = section;
  let stop = block.end + 1;
  if (stop < parsed.lines.length && parsed.lines[stop].text.trim() === '') stop++;
  const lines = parsed.lines.slice(0, block.begin).concat(parsed.lines.slice(stop));
  return joinLines(lines);
}

/** `ssh -G` output → map of first value per keyword (C# Config.Map). */
export function sshMap(text) {
  const map = new Map();
  for (const line of text.split(/\r?\n/)) {
    const at = line.indexOf(' ');
    if (at < 0) continue;
    const key = line.slice(0, at).toLowerCase();
    if (!map.has(key)) map.set(key, line.slice(at + 1));
  }
  return map;
}
export function matchEffective(map, t) {
  if (map.get('hostname') !== t.Ip || (map.get('user') ?? '').toLowerCase() !== t.User.toLowerCase() || map.get('port') !== String(t.Port))
    throw new Error('ssh -G 实际地址/账号/端口与目标不同；先核对 config/Include/Match。');
}
