import { useState, type ReactNode } from 'react';
import type { ApiClient } from './api';
import { useI18n } from './i18n';
import { Icon } from './icons';
import { formatBusyClipboardMessage, formatHostEndpoint } from './pairHelpers';
import type { PairProbeMode } from './PairRemoteCard';
import type { EngineReport } from './types';

export function PairTopoBar({
  myComputer,
  targetLabel,
  targetSub,
  statusText,
  statusCls = 'ok',
  className = '',
  extraButton,
}: {
  myComputer: string;
  targetLabel: string;
  targetSub: string;
  statusText: string;
  statusCls?: 'ok' | 'wait' | 'bad';
  className?: string;
  extraButton?: ReactNode;
}) {
  const { t } = useI18n();
  const stroke =
    statusCls === 'ok'
      ? 'var(--ok)'
      : statusCls === 'bad'
        ? 'var(--danger)'
        : 'var(--accent)';

  return (
    <div
      className={`topo-bar${statusCls === 'ok' ? ' ok' : ''}${className ? ` ${className}` : ''}`}
    >
      <div className="topo-node">
        <span className="pc-glyph">
          <Icon name="laptop" />
        </span>
        <div>
          <b>{t('这台电脑（我）')}</b>
          <small>{t(myComputer)}</small>
        </div>
      </div>
      <div className={`topo-mid ${statusCls}`}>
        <span>{t(statusText)}</span>
        <svg viewBox="0 0 120 14" aria-hidden="true">
          <line
            x1="2"
            y1="7"
            x2="108"
            y2="7"
            stroke={stroke}
            strokeWidth="2"
            strokeDasharray={statusCls === 'ok' ? undefined : '5 4'}
          />
          <polygon points="106,3 118,7 106,11" fill={stroke} />
        </svg>
      </div>
      <div className="topo-node">
        <span className="pc-glyph">
          <Icon name="server" />
        </span>
        <div>
          <b>{targetLabel}</b>
          <small>{targetSub}</small>
        </div>
      </div>
      {extraButton}
    </div>
  );
}

export function PairBridge({
  mode,
  backLabel = '抄 A / B',
}: {
  mode: PairProbeMode;
  backLabel?: string;
}) {
  const { t } = useI18n();
  const arrowTone =
    mode === 'waiting' ? ' wait' : mode === 'no_port' ? ' bad' : mode === 'ready' ? ' ok' : '';
  const arrowLabel =
    mode === 'waiting'
      ? t('检测中')
      : mode === 'no_port'
        ? t('未连通')
        : mode === 'ready'
          ? t('已就绪')
          : t('连过去');

  return (
    <div className="bridge" aria-hidden="true">
      <div className={`bridge-arrow${arrowTone}`}>
        <span>{arrowLabel}</span>
        <svg viewBox="0 0 72 22">
          <line className="line" x1="2" y1="11" x2="58" y2="11" />
          <polygon className="head" points="56,5 70,11 56,17" />
        </svg>
      </div>
      <div className="bridge-back">
        <span>{t(backLabel)}</span>
        <svg viewBox="0 0 64 16">
          <path d="M62 8 L14 8" />
          <polygon points="16,3 4,8 16,13" />
        </svg>
      </div>
    </div>
  );
}

export function ManualCopyFallback({
  message,
  value,
  ariaLabel,
}: {
  message: string;
  value: string;
  ariaLabel: string;
}) {
  const { t } = useI18n();
  return (
    <div className="manual-fallback" role="status">
      <p>{t(message)}</p>
      <input
        type="text"
        readOnly
        className="manual-copy"
        aria-label={t(ariaLabel)}
        value={value}
        onFocus={event => event.currentTarget.select()}
        onClick={event => event.currentTarget.select()}
      />
    </div>
  );
}

export function PairRunningView({
  myComputer,
  alias,
  user,
  ip,
  port,
  preProbed,
  onBack,
  onCancel,
}: {
  myComputer: string;
  alias: string;
  user: string;
  ip: string;
  port: number;
  preProbed: boolean;
  onBack: () => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="pair-solo">
      <button type="button" className="crumb" onClick={onBack}>
        <Icon name="back" />
        {t('我能连的电脑')}
      </button>
      <PairTopoBar
        myComputer={myComputer}
        targetLabel={alias}
        targetSub={formatHostEndpoint({ user, ip, port })}
        statusText="正在配对…"
        statusCls="wait"
      />
      <div className="wcard">
        <h2>{t('正在连接并放钥匙……')}</h2>
        <div className="card">
          <ul className="checks" aria-live="polite">
            <li className={preProbed ? 'pass' : 'wait'}>
              <span className="ic">
                {preProbed ? (
                  <Icon name="check" />
                ) : (
                  <progress className="spin sm" aria-label={t('进行中')} />
                )}
              </span>
              <span className="check-label">{t('连通并记录首次指纹')}</span>
              <span className="d">TCP {port}</span>
            </li>
            <li className="wait">
              <span className="ic">
                {preProbed ? (
                  <progress className="spin sm" aria-label={t('进行中')} />
                ) : (
                  <Icon name="chev" />
                )}
              </span>
              <span className="check-label">{t('把钥匙放到对方电脑')}</span>
            </li>
            <li className="wait">
              <span className="ic">
                <Icon name="chev" />
              </span>
              <span className="check-label">{t('测试免密码登录')}</span>
            </li>
            <li className="wait">
              <span className="ic">
                <Icon name="chev" />
              </span>
              <span className="check-label">{t('关回临时密码登录')}</span>
            </li>
          </ul>
        </div>
        <div className="wfoot">
          <button type="button" className="btn ghost" onClick={onCancel}>
            {t('取消')}
          </button>
          <span className="status">
            <progress className="spin" aria-label={t('配对中')} />
            {t('约 5–10 秒……')}
          </span>
        </div>
      </div>
    </div>
  );
}

