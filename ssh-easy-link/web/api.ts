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

function hostActionPath(
  alias: string,
  action: ManagementAction | 'test' | 'fingerprint' | 'terminal',
): string {
  return `/api/hosts/${encodeURIComponent(alias)}/${action}`;
}

export interface ApiClient {
  setToken(next: string | null): void;
  isTokenBad(): boolean;
  resetTokenBad(): void;
  session(action: 'open' | 'heartbeat' | 'close'): Promise<unknown>;
  sendCloseKeepalive(): void;
  startWatch(): void;
  stopWatch(): void;
  isWatching(): boolean;
  getIdentity(): Promise<LocalIdentity>;
  getHosts(): Promise<{ hosts: HostItem[] }>;
  getPublicKey(): Promise<LocalPublicKey>;
  quickCheck(): Promise<{ results: QuickCheckResult[] }>;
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
  onDisconnect: () => void,
): ApiClient {
  const sessionId = crypto.randomUUID();
  let token = initialToken;
  let tokenBad = false;
  let watchController: AbortController | null = null;

  async function request<T>(
    path: string,
    {
      method = 'GET',
      body,
      signal,
    }: { method?: 'GET' | 'POST' | 'DELETE'; body?: unknown; signal?: AbortSignal } = {},
  ): Promise<T> {
    let response: Response;
    try {
      const headers: Record<string, string> = { 'X-Token': token ?? '' };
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
      onDisconnect();
      throw new ApiError('本机服务已退出。', { disconnected: true });
    }

    if (!response.ok) {
      const errBody: ApiErrorEnvelope | null = await response.json().catch(err => {
        if (err instanceof DOMException && err.name === 'AbortError') {
          throw err;
        }
        return null;
      });
      if (response.status === 403 && errBody?.error?.code === 'BAD_TOKEN') {
        tokenBad = true;
        onDisconnect();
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

  function startWatch(): void {
    stopWatch();
    const controller = new AbortController();
    watchController = controller;
    void (async () => {
      try {
        const response = await fetch(
          `/api/session/watch?id=${encodeURIComponent(sessionId)}`,
          {
            headers: { 'X-Token': token ?? '' },
            cache: 'no-store',
            signal: controller.signal,
          },
        );
        if (!response.ok || !response.body) {
          await response.body?.cancel().catch(() => {});
          throw new Error('watch_closed');
        }
        const reader = response.body.getReader();
        try {
          while (!(await reader.read()).done) {}
        } finally {
          reader.releaseLock();
        }
        if (!controller.signal.aborted) {
          onDisconnect();
        }
      } catch {
        if (!controller.signal.aborted) {
          onDisconnect();
        }
      } finally {
        if (watchController === controller) {
          watchController = null;
        }
      }
    })();
  }

  return {
    setToken: next => {
      token = next;
    },
    isTokenBad: () => tokenBad,
    resetTokenBad: () => {
      tokenBad = false;
    },
    session: action => post('/api/session', { id: sessionId, action }),
    sendCloseKeepalive: () => {
      stopWatch();
      if (!token || tokenBad) return;
      void fetch('/api/session', {
        method: 'POST',
        keepalive: true,
        headers: {
          'X-Token': token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ id: sessionId, action: 'close' }),
      }).catch(() => {});
    },
    startWatch,
    stopWatch,
    isWatching: () => watchController !== null && !watchController.signal.aborted,
    getIdentity: () => request<LocalIdentity>('/api/me'),
    getHosts: () => request<{ hosts: HostItem[] }>('/api/hosts'),
    getPublicKey: () => request<LocalPublicKey>('/api/me/key'),
    quickCheck: () => post<{ results: QuickCheckResult[] }>('/api/hosts/quick-check'),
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
