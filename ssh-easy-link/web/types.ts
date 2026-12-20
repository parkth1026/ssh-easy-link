/// <reference types="vite/client" />

export type ThemeMode = '' | 'light' | 'dark';

export type HostOS = 'windows' | 'macos' | 'linux' | null;

export type PairOS = 'windows' | 'macos' | 'linux';

export interface BootstrapInfo {
  kind: 'command' | 'manual';
  shell: PairOS;
  text?: string;
  length?: number;
}

export type ProbeNotReadyReason = 'PORT_CLOSED' | 'NOT_SSH' | 'PASSWORD_DISABLED';

export interface ProbeReadyResponse {
  ready: boolean;
  reason?: ProbeNotReadyReason;
  detectedOs?: PairOS;
  hostKey?: {
    fingerprint: string;
  };
}

export interface PairLinkPayload {
  ip: string;
  port: number;
  user: string;
  alias: string;
  os: PairOS;
  fingerprint?: string;
  password: string;
}

export type ReportRowState = 'PASS' | 'FAIL' | 'PLAN' | 'SKIP' | 'INFO' | 'WARN';

export interface ReportRow {
  Stage: string;
  State: ReportRowState;
  Detail: string;
  Remedy?: string;
}

export interface EngineReport {
  SchemaVersion: number;
  Version?: string;
  Role?: string;
  Action: string;
  Machine?: string;
  User?: string;
  Time?: string;
  Executed: boolean;
  Success: boolean;
  Rows?: ReportRow[];
  Backup?: string;
  Meta?: {
    needsAdmin?: boolean;
    field?: string;
    Alias?: string;
    retry?: 'bootstrap' | 'password' | 'all';
    rolledBack?: boolean;
    clipboard?: 'written' | ClipboardFailure;
    clipboardProcess?: string;
    clipboardMessage?: string;
    [key: string]: unknown;
  };
}

export interface HostLastTest {
  time: string;
  success: boolean;
  firstFail?: ReportRow;
}

export interface HostItem {
  version?: number;
  checkedAt?: string;
  refreshing?: boolean;
  testing?: boolean;
  result?: QuickCheckResult;
  report?: Pick<EngineReport, 'Time' | 'Success' | 'Rows'>;
  alias: string;
  ip: string;
  port: number;
  user: string;
  os: HostOS;
  managed: boolean;
  lastTest: HostLastTest | null;
}

export type QuickCheckState =
  | 'idle'
  | 'ok'
  | 'port_open'
  | 'unreachable'
  | 'auth_failed'
  | 'hostkey_changed';

export type HostDisplayStatus = QuickCheckState | 'checking' | 'idle';

export interface QuickCheckResult {
  alias: string;
  mode?: 'pubkey' | 'tcp';
  state: QuickCheckState;
  why?: string;
}

export type TerminalShell = 'auto' | 'pwsh' | 'powershell' | 'gitbash' | 'cmd';

export interface LocalIdentity {
  computer?: string;
  user?: string;
  ips?: string[];
}

export interface LocalPublicKey {
  name: string;
  publicKey: string | null;
}

export interface HostFingerprints {
  version?: number;
  old: string | null;
  new: string | null;
}

export type ClipboardFailure = 'busy' | 'timeout' | 'failed';

export interface ActionAck {
  reason?: ClipboardFailure;
  ok: boolean;
  process?: string;
  message?: string;
}

export type ManagementAction =
  | 'rename'
  | 'edit'
  | 'retrust'
  | 'remove'
  | 'adopt'
  | 'repair';

export interface ActiveModal {
  id: number;
  action: ManagementAction;
  host: HostItem;
}

export type LocalPlatform = 'windows' | 'macos' | 'linux';

export interface LocalIpItem {
  addr: string;
  label: string;
  preferred: boolean;
}

export interface LocalServiceState {
  installed: boolean;
  running: boolean;
  autostart?: boolean;
  port: number;
  managedBy?: 'system-settings';
}

export interface AuthorizedKeyItem {
  comment: string;
  source: 'pair' | 'manual';
  added: string;
  fingerprint: string;
  file: string;
}

export interface LocalInboundStatus {
  platform: LocalPlatform;
  computer: string;
  user: string;
  ips: LocalIpItem[];
  service: LocalServiceState;
  passwordLogin: boolean;
  peers: string[];
  keys: AuthorizedKeyItem[];
}

export interface BackupItem {
  id: string;
  time: string;
  what: string | null;
  format: 1 | 2;
  files: string[];
  restorable: boolean;
}

export type InboundDialogState =
  | { kind: 'service'; enabled: boolean }
  | { kind: 'autostart'; enabled: boolean }
  | { kind: 'password-login'; enabled: boolean }
  | { kind: 'zero-keys' }
  | { kind: 'peers' }
  | { kind: 'port' }
  | { kind: 'add-key' }
  | { kind: 'remove-key'; keyItem: AuthorizedKeyItem };

export type BackupDialogState = BackupItem | null;

export type ViewState =
  | { kind: 'connecting' }
  | { kind: 'list' }
  | { kind: 'detail'; alias: string }
  | { kind: 'in' }
  | { kind: 'backups' }
  | { kind: 'pair' }
  | { kind: 'disconnected'; reason: 'auth' | 'network'; retry: 'waiting' | 'checking' | 'idle' };

export interface AppErrorBanner {
  message: string;
  detail: string;
}

export interface ToastItem {
  id: number;
  message: string;
  error: boolean;
}

export interface ApiErrorEnvelope {
  error?: {
    code?: string;
    message?: string;
    fields?: Record<string, string>;
  };
  Rows?: ReportRow[];
  Meta?: {
    field?: string;
    [key: string]: unknown;
  };
}
