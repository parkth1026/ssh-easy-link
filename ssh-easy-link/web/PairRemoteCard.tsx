import { useEffect, useState } from 'react';
import { ApiError, type ApiClient } from './api';
import { getOsMeta, Icon, OsBadge } from './icons';
import { formatBusyClipboardMessage } from './pairHelpers';
import { ManualCopyFallback } from './PairStageViews';
import type { BootstrapInfo, PairOS } from './types';

export type PairProbeMode = 'idle' | 'waiting' | 'no_port' | 'ready';

const PAIR_OS_OPTIONS: readonly PairOS[] = ['windows', 'macos', 'linux'];

const SAMPLE_OUTPUT: Record<PairOS, { ip: string; user: string }> = {
  windows: { ip: '192.168.1.220', user: 'Administrator' },
  linux: { ip: '192.168.1.220', user: 'ubuntu' },
  macos: { ip: '192.168.1.220', user: 'design' },
};

function RemoteHeaderPill({ probeMode }: { probeMode: PairProbeMode }) {
  if (probeMode === 'waiting') {
    return (
      <span className="pill warn has-spin">
        <progress className="spin" aria-label="等待中" />
        检测中
      </span>
    );
  }
  if (probeMode === 'no_port') {
    return <span className="pill bad">未就绪</span>;
  }
  if (probeMode === 'ready') {
    return <span className="pill ok">已就绪</span>;
  }
  return <span className="pill accent">去这台操作</span>;
}

function RemoteFlowStrip({ targetOs }: { targetOs: PairOS }) {
  if (targetOs === 'macos') {
    return (
      <div className="flow-strip">
        <div className="flow-step">
          <span className="n">1</span>
          <b>打开系统设置</b>
          <small>通用 → 共享</small>
        </div>
        <span className="flow-arr">→</span>
        <div className="flow-step">
          <span className="n">2</span>
          <b>开「远程登录」</b>
          <small>点 ⓘ 选所有用户</small>
        </div>
        <span className="flow-arr">→</span>
        <div className="flow-step">
          <span className="n">3</span>
          <b>抄回填表</b>
          <small>记下 A 和 B</small>
        </div>
      </div>
    );
  }

  return (
    <div className="flow-strip">
      <div className="flow-step">
        <span className="n">1</span>
        <b>点下面复制</b>
        <small>复制这行命令</small>
      </div>
      <span className="flow-arr">→</span>
      <div className="flow-step">
        <span className="n">2</span>
        <b>去对方粘贴</b>
        <small>
          {targetOs === 'windows' ? (
            <>
              管理员终端 <kbd>Ctrl+V</kbd>
            </>
          ) : (
            <>
              终端 <kbd>Ctrl+Shift+V</kbd>
            </>
          )}
        </small>
      </div>
      <span className="flow-arr">→</span>
      <div className="flow-step">
        <span className="n">3</span>
        <b>回车抄回</b>
        <small>记下绿字 A / B</small>
      </div>
    </div>
  );
}

function RemoteFooterNote({
  probeMode,
  targetEndpoint,
}: {
  probeMode: PairProbeMode;
  targetEndpoint: string;
}) {
  if (probeMode === 'waiting') {
    return (
      <>
        <progress className="spin" aria-label="自动检测中" />
        <span>
          每 1.5 秒检测 <b>{targetEndpoint}</b>，跑完自动变绿
        </span>
      </>
    );
  }
  if (probeMode === 'no_port') {
    return (
      <>
        <Icon name="alert" />
        <span>
          连不上 <b>{targetEndpoint}</b>，检查对方命令是否报红字
        </span>
      </>
    );
  }
  return (
    <>
      <Icon name="info" />
      <span>已开 SSH？直接填对方 IP，自动检测并收起此卡</span>
    </>
  );
}

