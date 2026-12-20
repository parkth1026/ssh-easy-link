import type { ActionAck, HostItem, PairOS } from './types';

export interface ParsedAddress {
  ip: string;
  port: number;
  error: string;
}

const FORBIDDEN_ALIAS_CHARS = /[\s#*?!"',]/;

const HOST_ALIAS_COLLATOR = new Intl.Collator(['zh-CN', 'en'], {
  numeric: true,
  sensitivity: 'base',
});

export function compareHostAlias(a: string, b: string): number {
  const primary = HOST_ALIAS_COLLATOR.compare(a, b);
  if (primary !== 0) return primary;
  return a < b ? -1 : a > b ? 1 : 0;
}

export function sortHostsNaturally(hosts: readonly HostItem[]): HostItem[] {
  const managed = hosts
    .filter(item => item.managed)
    .sort((left, right) => compareHostAlias(left.alias, right.alias));
  const unmanaged = hosts
    .filter(item => !item.managed)
    .sort((left, right) => compareHostAlias(left.alias, right.alias));
  return [...managed, ...unmanaged];
}

export function groupedFingerprint(value?: string | null): string {
  if (!value) return '无法读取指纹';
  const index = value.indexOf(':');
  if (index < 0) return value;
  return `${value.slice(0, index + 1)} ${value.slice(index + 1).replace(/(.{4})(?=.)/g, '$1 ')}`;
}

export function formatHostEndpoint(host: { user: string; ip: string; port: number }): string {
  return `${host.user}@${host.ip}${host.port === 22 ? '' : `:${host.port}`}`;
}

export function formatClipboardFailure({ reason, process, message }: Omit<ActionAck, 'ok'>): string {
  if (reason === 'busy') {
    const owner = process || '其他程序';
    return `剪贴板正被 ${owner} 占用。若多个远程工具同步剪贴板，请只在一个工具中开启同步，然后重试。`;
  }
  if (reason === 'timeout') return '写入剪贴板超时，请重试。';
  return message || '无法写入剪贴板，请选中文本手动复制。';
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

export interface SubnetExamples {
  subnetPrefix: string;
  singlePlaceholder: string;
  patternChip: string;
  multiPlaceholder: string;
}

export interface RemoteOutputPreview {
  mode: 'example' | 'verify';
  heading: string;
  addressChip: string;
  userChip: string;
  note: string;
  bridgeBackLabel: string;
}

const DEFAULT_OS_SAMPLE_USER: Record<PairOS, string> = {
  windows: 'Administrator',
  linux: 'ubuntu',
  macos: 'design',
};

function parseFirstIpv4Octets(localIps: readonly string[] | undefined): [string, string, string, string] | null {
  if (!localIps) return null;
  for (const candidate of localIps) {
    const parts = candidate.trim().split('.');
    if (parts.length !== 4) continue;
    const valid = parts.every(part => {
      if (!/^\d{1,3}$/.test(part)) return false;
      const num = Number(part);
      return num >= 0 && num <= 255;
    });
    if (valid) {
      return [parts[0], parts[1], parts[2], parts[3]];
    }
  }
  return null;
}

export function deriveSubnetExamples(localIps: readonly string[] | undefined): SubnetExamples {
  const octets = parseFirstIpv4Octets(localIps);
  if (!octets) {
    return {
      subnetPrefix: '',
      singlePlaceholder: '对方局域网 IPv4 地址',
      patternChip: '对方局域网 IP',
      multiPlaceholder: '多个 IP 用逗号分隔',
    };
  }
  const prefix = `${octets[0]}.${octets[1]}.${octets[2]}`;
  const hostSample = octets[3] === '220' ? '221' : '220';
  const peerA = octets[3] === '40' ? '41' : '40';
  const peerB = octets[3] === '42' ? '43' : '42';
  return {
    subnetPrefix: prefix,
    singlePlaceholder: `${prefix}.${hostSample}`,
    patternChip: `${prefix}.x`,
    multiPlaceholder: `${prefix}.${peerA}, ${prefix}.${peerB}`,
  };
}

export function deriveRemoteOutputPreview({
  targetOs,
  hasValidIp,
  targetIp,
  effectivePort,
  userText,
  localIps,
}: {
  targetOs: PairOS;
  hasValidIp: boolean;
  targetIp: string;
  effectivePort: number;
  userText: string;
  localIps: readonly string[] | undefined;
}): RemoteOutputPreview {
  const examples = deriveSubnetExamples(localIps);
  const trimmedUser = userText.trim();
  const sampleUser = DEFAULT_OS_SAMPLE_USER[targetOs];

  if (!hasValidIp) {
    return {
      mode: 'example',
      heading: targetOs === 'macos' ? '对方 Mac 窗口会显示（示例）' : '对方窗口跑完会显示（示例）',
      addressChip: examples.patternChip,
      userChip: trimmedUser || sampleUser,
      note: examples.subnetPrefix
        ? `→ 抄回左侧 A / B（多个地址时优先选 ${examples.subnetPrefix}.* 同网段的）`
        : '→ 抄回左侧 A / B',
      bridgeBackLabel: '抄 A / B',
    };
  }

  const endpoint = effectivePort === 22 ? targetIp : `${targetIp}:${effectivePort}`;
  const hasUser = Boolean(trimmedUser);
  return {
    mode: 'verify',
    heading: targetOs === 'macos' ? '去对方 Mac 核对以下信息' : '对方窗口跑完请核对',
    addressChip: endpoint,
    userChip: hasUser ? trimmedUser : sampleUser,
    note: hasUser
      ? '✓ 左侧 A / B 已填好，对方跑完命令即自动变绿'
      : '→ 核对地址 A 一致，并把窗口显示的账号 B 填回左侧',
    bridgeBackLabel: hasUser ? '自动核对' : '抄回账号 B',
  };
}
