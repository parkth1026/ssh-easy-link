import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MutableRefObject,
  type ReactNode,
} from 'react';
import { ApiError, type ApiClient } from './api';
import type { CheckItemRow } from './checks';
import { ChecksList } from './HostDetailView';
import { Icon } from './icons';
import { InboundDialog } from './InboundDialog';
import type {
  AppErrorBanner,
  AuthorizedKeyItem,
  EngineReport,
  InboundDialogState,
  LocalInboundStatus,
  LocalIpItem,
  ReportRow,
} from './types';

interface ActiveInboundDialog {
  id: number;
  state: InboundDialogState;
}

const LOCAL_CHECK_STAGES: readonly {
  stage: string;
  passLabel: string;
  failLabel: string;
}[] = [
  { stage: 'SSH 服务', passLabel: 'SSH 服务运行中', failLabel: 'SSH 服务异常' },
  { stage: '端口监听', passLabel: '本机端口监听正常', failLabel: '本机端口未监听' },
  { stage: '防火墙规则', passLabel: '防火墙放行规则', failLabel: '防火墙放行规则' },
  { stage: '钥匙文件权限', passLabel: '钥匙文件权限正常', failLabel: '钥匙文件权限异常' },
];

function mapLocalCheckRows(rows: ReportRow[] | undefined): CheckItemRow[] {
  return LOCAL_CHECK_STAGES.map(spec => {
    const matched = rows?.find(row => row.Stage === spec.stage);
    const pass = matched?.State === 'PASS';
    return {
      state: pass ? 'pass' : 'fail',
      label: pass ? spec.passLabel : spec.failLabel,
      detail: matched?.Detail ?? '',
    };
  });
}

function selectPreferredIpAddr(ips: LocalIpItem[], current: string): string {
  if (current && ips.some(item => item.addr === current)) {
    return current;
  }
  const preferred = ips.find(item => item.preferred);
  return preferred?.addr ?? ips[0]?.addr ?? '';
}

function buildSshCommand(user: string, ip: string, port: number): string {
  const target = ip ? `${user}@${ip}` : user;
  return port !== 22 ? `ssh -p ${port} ${target}` : `ssh ${target}`;
}

function InboundHeader({
  computer,
  showAdminHint,
}: {
  computer: string;
  showAdminHint: boolean;
}) {
  return (
    <div className="ph">
      <div>
        <h1>别人连我</h1>
        <div className="dir-chip">
          <span className="node target">
            <Icon name="server" />
            别的电脑
          </span>
          <span className="arr">──▶</span>
          <span className="node">
            <Icon name="laptop" />
            {computer ? `这台电脑（${computer}）` : '这台电脑'}
          </span>
        </div>
      </div>
      {showAdminHint && (
        <div className="acts in-ph-hint">
          <Icon name="shield" className="i shield-inline" /> 需管理员
        </div>
      )}
    </div>
  );
}