export function PairRemoteCard({
  apiClient,
  targetOs,
  effectivePort,
  probeMode,
  targetEndpoint,
  onSelectOs,
  onNotify,
  onError,
}: {
  apiClient: ApiClient;
  targetOs: PairOS;
  effectivePort: number;
  probeMode: PairProbeMode;
  targetEndpoint: string;
  onSelectOs: (next: PairOS) => void;
  onNotify: (message: string, options?: { error?: boolean }) => void;
  onError: (error: unknown) => void;
}) {
  const [bootstrap, setBootstrap] = useState<BootstrapInfo | null>(null);
  const [copiedKey, setCopiedKey] = useState('');
  const [busyState, setBusyState] = useState<{ key: string; message: string } | null>(null);

  const activeKey = `${targetOs}:${effectivePort}`;
  const isCopied = copiedKey === activeKey;
  const activeBusyMessage = busyState?.key === activeKey ? busyState.message : '';
  const bootstrapText = bootstrap?.shell === targetOs ? (bootstrap.text ?? '') : '';

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const info = await apiClient.getBootstrap(targetOs, effectivePort, controller.signal);
        if (!controller.signal.aborted) {
          setBootstrap(info);
        }
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return;
        if (error instanceof ApiError && error.disconnected) return;
        if (!controller.signal.aborted) {
          onError(error);
        }
      }
    })();
    return () => controller.abort();
  }, [apiClient, effectivePort, onError, targetOs]);

  async function handleCopyBootstrap() {
    try {
      const ack = await apiClient.writeBootstrapClipboard(targetOs, effectivePort);
      if (!ack.ok) {
        setCopiedKey('');
        setBusyState({
          key: activeKey,
          message: formatBusyClipboardMessage(ack.process, ack.message),
        });
        return;
      }
      setBusyState(null);
      setCopiedKey(activeKey);
      onNotify('已复制到剪贴板');
    } catch (error) {
      onError(error);
    }
  }

  const [osTitle] = getOsMeta(targetOs);
  const sample = SAMPLE_OUTPUT[targetOs];
  const cardTone =
    probeMode === 'ready'
      ? ' remote-ok'
      : probeMode === 'no_port' || probeMode === 'waiting' || targetOs === 'windows'
        ? ' remote-hot'
        : '';

  return (
    <section className={`pcard card-remote${cardTone}`} aria-label="对方电脑操作">
      <div className={`host-hd theirs${probeMode === 'ready' ? ' ok' : ''}`}>
        <span className="pc-glyph">
          <Icon name="server" />
        </span>
        <div className="meta">
          <b>对方电脑（要连的）</b>
          <span>{osTitle} · 目标主机</span>
        </div>
        <RemoteHeaderPill probeMode={probeMode} />
      </div>
      <div className="pcard-body">
        <div className="seg" role="radiogroup" aria-label="对方系统">
          {PAIR_OS_OPTIONS.map(option => {
            const [label] = getOsMeta(option);
            return (
              <label key={option} htmlFor={`pair-os-${option}`}>
                <input
                  id={`pair-os-${option}`}
                  type="radio"
                  name="pair-os"
                  value={option}
                  checked={targetOs === option}
                  onChange={() => onSelectOs(option)}
                />
                <OsBadge os={option} />
                <span>{label}</span>
              </label>
            );
          })}
        </div>

        <RemoteFlowStrip targetOs={targetOs} />

        {targetOs !== 'macos' && (
          <>
            <div className="code">
              <span>{bootstrapText}</span>
              <button
                type="button"
                className={`btn sm${isCopied ? ' done' : ''}`}
                onClick={() => void handleCopyBootstrap()}
              >
                <Icon name={isCopied ? 'check' : 'copy'} />
                {isCopied ? '已复制' : '复制命令'}
              </button>
            </div>
            {activeBusyMessage && (
              <ManualCopyFallback
                message={activeBusyMessage}
                value={bootstrapText}
                ariaLabel="手动复制引导命令"
              />
            )}
          </>
        )}

        <div className="see">
          <div className="see-h">
            <Icon name="eye" />
            {targetOs === 'macos' ? '对方 Mac 窗口会显示' : '对方窗口跑完会显示'}
          </div>
          <div className="see-out">
            <span className="see-chip">
              <span className="ab">A</span>
              {sample.ip}
            </span>
            <span className="see-chip">
              <span className="ab">B</span>
              {sample.user}
            </span>
            <span className="see-note">→ 填到「这台电脑」</span>
          </div>
        </div>

        <div className="pcard-foot">
          <RemoteFooterNote probeMode={probeMode} targetEndpoint={targetEndpoint} />
        </div>
      </div>
    </section>
  );
}
