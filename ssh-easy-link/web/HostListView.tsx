import type { ReactNode } from 'react';
import { useI18n } from './i18n';
import { Icon, OsBadge } from './icons';
import { formatHostEndpoint } from './pairHelpers';
import { hostStatus } from './checks';
import { CheckTime, StatusPill } from './ShellViews';
import type {
  HostDisplayStatus,
  HostItem,
  LocalPublicKey,
  ManagementAction,
} from './types';

function HostRowSubline({
  host,
  status,
  why,
}: {
  host: HostItem;
  status: HostDisplayStatus;
  why?: string;
}) {
  const { t } = useI18n();
  const failedStatus =
    status === 'unreachable' || status === 'auth_failed' || status === 'hostkey_changed';
  if (why && failedStatus) {
    const color = status === 'unreachable' ? 'var(--danger)' : 'var(--warn)';
    return (
      <div className="d trunc">
        <span style={{ color }}>{t(why)}</span>
      </div>
    );
  }
  return <div className="d trunc">{formatHostEndpoint(host)}</div>;
}
function HostRowActions({
  host,
  status,
  isCopied,
  onOpenDetail,
  onOpenTerminal,
  onCopySsh,
  onOpenManagement,
}: {
  host: HostItem;
  status: HostDisplayStatus;
  isCopied: boolean;
  onOpenDetail: () => void;
  onOpenTerminal: () => void;
  onCopySsh: () => void;
  onOpenManagement: (action: ManagementAction) => void;
}) {
  const { lang, t } = useI18n();
  if (status === 'ok' || status === 'port_open') {
    return (
      <>
        <button type="button" className="btn sm" onClick={onOpenTerminal}>
          <Icon name="term" />
          {t('连接')}
        </button>
        <button
          type="button"
          className={`btn sm ghost icon${isCopied ? ' done' : ''}`}
          aria-label={lang === 'en' ? `Copy ssh ${host.alias}` : `复制 ssh ${host.alias}`}
          onClick={onCopySsh}
        >
          <Icon name={isCopied ? 'check' : 'copy'} />
        </button>
      </>
    );
  }
  if (status === 'unreachable') {
    return (
      <button type="button" className="btn sm" onClick={onOpenDetail}>
        {t('怎么修')}
      </button>
    );
  }
  if (!host.managed) {
    return null;
  }
  if (status === 'auth_failed') {
    return (
      <button type="button" className="btn sm" onClick={() => onOpenManagement('repair')}>
        <Icon name="key" />
        {t('重新配对')}
      </button>
    );
  }
  if (status === 'hostkey_changed') {
    return (
      <button type="button" className="btn sm" onClick={() => onOpenManagement('retrust')}>
        {t('对比指纹')}
      </button>
    );
  }
  return null;
}

function HostRowCard({
  host,
  status,
  why,
  busy,
  isCopied,
  onOpenDetail,
  onOpenTerminal,
  onCopySsh,
  onOpenManagement,
}: {
  host: HostItem;
  status: HostDisplayStatus;
  why?: string;
  busy: boolean;
  isCopied: boolean;
  onOpenDetail: () => void;
  onOpenTerminal: () => void;
  onCopySsh: () => void;
  onOpenManagement: (action: ManagementAction) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="hcard">
      <div className="row hrow">
        <OsBadge os={host.os} />
        <div className="grow">
          <div className="title-line">
            <a
              className="trunc hit"
              href="/"
              onClick={event => {
                event.preventDefault();
                onOpenDetail();
              }}
            >
              {host.alias}
            </a>
            {!host.managed && <span className="tag">{t('原有配置')}</span>}
          </div>
          <HostRowSubline host={host} status={status} why={why} />
          <CheckTime host={host} updating={busy} />
        </div>
        <span className="status-slot">
          <StatusPill status={status} />
        </span>
        <span className="racts">
          <HostRowActions
            host={host}
            status={status}
            isCopied={isCopied}
            onOpenDetail={onOpenDetail}
            onOpenTerminal={onOpenTerminal}
            onCopySsh={onCopySsh}
            onOpenManagement={onOpenManagement}
          />
        </span>
        <Icon name="chev" className="i chev" />
      </div>
    </div>
  );
}

function LocalIdentityPanel({
  publicKey,
  keyCopied,
  onCopyPublicKey,
  onOpenFolder,
}: {
  publicKey: LocalPublicKey | null;
  keyCopied: boolean;
  onCopyPublicKey: () => void;
  onOpenFolder: () => void;
}) {
  const { t } = useI18n();
  const keyName = publicKey?.name || t('这台电脑的公钥');
  return (
    <details className="adv">
      <summary>
        <Icon name="chev" className="i chev" />
        {t('高级：这台电脑的钥匙')}
      </summary>
      <div className="card">
        <div className="row">
          <span className="os">
            <Icon name="key" />
          </span>
          <div className="grow">
            <div className="t">{keyName}</div>
            <div className="d">{t('配对时放到对方电脑上的公钥；私钥只留本机。')}</div>
          </div>
          <button type="button" className="btn sm" onClick={onCopyPublicKey}>
            <Icon name="copy" />
            {keyCopied ? t('已复制') : t('复制公钥')}
          </button>
          <button type="button" className="btn sm ghost" onClick={onOpenFolder}>
            {t('打开文件夹')}
          </button>
        </div>
      </div>
    </details>
  );
}