function resolveInitialDoneBusy(report: EngineReport): string {
  if (report.Meta?.clipboard !== 'busy') return '';
  return formatBusyClipboardMessage(
    report.Meta.clipboardProcess,
    report.Meta.clipboardMessage,
  );
}

function resolveDoneAccountDetail(report: EngineReport, user: string): string {
  const whoami = report.Rows?.find(row => row.Stage === 'whoami')?.Detail;
  const hostname =
    report.Rows?.find(row => row.Stage === 'hostname')?.Detail ??
    (typeof report.Meta?.remoteHost === 'string' ? report.Meta.remoteHost : '');
  if (whoami) {
    if (hostname && !whoami.includes(hostname)) {
      return `${whoami} · ${hostname}`;
    }
    return whoami;
  }
  return [user, hostname].filter(Boolean).join(' · ');
}

function resolveDoneRestore(report: EngineReport) {
  const restore = report.Rows?.find(row => row.Stage === '恢复密码登录');
  if (restore?.State === 'PASS' && report.Meta?.passwordLoginRestored === true) {
    if (report.Meta.sshdRestarted === true) {
      return { status: 'pass', icon: 'check', label: '临时密码登录已关回', detail: 'sshd 已重启' } as const;
    }
    if (report.Meta.sshdRestarted === false) {
      return { status: 'wait', icon: 'info', label: '已保留原有登录设置', detail: '' } as const;
    }
  }
  return {
    status: 'warn',
    icon: 'alert',
    label: '未确认临时密码登录已关闭',
    detail: '请检查对方电脑的密码登录设置',
  } as const;
}

export function PairDoneView({
  apiClient,
  myComputer,
  alias,
  user,
  ip,
  port,
  report,
  onPairAnother,
  onFinish,
  onOpenTerminal,
  onNotify,
  onError,
}: {
  apiClient: ApiClient;
  myComputer: string;
  alias: string;
  user: string;
  ip: string;
  port: number;
  report: EngineReport;
  onPairAnother: () => void;
  onFinish: () => void;
  onOpenTerminal: () => void;
  onNotify: (message: string, options?: { error?: boolean }) => void;
  onError: (error: unknown) => void;
}) {
  const { t } = useI18n();
  const [clipboardOk, setClipboardOk] = useState(() => report.Meta?.clipboard === 'written');
  const [busyMessage, setBusyMessage] = useState(() => resolveInitialDoneBusy(report));

  const sshCommand = `ssh ${alias}`;
  const accountDetail = resolveDoneAccountDetail(report, user);
  const restore = resolveDoneRestore(report);

  async function handleCopyCommand() {
    try {
      const ack = await apiClient.writeClipboard(sshCommand);
      if (!ack.ok) {
        setClipboardOk(false);
        setBusyMessage(formatBusyClipboardMessage(ack.process, ack.message));
        return;
      }
      setBusyMessage('');
      setClipboardOk(true);
      onNotify('已复制到剪贴板');
    } catch (error) {
      onError(error);
    }
  }

  return (
    <div className="pair-solo">
      <button type="button" className="crumb" onClick={onFinish}>
        <Icon name="back" />
        {t('我能连的电脑')}
      </button>
      <PairTopoBar
        myComputer={myComputer}
        targetLabel={alias}
        targetSub={formatHostEndpoint({ user, ip, port })}
        statusText="✓ 免密已通"
        statusCls="ok"
      />
      <div className="wcard">
        <div className="done-hero">
          <div className="badge">
            <Icon name="check" />
          </div>
          <h2>{t(`已连好「${alias}」`)}</h2>
        </div>
        <ul className="checks boxed">
          <li className="pass">
            <span className="ic">
              <Icon name="check" />
            </span>
            <span className="check-label">{t('网络连通')}</span>
            <span className="d">
              {ip}:{port}
            </span>
          </li>
          <li className="pass">
            <span className="ic">
              <Icon name="check" />
            </span>
            <span className="check-label">{t('免密码登录通过')}</span>
            <span className="d">publickey</span>
          </li>
          <li className="pass">
            <span className="ic">
              <Icon name="check" />
            </span>
            <span className="check-label">{t('对方账号核对通过')}</span>
            <span className="d">{accountDetail}</span>
          </li>
          <li className={restore.status}>
            <span className="ic">
              <Icon name={restore.icon} />
            </span>
            <span className="check-label">{t(restore.label)}</span>
            {restore.detail && <span className="d">{t(restore.detail)}</span>}
          </li>
        </ul>
        <div className="code">
          <span>{sshCommand}</span>
          <button
            type="button"
            className={`btn sm${clipboardOk ? ' done' : ''}`}
            onClick={() => void handleCopyCommand()}
          >
            <Icon name={clipboardOk ? 'check' : 'copy'} />
            {clipboardOk ? t('已复制') : t('复制')}
          </button>
        </div>
        {busyMessage && (
          <ManualCopyFallback
            message={busyMessage}
            value={sshCommand}
            ariaLabel="手动复制连接命令"
          />
        )}
        <div className="wfoot">
          <button type="button" className="btn ghost" onClick={onPairAnother}>
            {t('再连一台')}
          </button>
          <span className="fr">
            <button type="button" className="btn lg" onClick={onFinish}>
              {t('完成')}
            </button>
            <button type="button" className="btn pri lg" onClick={onOpenTerminal}>
              <Icon name="term" />
              {t('现在连过去试试')}
            </button>
          </span>
        </div>
      </div>
    </div>
  );
}
