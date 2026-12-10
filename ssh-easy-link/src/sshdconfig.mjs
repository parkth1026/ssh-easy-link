// sshd_config rewrites (C# Config.Server / DropStaleListen / temp password markers). The marker texts are read by
// target machines and by the C# version, so they must stay byte-identical.
export const TEMP_PASSWORD_MARK = "# ssh-link temp-password: removed by 'ssh-link connect link' after key login works";
const TEMP_HEADER = /^# ssh-link temp-password:.*\r?\n[ \t]*PasswordAuthentication[ \t]+yes[ \t]*(?:\r?\n[ \t]*AuthenticationMethods[ \t]+any[ \t]*)?(\r?\n|$)/gm;
const TEMP_DISABLED_PREFIX = '# ssh-link temp-disabled: ';

export function serverConfig(existing, port) {
  const clean = existing.replace(/^# BEGIN WINDOWS-SSH-(?:LINK|WIZARD)\r?\n[\s\S]*?^# END WINDOWS-SSH-(?:LINK|WIZARD)\r?\n?/gm, '');
  let match = false;
  const lines = clean.split(/\r?\n/).map(line => {
    if (/^\s*Match\s/i.test(line)) match = true;
    return !match && /^\s*(Port|PubkeyAuthentication)\s/i.test(line) ? '# ssh-link previous: ' + line : line;
  });
  return `# BEGIN WINDOWS-SSH-LINK\r\nPort ${port}\r\nPubkeyAuthentication yes\r\n# END WINDOWS-SSH-LINK\r\n` + lines.join('\r\n');
}

/** A ListenAddress copied from an older image/IP makes sshd fail to bind; keep wildcard, loopback and current NIC addresses. */
export function dropStaleListen(existing, localIps) {
  const keep = new Set([...localIps, '0.0.0.0', '::', '127.0.0.1', '::1', 'localhost'].map(s => s.toLowerCase()));
  return existing.replace(/^([ \t]*ListenAddress[ \t]+(\S+)[ \t]*)(?=\r?$)/gim, (whole, head, value) => {
    const address = value.startsWith('[') ? value.slice(1, value.indexOf(']')) : (value.match(/:/g)?.length === 1 ? value.slice(0, value.indexOf(':')) : value);
    return keep.has(address.toLowerCase()) ? whole : '# ssh-link stale: ' + head.trim();
  });
}

export function dropTempPassword(text) {
  return text.replace(TEMP_HEADER, '').replace(/^# ssh-link temp-disabled: ([^\r\n]*)(?=\r?$)/gm, '$1');
}
export function hasTempPassword(text) {
  return new RegExp(TEMP_HEADER.source, 'm').test(text) || text.includes(TEMP_DISABLED_PREFIX);
}
export function hasPasswordRestriction(text) {
  const clean = dropTempPassword(text);
  return /^[ \t]*PasswordAuthentication[ \t]+no(?:[ \t]+|#|\r?$)/im.test(clean) || /^[ \t]*AuthenticationMethods[ \t]+(?!any(?:[ \t]+|#|\r?$))\S+/im.test(clean);
}
export function enableTempPassword(text) {
  const commented = dropTempPassword(text).replace(/^([ \t]*(?:PasswordAuthentication|AuthenticationMethods)[ \t]+\S[^\r\n]*)(?=\r?$)/gim, TEMP_DISABLED_PREFIX + '$1');
  return TEMP_PASSWORD_MARK + '\r\nPasswordAuthentication yes\r\nAuthenticationMethods any\r\n' + commented;
}

/** Methods from ssh -v "Authentications that can continue: a,b" (null when the line is absent). */
export function authMethodsFrom(stderr) {
  const prefix = 'Authentications that can continue:';
  const line = (stderr ?? '').split('\n').find(l => l.includes(prefix));
  return line ? line.slice(line.indexOf(prefix) + prefix.length).trim() : null;
}
export const supportsPassword =methods => methods.split(',').map(m => m.trim().toLowerCase()).some(m => m === 'password' || m === 'keyboard-interactive');
export const effectiveAllowsPassword = map => (map.get('passwordauthentication') ?? 'yes') === 'yes' && (map.get('authenticationmethods') ?? 'any').toLowerCase() === 'any';

/** WindowsSshLink-<peer with dashes | Any>-<port>; restore only removes rules matching this shape. */
export const RULE_PATTERN = /^WindowsSshLink-(?:\d+-\d+-\d+-\d+|Any)-\d+$/;
export const FIREWALL_PATTERN = /^WindowsSshLink-(?:Http-)?(?:\d+-\d+-\d+-\d+|Any)-\d+$/;
export const ruleName = (peer, port) => `WindowsSshLink-${peer ? peer.replaceAll('.', '-') : 'Any'}-${port}`;