function EmptyHostsState({
  loading,
  onOpenPair,
}: {
  loading: boolean;
  onOpenPair: () => void;
}) {
  const { t } = useI18n();
  if (loading) {
    return (
      <div className="card empty">
        <progress className="spin" aria-label={t('正在加载')} /> {t('正在读取配置……')}
      </div>
    );
  }
  return (
    <div className="card empty">
      <div className="os">
        <Icon name="link" />
      </div>
      <h2>{t('还没有连好的电脑')}</h2>
      <p>{t('一屏配好，约 2 分钟。')}</p>
      <button type="button" className="btn pri lg" onClick={onOpenPair}>
        <Icon name="plus" />
        {t('连一台新电脑')}
      </button>
    </div>
  );
}

export function HostListView({
  hosts,
  testingAliases,
  checking,
  loading,
  copiedKey,
  publicKey,
  errorBanner,
  onCheckAll,
  onOpenPair,
  onOpenDetail,
  onOpenTerminal,
  onCopyText,
  onOpenManagement,
  onCopyPublicKey,
  onOpenFolder,
}: {
  hosts: HostItem[];
  testingAliases: Record<string, boolean>;
  checking: boolean;
  loading: boolean;
  copiedKey: string;
  publicKey: LocalPublicKey | null;
  errorBanner: ReactNode;
  onCheckAll: () => void;
  onOpenPair: () => void;
  onOpenDetail: (alias: string) => void;
  onOpenTerminal: (alias: string) => void;
  onCopyText: (text: string, key: string) => void;
  onOpenManagement: (action: ManagementAction, alias: string) => void;
  onCopyPublicKey: () => void;
  onOpenFolder: () => void;
}) {
  const { t } = useI18n();
  const listBusy = checking || loading;
  const managedHosts = hosts.filter(item => item.managed);
  const unmanagedHosts = hosts.filter(item => !item.managed);

  const renderCard = (host: HostItem) => {
    const status: HostDisplayStatus =
      hostStatus(host, testingAliases[host.alias] || listBusy);
    const copyKey = `ssh:${host.alias}`;
    return (
      <HostRowCard
        key={host.alias}
        host={host}
        status={status}
        why={host.result?.why}
        busy={Boolean(host.refreshing || host.testing || testingAliases[host.alias] || (host.refreshing === undefined && checking))}
        isCopied={copiedKey === copyKey}
        onOpenDetail={() => onOpenDetail(host.alias)}
        onOpenTerminal={() => onOpenTerminal(host.alias)}
        onCopySsh={() => onCopyText(`ssh ${host.alias}`, copyKey)}
        onOpenManagement={action => onOpenManagement(action, host.alias)}
      />
    );
  };

  return (
    <>
      <div className="ph">
        <div>
          <h1>{t('我能连的电脑')}</h1>
          <div className="dir-chip">
            <span className="node">
              <Icon name="laptop" />
              {t('这台电脑')}
            </span>
            <span className="arr">──▶</span>
            <span className="node target">
              <Icon name="server" />
              {t('其他电脑')}
            </span>
          </div>
        </div>
        <div className="acts">
          <button
            type="button"
            className="btn"
            disabled={listBusy}
            onClick={onCheckAll}
          >
            <Icon name="pulse" />
            {t('全部测试')}
          </button>
          {hosts.length > 0 && (
            <button type="button" className="btn pri" onClick={onOpenPair}>
              <Icon name="plus" />
              {t('连一台新电脑')}
            </button>
          )}
        </div>
      </div>
      {errorBanner}
      {hosts.length === 0 ? (
        <EmptyHostsState loading={loading} onOpenPair={onOpenPair} />
      ) : (
        <>
          <div className="hcards">{managedHosts.map(renderCard)}</div>
          {unmanagedHosts.length > 0 && (
            <>
              <h2 className="sec">{t('ssh 配置里原有的（仅检查端口）')}</h2>
              <div className="hcards">{unmanagedHosts.map(renderCard)}</div>
            </>
          )}
          <LocalIdentityPanel
            publicKey={publicKey}
            keyCopied={copiedKey === 'key'}
            onCopyPublicKey={onCopyPublicKey}
            onOpenFolder={onOpenFolder}
          />
        </>
      )}
    </>
  );
}
