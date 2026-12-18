import type {
  ActionAck,
  ApiErrorEnvelope,
  AuthorizedKeyItem,
  BackupItem,
  BootstrapInfo,
  EngineReport,
  HostFingerprints,
  HostItem,
  LocalIdentity,
  LocalInboundStatus,
  LocalPublicKey,
  ManagementAction,
  PairLinkPayload,
  PairOS,
  ProbeReadyResponse,
  QuickCheckResult,
  TerminalShell,
} from './types';

export class ApiError extends Error {
  readonly status?: number;
  readonly body?: ApiErrorEnvelope;
  readonly disconnected: boolean;

  constructor(
    message: string,
    options: { status?: number; body?: ApiErrorEnvelope; disconnected?: boolean } = {},
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = options.status;
    this.body = options.body;
    this.disconnected = options.disconnected === true;
  }
}

export function extractHashToken(): string | null {
  const raw = location.hash.startsWith('#') ? location.hash.slice(1) : location.hash;
  if (!raw) return null;
  const supplied = new URLSearchParams(raw).get('t');
  if (location.hash) {
    history.replaceState(null, '', location.pathname + location.search);
  }
  return supplied;
}

const tokenKey = 'ssh-easy-link.session-token';

function saveSessionToken(token: string | null): void {
  try {
    // Never restore a previous credential if storing its replacement fails.
    sessionStorage.removeItem(tokenKey);
    if (token) sessionStorage.setItem(tokenKey, token);
  } catch {
    // Storage may be blocked. The launch token still works in memory.
  }
}

export function initialSessionToken(): string | null {
  const supplied = extractHashToken();
  if (supplied !== null) return supplied;
  // A new tab opened by another page may inherit a copy of its sessionStorage.
  const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
  if (navigation?.type !== 'reload' && navigation?.type !== 'back_forward') return null;
  try {
    return sessionStorage.getItem(tokenKey);
  } catch {
    return null;
  }
}

function hostActionPath(
  alias: string,
  action: ManagementAction | 'test' | 'fingerprint' | 'terminal',
): string {
  return `/api/hosts/${encodeURIComponent(alias)}/${action}`;
}

