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
    clipboard?: string;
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
  alias: string;
  ip: string;
  port: number;
  user: string;
  os: HostOS;
  managed: boolean;
  lastTest: HostLastTest | null;
}

export type QuickCheckState =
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
  old: string | null;
  new: string | null;
}

export interface ActionAck {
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

export type ViewState =
  | { kind: 'list' }
  | { kind: 'detail'; alias: string }
  | { kind: 'in' }
  | { kind: 'backups' }
  | { kind: 'pair' }
  | { kind: 'disconnected' };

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
