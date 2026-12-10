// File ownership/DACL rules (C# Permissions). SIDs are canonical S-1-… strings.
import { native } from './platform/index.mjs';
import { parseSddl, FULL_CONTROL } from './sddl.mjs';
import { noLinks } from './fsutil.mjs';
import { UsageError, needAdminMessage } from './errors.mjs';

export const ADMIN = 'S-1-5-32-544', SYSTEM = 'S-1-5-18';
export const me = () => native.currentUserSid();
export const elevated = () => native.isElevated();
export function requireAdmin() { if (!elevated()) throw new UsageError(needAdminMessage, { code: 'NEEDS_ADMIN' }); }

export const sddl = file => native.getSddl(file);
export const describe = file => parseSddl(native.getSddl(file), native.canonicalSid);

/** Puts back owner/group/DACL recorded in a backup; owner/group only when they differ (no restore privilege needed). */
export function restore(file, recorded) {
  const current = describe(file), wanted = parseSddl(recorded, native.canonicalSid);
  native.setSddl(file, recorded, { owner: Boolean(wanted.owner && wanted.owner !== current.owner), group: Boolean(wanted.group && wanted.group !== current.group) });
}

export function issues(file, allowed, required) {
  const acl = describe(file), found = [];
  if (!allowed.includes(acl.owner ?? '')) found.push('所有者不符合预期');
  for (const ace of acl.aces) if (!allowed.includes(ace.sid) || ace.type === 'D') found.push('额外或拒绝 ACL：' + ace.sid);
  for (const sid of required)
    if (!acl.aces.some(ace => ace.sid === sid && ace.type === 'A' && (ace.rights & FULL_CONTROL) === FULL_CONTROL)) found.push('缺少完全控制：' + sid);
  return found;
}

/** Owner + protected DACL granting full control to exactly `fullAccess`, then verified. */
export function set(file, owner, fullAccess, { inherit = false } = {}) {
  noLinks(file);
  const flags = inherit ? 'OICI' : '';
  const text = `O:${owner}D:P${fullAccess.map(sid => `(A;${flags};FA;;;${sid})`).join('')}`;
  native.setSddl(file, text, { owner: describe(file).owner !== owner });
  const problems = issues(file, fullAccess, fullAccess);
  if (problems.length) throw new Error('ACL 复核失败：' + problems.join('；'));
}

export const ownerOnly = file => set(file, me(), [me(), ADMIN, SYSTEM]);
export { needAdminMessage };