export interface ApiClient {
  setToken(next: string | null): void;
  isTokenBad(): boolean;
  session(action: 'open' | 'heartbeat' | 'close'): Promise<unknown>;
  sendCloseKeepalive(): void;
  startWatch(onHosts: () => void): void;
  stopWatch(): void;
  isWatching(): boolean;
  getIdentity(): Promise<LocalIdentity>;
  getShell(): Promise<{ shell: TerminalShell; supported: boolean }>;
  saveShell(shell: TerminalShell): Promise<{ shell: TerminalShell }>;
  getHosts(): Promise<{ hosts: HostItem[]; revision: number }>;
  getPublicKey(): Promise<LocalPublicKey>;
  quickCheck(missingOnly: boolean): Promise<{ results: QuickCheckResult[] }>;
  testHost(alias: string): Promise<EngineReport>;
  getFingerprint(alias: string): Promise<HostFingerprints>;
  openTerminal(alias: string): Promise<ActionAck>;
  openFolder(): Promise<ActionAck>;
  writeClipboard(text: string): Promise<ActionAck>;
  writeBootstrapClipboard(os: PairOS, port: number): Promise<ActionAck>;
  getBootstrap(os: PairOS, port: number, signal?: AbortSignal): Promise<BootstrapInfo>;
  probeReady(
    ip: string,
    port: number,
    signal?: AbortSignal,
    user?: string,
  ): Promise<ProbeReadyResponse>;
  pairLink(payload: PairLinkPayload, signal?: AbortSignal): Promise<EngineReport>;
  pairCancel(): Promise<{ cancelled: boolean }>;
  changeHost(
    alias: string,
    action: ManagementAction,
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<EngineReport>;
  getLocal(signal?: AbortSignal): Promise<LocalInboundStatus>;
  checkLocal(signal?: AbortSignal): Promise<EngineReport>;
  openSystemSettings(): Promise<ActionAck>;
  setLocalService(enabled: boolean, apply: boolean, signal?: AbortSignal): Promise<EngineReport>;
  setLocalAutostart(enabled: boolean, apply: boolean, signal?: AbortSignal): Promise<EngineReport>;
  setLocalPasswordLogin(
    enabled: boolean,
    apply: boolean,
    signal?: AbortSignal,
  ): Promise<EngineReport>;
  setLocalPeers(peers: string[], apply: boolean, signal?: AbortSignal): Promise<EngineReport>;
  setLocalPort(port: number, apply: boolean, signal?: AbortSignal): Promise<EngineReport>;
  addLocalKey(publicKey: string, apply: boolean, signal?: AbortSignal): Promise<EngineReport>;
  removeLocalKey(
    fingerprint: AuthorizedKeyItem['fingerprint'],
    apply: boolean,
    signal?: AbortSignal,
  ): Promise<EngineReport>;
  getBackups(signal?: AbortSignal): Promise<{ backups: BackupItem[] }>;
  restoreBackup(id: string, apply: boolean, signal?: AbortSignal): Promise<EngineReport>;
}

export function createApiClient(
  initialToken: string | null,
  onDisconnect: (reason: 'auth' | 'network') => void,
): ApiClient {
  let sessionId = crypto.randomUUID();
  let token: string | null = null;
  let generation = 0;
  let watchController: AbortController | null = null;

  function invalidateRequests(): void {
    stopWatch();
    generation++;
  }

  function setToken(next: string | null): void {
    invalidateRequests();
    token = next && /^[A-Za-z0-9_-]+$/.test(next) ? next : null;
    saveSessionToken(token);
  }
  setToken(initialToken);

  function disconnect(reason: 'auth' | 'network'): void {
    if (reason === 'auth') setToken(null);
    else invalidateRequests();
    onDisconnect(reason);
  }

  function checkCurrent(version: number): void {
    if (version !== generation) throw new ApiError('会话已切换。', { disconnected: true });
  }

  async function request<T>(
    path: string,
    {
      method = 'GET',
      body,
      signal,
    }: { method?: 'GET' | 'POST' | 'DELETE'; body?: unknown; signal?: AbortSignal } = {},
  ): Promise<T> {
    if (!token) throw new ApiError('页面授权已失效。', { disconnected: true });
    const version = generation;
    let response: Response;
    try {
      const headers: Record<string, string> = { 'X-Token': token };
      if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
      }
      response = await fetch(path, {
        method,
        cache: 'no-store',
        headers,
        signal,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        throw error;
      }
      checkCurrent(version);
      disconnect('network');
      throw new ApiError('暂时无法连接本机服务。', { disconnected: true });
    }

    if (!response.ok) {
      const errBody: ApiErrorEnvelope | null = await response.json().catch(err => {
        if (err instanceof DOMException && err.name === 'AbortError') {
          throw err;
        }
        return null;
      });
      checkCurrent(version);
      if (response.status === 403 && errBody?.error?.code === 'BAD_TOKEN') {
        disconnect('auth');
        throw new ApiError(errBody.error.message || '令牌无效。', {
          status: 403,
          body: errBody,
          disconnected: true,
        });
      }
      throw new ApiError(
        errBody?.error?.message || `操作失败（${response.status}）`,
        { status: response.status, body: errBody ?? undefined },
      );
    }

    const data: T | null = await response.json().catch(err => {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw err;
      }
      return null;
    });
    checkCurrent(version);
    if (!data) {
      throw new ApiError('本机服务没有返回有效结果。');
    }
    return data;
  }

  function post<T>(path: string, body: unknown = {}, signal?: AbortSignal): Promise<T> {
    return request<T>(path, { method: 'POST', body, signal });
  }

  function stopWatch(): void {
    const current = watchController;
    watchController = null;
    current?.abort();
  }

  let onHosts: () => void;
  function startWatch(listener = onHosts): void {
    onHosts = listener;
    stopWatch();
    if (!token) return;
    const watchToken = token;
    const controller = new AbortController();
    watchController = controller;
    void (async () => {
      try {
        const response = await fetch(
          `/api/session/watch?id=${encodeURIComponent(sessionId)}`,
          {
            headers: { 'X-Token': watchToken },
            cache: 'no-store',
            signal: controller.signal,
          },
        );
        if (response.status === 403) {
          const body: ApiErrorEnvelope | null = await response.json().catch(() => null);
          if (!controller.signal.aborted && body?.error?.code === 'BAD_TOKEN') {
            disconnect('auth');
            return;
          }
        }
        if (!response.ok || !response.body) {
          await response.body?.cancel().catch(() => {});
          throw new Error('watch_closed');
        }
        const reader = response.body.getReader();
        try {
          const decoder = new TextDecoder();
          let pending = '';
          while (!controller.signal.aborted) {
            const chunk = await reader.read();
            if (chunk.done) break;
            pending += decoder.decode(chunk.value, { stream: true });
            const lines = pending.split('\n');
            pending = lines.pop() ?? '';
            if ((lines.includes('hosts') || lines.includes('connected')) && !controller.signal.aborted) listener();
          }
        } finally {
          reader.releaseLock();
        }
        if (!controller.signal.aborted) {
          disconnect('network');
        }
      } catch {
        if (!controller.signal.aborted) {
          disconnect('network');
        }
      } finally {
        if (watchController === controller) {
          watchController = null;
        }
      }
    })();
  }