function ConnectionCommandRow({
  user,
  port,
  ips,
  selectedIp,
  copied,
  onSelectIp,
  onCopy,
}: {
  user: string;
  port: number;
  ips: LocalIpItem[];
  selectedIp: string;
  copied: boolean;
  onSelectIp: (addr: string) => void;
  onCopy: (cmd: string) => void;
}) {
  const command = buildSshCommand(user, selectedIp, port);
  return (
    <div className="row">
      <div className="grow">
        <div className="t">告诉对方这台电脑的信息</div>
        <div className="code in-code-top">
          <span>{command}</span>
          <button
            type="button"
            className={`btn sm${copied ? ' done' : ''}`}
            onClick={() => onCopy(command)}
          >
            <Icon name={copied ? 'check' : 'copy'} />
            {copied ? '已复制' : '复制'}
          </button>
        </div>
        {ips.length > 0 && (
          <div className="ip-pick">
            <small>本机地址：</small>
            <select
              aria-label="选择本机地址"
              value={selectedIp}
              onChange={event => onSelectIp(event.target.value)}
            >
              {ips.map(ip => (
                <option key={ip.addr} value={ip.addr}>
                  {`${ip.addr}（${ip.label}）`}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>
    </div>
  );
}

function MacInboundSection({
  local,
  selectedIp,
  copied,
  onSelectIp,
  onCopy,
  onOpenSystemSettings,
}: {
  local: LocalInboundStatus;
  selectedIp: string;
  copied: boolean;
  onSelectIp: (addr: string) => void;
  onCopy: (cmd: string) => void;
  onOpenSystemSettings: () => void;
}) {
  const running = local.service.running;
  return (
    <>
      <div className="banner info">
        <Icon name="info" />
        <div>
          <b>Mac 需在「系统设置」里开启远程登录</b>
          <div className="acts">
            <button type="button" className="btn sm" onClick={onOpenSystemSettings}>
              打开「系统设置 → 共享」
            </button>
          </div>
        </div>
      </div>
      <div className="card">
        <div className="row">
          <div className="grow">
            <div className="t">远程登录</div>
            <div className="d">打开后这里自动刷新。</div>
          </div>
          <span className={`pill ${running ? 'ok' : 'idle'}`}>
            {running ? '已开启' : '未开启'}
          </span>
        </div>
        {running && (
          <ConnectionCommandRow
            user={local.user}
            port={local.service.port}
            ips={local.ips}
            selectedIp={selectedIp}
            copied={copied}
            onSelectIp={onSelectIp}
            onCopy={onCopy}
          />
        )}
      </div>
    </>
  );
}

function LocalCheckPanel({
  report,
  onCollapse,
  onOpenDialog,
}: {
  report: EngineReport;
  onCollapse: () => void;
  onOpenDialog: (next: InboundDialogState) => void;
}) {
  const rows = mapLocalCheckRows(report.Rows);
  const serviceFailed = report.Rows?.some(
    row => row.Stage === 'SSH 服务' && row.State === 'FAIL',
  );
  const firewallFailed = report.Rows?.some(
    row => row.Stage === '防火墙规则' && row.State === 'FAIL',
  );

  return (
    <div className="in-check-panel">
      <ChecksList checks={rows} />
      <div className="in-check-acts">
        <button type="button" className="btn sm" onClick={onCollapse}>
          收起
        </button>
        {serviceFailed && (
          <button
            type="button"
            className="btn sm pri"
            onClick={() => onOpenDialog({ kind: 'service', enabled: true })}
          >
            <Icon name="shield" className="i shield" />
            打开 SSH 服务
          </button>
        )}
        {firewallFailed && (
          <button
            type="button"
            className="btn sm pri"
            onClick={() => onOpenDialog({ kind: 'peers' })}
          >
            <Icon name="shield" className="i shield" />
            修复防火墙规则
          </button>
        )}
      </div>
    </div>
  );
}

function InboundActiveSections({
  local,
  selectedIp,
  copied,
  checkingLocal,
  checkReport,
  onSelectIp,
  onCopy,
  onRunCheck,
  onCollapseCheck,
  onOpenDialog,
}: {
  local: LocalInboundStatus;
  selectedIp: string;
  copied: boolean;
  checkingLocal: boolean;
  checkReport: EngineReport | null;
  onSelectIp: (addr: string) => void;
  onCopy: (cmd: string) => void;
  onRunCheck: () => void;
  onCollapseCheck: () => void;
  onOpenDialog: (next: InboundDialogState) => void;
}) {
  const shieldIcon = <Icon name="shield" className="i shield-inline" />;
  const peersSummary =
    local.peers.length === 0 ? '同网络任何电脑' : `仅允许 ${local.peers.join(', ')}`;

  return (
    <>
      <div className="card">
        <div className="row in-master-row">
          <span className="os in-master-os">
            <Icon name="in" />
          </span>
          <div className="grow">
            <div className="t in-master-title">
              允许别的电脑连本机 {shieldIcon}
            </div>
            <div className="d">{`SSH 运行中 · 端口 ${local.service.port}`}</div>
          </div>
          <label className="in-switch-label">
            <span className="sr">允许别人连本机</span>
            <input
              className="sw"
              type="checkbox"
              role="switch"
              checked={true}
              onChange={() => onOpenDialog({ kind: 'service', enabled: false })}
            />
          </label>
        </div>

        <ConnectionCommandRow
          user={local.user}
          port={local.service.port}
          ips={local.ips}
          selectedIp={selectedIp}
          copied={copied}
          onSelectIp={onSelectIp}
          onCopy={onCopy}
        />

        <div className="row">
          <div className="grow">
            <div className="t">别人说连不上？</div>
            <div className="d">一键检查服务、端口、防火墙与钥匙权限。</div>
          </div>
          <button
            type="button"
            className="btn sm"
            disabled={checkingLocal}
            onClick={onRunCheck}
          >
            <Icon name="pulse" />
            {checkReport ? '重新检查' : '检查本机'}
          </button>
        </div>

        {checkReport && (
          <LocalCheckPanel
            report={checkReport}
            onCollapse={onCollapseCheck}
            onOpenDialog={onOpenDialog}
          />
        )}
      </div>

      <h2 className="sec">{`能免密连进来的电脑（${local.keys.length}）`}</h2>
      <div className="card">
        {local.keys.map((keyItem: AuthorizedKeyItem) => (
          <div className="row" key={keyItem.fingerprint}>
            <span className="os">
              <Icon name="key" />
            </span>
            <div className="grow">
              <div className="t">
                <span className="trunc">{keyItem.comment}</span>
              </div>
              <div className="d">
                {`${keyItem.source === 'pair' ? '本程序配对' : '手动添加'} · ${keyItem.added} · `}
                <span className="v">{keyItem.fingerprint}</span>
              </div>
            </div>
            <button
              type="button"
              className="btn sm ghost danger"
              aria-label={`删除 ${keyItem.comment} 的钥匙`}
              title="删除钥匙（需管理员）"
              onClick={() => onOpenDialog({ kind: 'remove-key', keyItem })}
            >
              <Icon name="trash" />
            </button>
          </div>
        ))}
        <div className="row">
          <div className="grow d">配对时会自动加入。</div>
          <button
            type="button"
            className="btn sm"
            onClick={() => onOpenDialog({ kind: 'add-key' })}
          >
            <Icon name="plus" />
            添加钥匙
          </button>
        </div>
      </div>

      <h2 className="sec">安全</h2>
      <div className="card">
        <div className="row">
          <div className="grow">
            <div className="t">
              允许密码登录 {shieldIcon}
            </div>
            <div className="d">关掉后仅上面列出的电脑可免密登录。</div>
          </div>
          <input
            className="sw"
            type="checkbox"
            role="switch"
            aria-label="允许密码登录"
            checked={local.passwordLogin}
            onChange={() => {
              if (local.passwordLogin && local.keys.length === 0) {
                onOpenDialog({ kind: 'zero-keys' });
              } else {
                onOpenDialog({ kind: 'password-login', enabled: !local.passwordLogin });
              }
            }}
          />
        </div>
        <div className="row">
          <div className="grow">
            <div className="t">
              允许哪些电脑连 {shieldIcon}
            </div>
            <div className="d">{peersSummary}</div>
          </div>
          <button
            type="button"
            className="btn sm ghost"
            onClick={() => onOpenDialog({ kind: 'peers' })}
          >
            <Icon name="edit" />
            修改
          </button>
        </div>
      </div>

      <h2 className="sec">高级</h2>
      <div className="card">
        <div className="row">
          <div className="grow">
            <div className="t">
              开机自动启动 {shieldIcon}
            </div>
            <div className="d">重启后仍可被连接。</div>
          </div>
          <input
            className="sw"
            type="checkbox"
            role="switch"
            aria-label="开机自动启动"
            checked={Boolean(local.service.autostart)}
            onChange={() =>
              onOpenDialog({
                kind: 'autostart',
                enabled: !local.service.autostart,
              })
            }
          />
        </div>
        <div className="row">
          <div className="grow">
            <div className="t">
              端口 {shieldIcon}
            </div>
          </div>
          <span className="v">{local.service.port}</span>
          <button
            type="button"
            className="btn sm ghost"
            onClick={() => onOpenDialog({ kind: 'port' })}
          >
            <Icon name="edit" />
            修改
          </button>
        </div>
      </div>
    </>
  );
}

function InboundMainBody({
  local,
  loading,
  isMacManaged,
  resolvedIp,
  copied,
  checkingLocal,
  checkReport,
  onSelectIp,
  onCopy,
  onOpenSystemSettings,
  onRunCheck,
  onCollapseCheck,
  onOpenDialog,
}: {
  local: LocalInboundStatus | null;
  loading: boolean;
  isMacManaged: boolean;
  resolvedIp: string;
  copied: boolean;
  checkingLocal: boolean;
  checkReport: EngineReport | null;
  onSelectIp: (addr: string) => void;
  onCopy: (cmd: string) => void;
  onOpenSystemSettings: () => void;
  onRunCheck: () => void;
  onCollapseCheck: () => void;
  onOpenDialog: (next: InboundDialogState) => void;
}) {
  if (!local) {
    if (!loading) return null;
    return (
      <div className="card empty">
        <p>正在读取本机 SSH 状态……</p>
      </div>
    );
  }
  if (isMacManaged) {
    return (
      <MacInboundSection
        local={local}
        selectedIp={resolvedIp}
        copied={copied}
        onSelectIp={onSelectIp}
        onCopy={onCopy}
        onOpenSystemSettings={onOpenSystemSettings}
      />
    );
  }
  if (!local.service.running) {
    return (
      <div className="card empty">
        <div className="os">
          <Icon name="in" />
        </div>
        <h2>SSH 服务未开启</h2>
        <p>开启后，同网络电脑可连到本机（需管理员权限）。</p>
        <button
          type="button"
          className="btn pri lg"
          onClick={() => onOpenDialog({ kind: 'service', enabled: true })}
        >
          <Icon name="shield" className="i shield" />
          打开 SSH 服务
        </button>
      </div>
    );
  }
  return (
    <InboundActiveSections
      local={local}
      selectedIp={resolvedIp}
      copied={copied}
      checkingLocal={checkingLocal}
      checkReport={checkReport}
      onSelectIp={onSelectIp}
      onCopy={onCopy}
      onRunCheck={onRunCheck}
      onCollapseCheck={onCollapseCheck}
      onOpenDialog={onOpenDialog}
    />
  );
}

function useLocalInboundLoader(
  apiClient: ApiClient,
  activeDialogRef: MutableRefObject<ActiveInboundDialog | null>,
  onError: (error: unknown) => void,
) {
  const [local, setLocal] = useState<LocalInboundStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedIpAddr, setSelectedIpAddr] = useState('');
  const loadGenRef = useRef(0);
  const mountedRef = useRef(true);
  const silentAbortRef = useRef<AbortController | null>(null);

  const refreshLocal = useCallback(
    async (silent = false) => {
      silentAbortRef.current?.abort();
      const controller = new AbortController();
      if (silent) {
        silentAbortRef.current = controller;
      } else {
        silentAbortRef.current = null;
      }
      const gen = ++loadGenRef.current;
      if (!silent) setLoading(true);
      try {
        const fetched = await apiClient.getLocal(controller.signal);
        if (!mountedRef.current || controller.signal.aborted || gen !== loadGenRef.current) {
          return;
        }
        setLocal(prev =>
          silent && prev && JSON.stringify(prev) === JSON.stringify(fetched) ? prev : fetched,
        );
        setSelectedIpAddr(prev => selectPreferredIpAddr(fetched.ips, prev));
      } catch (error) {
        if (!mountedRef.current || controller.signal.aborted || gen !== loadGenRef.current) {
          return;
        }
        if (error instanceof DOMException && error.name === 'AbortError') return;
        if (silent && error instanceof ApiError && !error.disconnected) return;
        onError(error);
      } finally {
        if (silentAbortRef.current === controller) {
          silentAbortRef.current = null;
        }
        if (mountedRef.current && gen === loadGenRef.current) {
          setLoading(false);
        }
      }
    },
    [apiClient, onError],
  );

  useEffect(() => {
    mountedRef.current = true;
    void refreshLocal(false);

    const onWindowFocus = () => {
      if (activeDialogRef.current !== null) return;
      void refreshLocal(true);
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible' && activeDialogRef.current === null) {
        void refreshLocal(true);
      }
    };

    window.addEventListener('focus', onWindowFocus);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      mountedRef.current = false;
      silentAbortRef.current?.abort();
      silentAbortRef.current = null;
      window.removeEventListener('focus', onWindowFocus);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [activeDialogRef, refreshLocal]);

  return { local, loading, selectedIpAddr, setSelectedIpAddr, mountedRef, refreshLocal };
}

export function InboundView({
  apiClient,
  fallbackComputer,
  copiedKey,
  errorBanner,
  onCopyText,
  onReportBanner,
  onNotify,
  onError,
}: {
  apiClient: ApiClient;
  fallbackComputer?: string;
  copiedKey: string;
  errorBanner: ReactNode;
  onCopyText: (text: string, key: string) => void;
  onReportBanner: (banner: AppErrorBanner | null) => void;
  onNotify: (message: string, options?: { error?: boolean }) => void;
  onError: (error: unknown) => void;
}) {
  const [checkingLocal, setCheckingLocal] = useState(false);
  const [checkReport, setCheckReport] = useState<EngineReport | null>(null);
  const [activeDialog, setActiveDialog] = useState<ActiveInboundDialog | null>(null);
  const activeDialogRef = useRef<ActiveInboundDialog | null>(null);
  const dialogIdRef = useRef(0);

  const { local, loading, selectedIpAddr, setSelectedIpAddr, mountedRef, refreshLocal } =
    useLocalInboundLoader(apiClient, activeDialogRef, onError);

  const updateActiveDialog = useCallback((next: ActiveInboundDialog | null) => {
    activeDialogRef.current = next;
    setActiveDialog(next);
  }, []);

  const openDialog = useCallback(
    (state: InboundDialogState) => {
      updateActiveDialog({ id: ++dialogIdRef.current, state });
    },
    [updateActiveDialog],
  );

  const closeDialog = useCallback(() => {
    updateActiveDialog(null);
  }, [updateActiveDialog]);

  const handleTransitionZeroKeys = useCallback(() => {
    openDialog({ kind: 'zero-keys' });
  }, [openDialog]);

  async function handleOpenSystemSettings() {
    try {
      const ack = await apiClient.openSystemSettings();
      if (!ack.ok) {
        throw new Error(ack.message ?? '无法打开系统设置。');
      }
    } catch (error) {
      onError(error);
    }
  }

  async function handleRunLocalCheck() {
    if (checkingLocal) return;
    setCheckingLocal(true);
    try {
      const report = await apiClient.checkLocal();
      if (!mountedRef.current) return;
      setCheckReport(report);
    } catch (error) {
      if (mountedRef.current) {
        onError(error);
      }
    } finally {
      if (mountedRef.current) {
        setCheckingLocal(false);
      }
    }
  }

  const isMacManaged =
    local?.platform === 'macos' || local?.service.managedBy === 'system-settings';
  const resolvedIp = local ? selectPreferredIpAddr(local.ips, selectedIpAddr) : '';
  const currentCommand = local
    ? buildSshCommand(local.user, resolvedIp, local.service.port)
    : '';
  const copyKey = currentCommand ? `inbound:${currentCommand}` : '';

  return (
    <>
      <InboundHeader
        computer={local?.computer ?? fallbackComputer ?? ''}
        showAdminHint={Boolean(local && !isMacManaged)}
      />
      {errorBanner}

      <InboundMainBody
        local={local}
        loading={loading}
        isMacManaged={isMacManaged}
        resolvedIp={resolvedIp}
        copied={Boolean(copyKey && copiedKey === copyKey)}
        checkingLocal={checkingLocal}
        checkReport={checkReport}
        onSelectIp={setSelectedIpAddr}
        onCopy={cmd => onCopyText(cmd, `inbound:${cmd}`)}
        onOpenSystemSettings={() => void handleOpenSystemSettings()}
        onRunCheck={() => void handleRunLocalCheck()}
        onCollapseCheck={() => setCheckReport(null)}
        onOpenDialog={state => {
          onReportBanner(null);
          openDialog(state);
        }}
      />

      {activeDialog && local && (
        <InboundDialog
          key={activeDialog.id}
          dialogState={activeDialog.state}
          local={local}
          apiClient={apiClient}
          onTransitionZeroKeys={handleTransitionZeroKeys}
          onClose={closeDialog}
          onApplied={async () => {
            onReportBanner(null);
            setCheckReport(null);
            await refreshLocal(true);
          }}
          onReportFailure={onReportBanner}
          onNotify={onNotify}
          onError={onError}
        />
      )}
    </>
  );
}
