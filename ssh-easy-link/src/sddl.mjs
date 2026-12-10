// Minimal SDDL reader: owner, group, DACL flags and ACEs. Enough to audit who may touch a key or config file.
const RIGHTS = {
  GA: 0x10000000, GR: 0x80000000, GW: 0x40000000, GX: 0x20000000,
  RC: 0x20000, SD: 0x10000, WD: 0x40000, WO: 0x80000,
  RP: 0x10, WP: 0x20, CC: 0x1, DC: 0x2, LC: 0x4, SW: 0x8, LO: 0x80, DT: 0x40, CR: 0x100,
  FA: 0x1F01FF, FR: 0x120089, FW: 0x120116, FX: 0x1200A0,
  KA: 0xF003F, KR: 0x20019, KW: 0x20006, KX: 0x20019,
};
export const FULL_CONTROL = 0x1F01FF;
// GENERIC_ALL on a file object maps to FILE_ALL_ACCESS.
const fileMask = mask => (mask & 0x10000000 ? mask | FULL_CONTROL : mask) >>> 0;

function parseRights(text) {
  if (/^0x[0-9a-f]+$/i.test(text)) return Number.parseInt(text, 16) >>> 0;
  let mask = 0;
  for (let i = 0; i < text.length; i += 2) mask |= RIGHTS[text.slice(i, i + 2).toUpperCase()] ?? 0;
  return mask >>> 0;
}

/** Splits "(…)(…)" honouring nested parentheses (conditional ACEs). */
function splitAces(text) {
  const aces = [];
  let depth = 0, start = -1;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '(') { if (depth++ === 0) start = i + 1; }
    else if (text[i] === ')' && --depth === 0) aces.push(text.slice(start, i));
  }
  return aces;
}

export function parseSddl(sddl, canonical = sid => sid) {
  const parts = {};
  const re = /([OGDS]):/g;
  const marks = [];
  for (let m; (m = re.exec(sddl));) {
    // A section tag only counts at the top level, never inside an ACE.
    const before = sddl.slice(0, m.index);
    if ((before.match(/\(/g)?.length ?? 0) === (before.match(/\)/g)?.length ?? 0)) marks.push({ tag: m[1], at: m.index });
  }
  marks.forEach((mark, i) => { parts[mark.tag] = sddl.slice(mark.at + 2, marks[i + 1]?.at ?? sddl.length); });
  const dacl = parts.D ?? '';
  const flagsEnd = dacl.indexOf('(');
  const aces = splitAces(flagsEnd < 0 ? '' : dacl.slice(flagsEnd)).map(ace => {
    const fields = ace.split(';');
    return { type: fields[0], flags: fields[1] ?? '', rights: fileMask(parseRights(fields[2] ?? '')), sid: canonical(fields[5] ?? '') };
  });
  return {
    owner: parts.O ? canonical(parts.O) : null,
    group: parts.G ? canonical(parts.G) : null,
    daclFlags: flagsEnd < 0 ? dacl : dacl.slice(0, flagsEnd),
    aces,
  };
}