  return {
    setToken,
    isTokenBad: () => !token,
    session: action => post('/api/session', { id: sessionId, action },
      action === 'open' ? AbortSignal.timeout(5_000) : undefined),
    sendCloseKeepalive: () => {
      invalidateRequests();
      if (!token) return;
      // A delayed close must not terminate the session restored by pageshow.
      const id = sessionId;
      sessionId = crypto.randomUUID();
      void fetch('/api/session', {
        method: 'POST',
        keepalive: true,
        headers: {
          'X-Token': token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ id, action: 'close' }),
      }).catch(() => {});
    },
    startWatch,
    stopWatch: invalidateRequests,
    isWatching: () => watchController !== null && !watchController.signal.aborted,
    getIdentity: () => request<LocalIdentity>('/api/me'),
    getShell: () => request<{ shell: TerminalShell; supported: boolean }>('/api/me/shell'),
    saveShell: shell => post<{ shell: TerminalShell }>('/api/me/shell', { shell, apply: true }),
    getHosts: () => request<{ hosts: HostItem[]; revision: number }>('/api/hosts?status=1'),
    getPublicKey: () => request<LocalPublicKey>('/api/me/key'),
    quickCheck: missingOnly => post<{ results: QuickCheckResult[] }>('/api/hosts/quick-check', missingOnly ? { missingOnly } : {}),
    testHost: alias => post<EngineReport>(hostActionPath(alias, 'test')),
    getFingerprint: alias => request<HostFingerprints>(hostActionPath(alias, 'fingerprint')),
    openTerminal: alias => post<ActionAck>(hostActionPath(alias, 'terminal')),
    openFolder: () => post<ActionAck>('/api/me/folder'),
    writeClipboard: text => post<ActionAck>('/api/clipboard', { text, purpose: 'final' }),
    writeBootstrapClipboard: (os, port) =>
      post<ActionAck>('/api/clipboard', { purpose: 'bootstrap', os, port }),
    getBootstrap: (os, port, signal) =>
      request<BootstrapInfo>(
        `/api/pair/bootstrap?os=${encodeURIComponent(os)}&port=${encodeURIComponent(String(port))}`,
        { signal },
      ),
    probeReady: (ip, port, signal, user) => {
      const trimmedUser = user?.trim() ?? '';
      const userQuery = trimmedUser ? `&user=${encodeURIComponent(trimmedUser)}` : '';
      return request<ProbeReadyResponse>(
        `/api/pair/ready?ip=${encodeURIComponent(ip)}&port=${encodeURIComponent(String(port))}${userQuery}`,
        { signal },
      );
    },
    pairLink: (payload, signal) => post<EngineReport>('/api/pair/link', payload, signal),
    pairCancel: () => post<{ cancelled: boolean }>('/api/pair/cancel', {}),
    changeHost: (alias, action, body, signal) =>
      post<EngineReport>(hostActionPath(alias, action), body, signal),
    getLocal: signal => request<LocalInboundStatus>('/api/local', { signal }),
    checkLocal: signal => post<EngineReport>('/api/local/check', {}, signal),
    openSystemSettings: () => post<ActionAck>('/api/local/system-settings', {}),
    setLocalService: (enabled, apply, signal) =>
      post<EngineReport>('/api/local/service', { enabled, apply }, signal),
    setLocalAutostart: (enabled, apply, signal) =>
      post<EngineReport>('/api/local/autostart', { enabled, apply }, signal),
    setLocalPasswordLogin: (enabled, apply, signal) =>
      post<EngineReport>('/api/local/password-login', { enabled, apply }, signal),
    setLocalPeers: (peers, apply, signal) =>
      post<EngineReport>('/api/local/peers', { peers, apply }, signal),
    setLocalPort: (port, apply, signal) =>
      post<EngineReport>('/api/local/port', { port, apply }, signal),
    addLocalKey: (publicKey, apply, signal) =>
      post<EngineReport>('/api/local/keys', { publicKey, apply }, signal),
    removeLocalKey: (fingerprint, apply, signal) =>
      request<EngineReport>(`/api/local/keys/${encodeURIComponent(fingerprint)}`, {
        method: 'DELETE',
        body: { apply },
        signal,
      }),
    getBackups: signal => request<{ backups: BackupItem[] }>('/api/backups', { signal }),
    restoreBackup: (id, apply, signal) =>
      post<EngineReport>(`/api/backups/${encodeURIComponent(id)}/restore`, { apply }, signal),
  };
}
