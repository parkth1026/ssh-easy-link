import { useEffect, useState } from 'react';
import { ApiError, type ApiClient } from './api';
import { useI18n } from './i18n';
import { getOsMeta, Icon, OsBadge } from './icons';
import { formatBusyClipboardMessage, type RemoteOutputPreview } from './pairHelpers';
import { ManualCopyFallback } from './PairStageViews';
import type { BootstrapInfo, BootstrapStep, PairOS } from './types';

export type PairProbeMode = 'idle' | 'waiting' | 'no_port' | 'ready';

const PAIR_OS_OPTIONS: readonly PairOS[] = ['windows', 'macos', 'linux'];

function RemoteHeaderPill({ probeMode }: { probeMode: PairProbeMode }) {
  const { t } = useI18n();
  if (probeMode === 'waiting') {
    return (
      <span className="pill warn has-spin">
        <progress className="spin" aria-label={t('检测中')} />
        {t('检测中')}
      </span>
    );
  }
  if (probeMode === 'no_port') {
    return <span className="pill bad">{t('未就绪')}</span>;
  }
  if (probeMode === 'ready') {
    return <span className="pill ok">{t('已就绪')}</span>;
  }
  return <span className="pill accent">{t('去这台操作')}</span>;
}

function RemoteFlowStrip({ targetOs }: { targetOs: PairOS }) {
  const { lang, t } = useI18n();
  if (targetOs === 'macos') {
    return (
      <div className="flow-strip">
        <div className="flow-step">
          <span className="n">1</span>
          <b>{t('打开系统设置')}</b>
          <small>{t('通用 → 共享')}</small>
        </div>
        <span className="flow-arr">→</span>
        <div className="flow-step">
          <span className="n">2</span>
          <b>{t('开「远程登录」')}</b>
          <small>{t('点 ⓘ 选所有用户')}</small>
        </div>
        <span className="flow-arr">→</span>
        <div className="flow-step">
          <span className="n">3</span>
          <b>{t('抄回填表')}</b>
          <small>{t('记下 A 和 B')}</small>
        </div>
      </div>
    );
  }
  if (targetOs === 'windows') {
    return (
      <div className="flow-strip">
        <div className="flow-step">
          <span className="n">1</span>
          <b>{t('安装 OpenSSH')}</b>
          <small>{t('先复制第 1 条到管理员终端')}</small>
        </div>
        <span className="flow-arr">→</span>
        <div className="flow-step">
          <span className="n">2</span>
          <b>{t('配置并开启 SSH')}</b>
          <small>{t('再复制第 2 条到管理员终端')}</small>
        </div>
        <span className="flow-arr">→</span>
        <div className="flow-step">
          <span className="n">3</span>
          <b>{t('回车抄回')}</b>
          <small>{t('记下绿字 A / B')}</small>
        </div>
      </div>
    );
  }

  return (
    <div className="flow-strip">
      <div className="flow-step">
        <span className="n">1</span>
        <b>{t('点下面复制')}</b>
        <small>{t('复制这行命令')}</small>
      </div>
      <span className="flow-arr">→</span>
      <div className="flow-step">
        <span className="n">2</span>
        <b>{t('去对方粘贴')}</b>
        <small>
          {lang === 'en' ? 'Terminal ' : '终端 '}<kbd>Ctrl+Shift+V</kbd>
        </small>
      </div>
      <span className="flow-arr">→</span>
      <div className="flow-step">
        <span className="n">3</span>
        <b>{t('回车抄回')}</b>
        <small>{t('记下绿字 A / B')}</small>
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
  const { lang, t } = useI18n();
  const displayEndpoint = t(targetEndpoint);
  if (probeMode === 'waiting') {
    return (
      <>
        <progress className="spin" aria-label={t('检测中')} />
        <span>
          {lang === 'en' ? (
            <>Checking <b>{displayEndpoint}</b> every 1.5s — turns green automatically</>
          ) : (
            <>每 1.5 秒检测 <b>{targetEndpoint}</b>，跑完自动变绿</>
          )}
        </span>
      </>
    );
  }
  if (probeMode === 'no_port') {
    return (
      <>
        <Icon name="alert" />
        <span>
          {lang === 'en' ? (
            <>Cannot reach <b>{displayEndpoint}</b>. Check if the command showed errors.</>
          ) : (
            <>连不上 <b>{targetEndpoint}</b>，检查对方命令是否报红字</>
          )}
        </span>
      </>
    );
  }
  return (
    <>
      <Icon name="info" />
      <span>{t('已开 SSH？直接填对方 IP，自动检测并收起此卡')}</span>
    </>
  );
}

export function PairRemoteCard({
  apiClient,
  targetOs,
  effectivePort,
  probeMode,
  targetEndpoint,
  preview,
  onSelectOs,
  onNotify,
  onError,
}: {
  apiClient: ApiClient;
  targetOs: PairOS;
  effectivePort: number;
  probeMode: PairProbeMode;
  targetEndpoint: string;
  preview: RemoteOutputPreview;
  onSelectOs: (next: PairOS) => void;
  onNotify: (message: string, options?: { error?: boolean }) => void;
  onError: (error: unknown) => void;
}) {
  const { t } = useI18n();
  const [bootstrap, setBootstrap] = useState<BootstrapInfo | null>(null);
  const [copiedKey, setCopiedKey] = useState('');
  const [busyState, setBusyState] = useState<{ key: string; message: string } | null>(null);

  const bootstrapSteps =
    bootstrap?.kind === 'command' && bootstrap.shell === targetOs ? (bootstrap.steps ?? []) : [];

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

  async function handleCopyBootstrap(step: BootstrapStep) {
    const key = `${targetOs}:${effectivePort}:${step.id}`;
    try {
      const ack = await apiClient.writeBootstrapClipboard(targetOs, effectivePort, step.id);
      if (!ack.ok) {
        setCopiedKey('');
        setBusyState({
          key,
          message: formatBusyClipboardMessage(ack.process, ack.message),
        });
        return;
      }
      setBusyState(null);
      setCopiedKey(key);
      onNotify('已复制到剪贴板');
    } catch (error) {
      onError(error);
    }
  }

  const [osTitle] = getOsMeta(targetOs);
  const cardTone =
    probeMode === 'ready'
      ? ' remote-ok'
      : probeMode === 'no_port' || probeMode === 'waiting' || targetOs === 'windows'
        ? ' remote-hot'
        : '';

  const previewNote = t(preview.note);

  return (
    <section className={`pcard card-remote${cardTone}`} aria-label={t('对方电脑操作')}>
      <div className={`host-hd theirs${probeMode === 'ready' ? ' ok' : ''}`}>
        <span className="pc-glyph">
          <Icon name="server" />
        </span>
        <div className="meta">
          <b>{t('对方电脑（要连的）')}</b>
          <span>{osTitle} · {t('目标主机')}</span>
        </div>
        <RemoteHeaderPill probeMode={probeMode} />
      </div>
      <div className="pcard-body">
        <div className="seg" role="radiogroup" aria-label={t('对方系统')}>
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

        {targetOs !== 'macos' &&
          bootstrapSteps.map(step => {
            const key = `${targetOs}:${effectivePort}:${step.id}`;
            const isCopied = copiedKey === key;
            const activeBusyMessage = busyState?.key === key ? busyState.message : '';
            const stepLabel = t(step.label);
            return (
              <div key={step.id} className="boot-step" data-step={step.id}>
                <div className="boot-step-label">{stepLabel}</div>
                <div className="code">
                  <span>{step.text}</span>
                  <button
                    type="button"
                    className={`btn sm${isCopied ? ' done' : ''}`}
                    aria-label={`${t('复制命令')} ${stepLabel}`}
                    onClick={() => void handleCopyBootstrap(step)}
                  >
                    <Icon name={isCopied ? 'check' : 'copy'} />
                    {isCopied ? t('已复制') : t('复制命令')}
                  </button>
                </div>
                {activeBusyMessage && (
                  <ManualCopyFallback
                    message={activeBusyMessage}
                    value={step.text}
                    ariaLabel={`${t('手动复制引导命令')} ${stepLabel}`}
                  />
                )}
              </div>
            );
          })}

        <div className="see">
          <div className="see-h">
            <Icon name="eye" />
            {t(preview.heading)}
          </div>
          <div className="see-out">
            <span className="see-chip">
              <span className="ab">A</span>
              {t(preview.addressChip)}
            </span>
            <span className="see-chip">
              <span className="ab">B</span>
              {preview.userChip}
            </span>
            <span className="see-note">{previewNote}</span>
          </div>
        </div>

        <div className="pcard-foot">
          <RemoteFooterNote probeMode={probeMode} targetEndpoint={targetEndpoint} />
        </div>
      </div>
    </section>
  );
}
