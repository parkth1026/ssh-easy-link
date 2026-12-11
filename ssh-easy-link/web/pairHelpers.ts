import type { PairOS } from './types';

export interface ParsedAddress {
  ip: string;
  port: number;
  error: string;
}

const FORBIDDEN_ALIAS_CHARS = /[\s#*?!"',]/;

export function groupedFingerprint(value?: string | null): string {
  if (!value) return '无法读取指纹';
  const index = value.indexOf(':');
  if (index < 0) return value;
  return `${value.slice(0, index + 1)} ${value.slice(index + 1).replace(/(.{4})(?=.)/g, '$1 ')}`;
}

export function formatHostEndpoint(host: { user: string; ip: string; port: number }): string {
  return `${host.user}@${host.ip}${host.port === 22 ? '' : `:${host.port}`}`;
}

export function formatBusyClipboardMessage(process?: string, message?: string): string {
  if (message) return message;
  if (process) return `剪贴板正被 ${process} 占用，请手动复制下面命令。`;
  return '剪贴板被其他程序占用，请手动复制下面命令。';
}

function isLoopbackOrLocalIp(ip: string, localIps: readonly string[]): boolean {
  const normalized = ip.toLowerCase();
  if (
    normalized === 'localhost' ||
    normalized === '::1' ||
    normalized.startsWith('127.')
  ) {
    return true;
  }
  return localIps.some(item => item.toLowerCase() === normalized);
}

export function parsePortToken(token: string): number | null {
  if (!/^\d+$/.test(token)) return null;
  const parsed = Number(token);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 65535) {
    return null;
  }
  return parsed;
}

function splitHostAndPort(trimmed: string): {
  ip: string;
  portToken: string | null;
  malformed: boolean;
} {
  if (trimmed.startsWith('[')) {
    const closeIdx = trimmed.indexOf(']');
    if (closeIdx <= 1) {
      return { ip: trimmed, portToken: null, malformed: true };
    }
    const ipv6 = trimmed.slice(1, closeIdx);
    const rest = trimmed.slice(closeIdx + 1);
    if (!rest) {
      return { ip: ipv6, portToken: null, malformed: false };
    }
    if (!rest.startsWith(':')) {
      return { ip: ipv6, portToken: null, malformed: true };
    }
    return { ip: ipv6, portToken: rest.slice(1), malformed: false };
  }

  const firstColon = trimmed.indexOf(':');
  const lastColon = trimmed.lastIndexOf(':');
  if (firstColon < 0) {
    return { ip: trimmed, portToken: null, malformed: false };
  }
  if (firstColon !== lastColon) {
    return { ip: trimmed, portToken: null, malformed: false };
  }
  const host = trimmed.slice(0, firstColon);
  const portPart = trimmed.slice(firstColon + 1);
  if (!host) {
    return { ip: host, portToken: null, malformed: true };
  }
  return { ip: host, portToken: portPart, malformed: false };
}

export function parseAddressInput(raw: string, localIps: readonly string[] = []): ParsedAddress {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ip: '', port: 22, error: '' };
  }
  if (/[\s/\\]/.test(trimmed)) {
    return { ip: trimmed, port: 22, error: '请填写有效的对方电脑地址。' };
  }

  const { ip, portToken, malformed } = splitHostAndPort(trimmed);
  if (malformed || !ip || /[\s/\\[\]]/.test(ip)) {
    return { ip, port: 22, error: '请填写有效的对方电脑地址。' };
  }

  let port = 22;
  if (portToken !== null) {
    const parsedPort = parsePortToken(portToken);
    if (parsedPort === null) {
      return { ip, port: 0, error: '端口范围 1–65535。' };
    }
    port = parsedPort;
  }

  if (isLoopbackOrLocalIp(ip, localIps)) {
    return { ip, port: 22, error: '这是本机地址，请填对方电脑的。' };
  }

  return { ip, port, error: '' };
}

export function defaultPairAlias(os: PairOS, ip: string): string {
  const prefix = os === 'macos' ? 'mac-' : os === 'linux' ? 'linux-' : 'win-';
  const slug = ip.trim().replace(/[^A-Za-z0-9_-]/g, '-');
  return `${prefix}${slug || 'host'}`.slice(0, 63);
}

export function validatePairAlias(
  alias: string,
  existingAliases: ReadonlySet<string>,
): string {
  if (!alias || alias.trim().length === 0) {
    return '请给这台电脑起个名字。';
  }
  if (alias.length > 63) {
    return '名字最长 63 个字符。';
  }
  if (alias.startsWith('-') || FORBIDDEN_ALIAS_CHARS.test(alias)) {
    return '名字不能以 - 开头，也不能含空格或 #*?!"\', 字符。';
  }
  if (existingAliases.has(alias.toLowerCase())) {
    return '名字已被占用，请换一个。';
  }
  return '';
}
