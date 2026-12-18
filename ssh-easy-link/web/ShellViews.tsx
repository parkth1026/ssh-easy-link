import { useLayoutEffect, useRef } from 'react';
import { hostStatus, PILL_META } from './checks';
import type { ApiClient } from './api';
import { useI18n } from './i18n';
import { TerminalSettings } from './TerminalSettings';
import { Icon } from './icons';
import { formatHostEndpoint } from './pairHelpers';
import type {
  AppErrorBanner,
  HostDisplayStatus,
  HostItem,
  LocalIdentity,
  ThemeMode,
  ToastItem,
  ViewState,
} from './types';

export function CheckTime({ host, updating }: { host: HostItem; updating: boolean }) {
  const { lang, t } = useI18n();
  if (!host.checkedAt) return null;
  const time = new Date(host.checkedAt);
  return (
    <small className="d">
      {t('上次检测')}{' '}
      <time dateTime={host.checkedAt} title={time.toLocaleString(lang)}>
        {time.toLocaleTimeString(lang)}
      </time>
      {updating && ' · ' + t('更新中')}
    </small>
  );
}

export function StatusPill({ status }: { status: HostDisplayStatus }) {
  const { t } = useI18n();
  const [cls, text] = PILL_META[status];
  return (
    <span className={`pill ${cls}`}>
      {status === 'checking' && <progress className="spin" aria-label={t('检查中')} />}
      {t(text)}
    </span>
  );
}

function resolveSideDotTone(status: HostDisplayStatus): 'ok' | 'bad' | 'warn' | 'checking' | 'idle' {
  if (status === 'ok' || status === 'port_open') return 'ok';
  if (status === 'unreachable') return 'bad';
  if (status === 'auth_failed' || status === 'hostkey_changed') return 'warn';
  if (status === 'checking') return 'checking';
  return 'idle';
}

function SidebarHostRow({
  host,
  status,
  active,
  onOpenDetail,
  onOpenTerminal,
}: {
  host: HostItem;
  status: HostDisplayStatus;
  active: boolean;
  onOpenDetail: (alias: string) => void;
  onOpenTerminal: (alias: string) => void;
}) {
  const { lang, t } = useI18n();
  const dotTone = resolveSideDotTone(status);
  const [_, statusText] = PILL_META[status];
  const endpoint = formatHostEndpoint(host);
  const rowTitle =
    lang === 'en'
      ? `${host.alias} · ${endpoint} (${t(statusText)})`
      : `${host.alias} · ${endpoint}（${statusText}）`;
  return (
    <div className={`side-host-row${active ? ' active' : ''}`}>
      <button
        type="button"
        className="side-host-btn"
        aria-current={active ? 'true' : undefined}
        title={rowTitle}
        onClick={() => onOpenDetail(host.alias)}
      >
        <span className={`side-dot ${dotTone}`} aria-hidden="true" />
        <span className="trunc">{host.alias}</span>
      </button>
      {status !== 'hostkey_changed' && (
        <button
          type="button"
          className="side-term-btn"
          aria-label={t(`终端连接 ${host.alias}`)}
          title={t(`打开终端连接 ${host.alias}`)}
          onClick={() => onOpenTerminal(host.alias)}
        >
          <Icon name="term" />
        </button>
      )}
    </div>
  );
}

function SidebarHostTree({
  hosts,
  testingAliases,
  listBusy,
  activeAlias,
  onOpenDetail,
  onOpenTerminal,
}: {
  hosts: HostItem[];
  testingAliases: Record<string, boolean>;
  listBusy: boolean;
  activeAlias: string | null;
  onOpenDetail: (alias: string) => void;
  onOpenTerminal: (alias: string) => void;
}) {
  const { t } = useI18n();
  if (hosts.length === 0) return null;
  const managedHosts = hosts.filter(item => item.managed);
  const unmanagedHosts = hosts.filter(item => !item.managed);

  return (
    <div className="side-tree" role="group" aria-label={t('已保存的电脑')}>
      {managedHosts.map(host => (
        <SidebarHostRow
          key={host.alias}
          host={host}
          status={hostStatus(host, testingAliases[host.alias] || listBusy)}
          active={activeAlias === host.alias}
          onOpenDetail={onOpenDetail}
          onOpenTerminal={onOpenTerminal}
        />
      ))}
      {unmanagedHosts.length > 0 && (
        <>
          <div className="side-tree-sec">{t(`原有配置 (${unmanagedHosts.length})`)}</div>
          {unmanagedHosts.map(host => (
            <SidebarHostRow
              key={host.alias}
              host={host}
              status={hostStatus(host, testingAliases[host.alias] || listBusy)}
              active={activeAlias === host.alias}
              onOpenDetail={onOpenDetail}
              onOpenTerminal={onOpenTerminal}
            />
          ))}
        </>
      )}
    </div>
  );
}

function resolveActiveSection(kind: ViewState['kind']): 'list' | 'in' | 'backups' {
  if (kind === 'in' || kind === 'backups') {
    return kind;
  }
  return 'list';
}

function resolveThemeDisplay(theme: ThemeMode): {
  label: string;
  next: ThemeMode;
  miniIcon: 'moon' | 'sun';
} {
  if (theme === 'light') {
    return { label: '浅色', next: 'dark', miniIcon: 'sun' };
  }
  if (theme === 'dark') {
    return { label: '深色', next: '', miniIcon: 'moon' };
  }
  return { label: '自动', next: 'light', miniIcon: 'sun' };
}

function formatIdentitySummary(identity: LocalIdentity): {
  computer: string;
  line: string;
  title: string;
} {
  const computer = identity.computer ?? '正在加载';
  const line = [identity.ips?.[0], identity.user].filter(Boolean).join(' · ');
  const title = [identity.computer, line].filter(Boolean).join(' · ');
  return { computer, line, title };
}

export function Sidebar({
  apiClient,
  restoreRevision,
  onNotify,
  view,
  hosts,
  testingAliases,
  listBusy,
  hostCount,
  identity,
  theme,
  onThemeChange,
  onNavigateList,
  onNavigateSection,
  onOpenDetail,
  onOpenTerminal,
}: {
  view: ViewState;
  hosts: HostItem[];
  testingAliases: Record<string, boolean>;
  listBusy: boolean;
  hostCount: number;
  apiClient: ApiClient;
  restoreRevision: number;
  onNotify: (message: string) => void;
  identity: LocalIdentity;
  theme: ThemeMode;
  onThemeChange: (next: ThemeMode) => void;
  onNavigateList: () => void;
  onNavigateSection: (section: 'in' | 'backups') => void;
  onOpenDetail: (alias: string) => void;
  onOpenTerminal: (alias: string) => void;
}) {
  const { lang, setLang, t } = useI18n();
  const activeSection = resolveActiveSection(view.kind);
  const activeAlias = view.kind === 'detail' ? view.alias : null;
  const themeDisplay = resolveThemeDisplay(theme);
  const identitySummary = formatIdentitySummary(identity);
  const connected = view.kind !== 'disconnected' && view.kind !== 'connecting';
  const showIdentity = connected ||
    (view.kind === 'disconnected' && view.reason === 'network' && !!identity.computer);

  return (
    <aside className="side">
      <div className="logo">
        <b>
          <Icon name="link" />
        </b>
        <span>{t('SSH 简易连接')}</span>
      </div>
      <nav className="nav" aria-label={t('主导航')} inert={!connected}>
        <a
          href="/"
          aria-current={activeSection === 'list' && activeAlias === null ? 'page' : undefined}
          onClick={event => {
            event.preventDefault();
            onNavigateList();
          }}
        >
          <Icon name="out" />
          {t('我能连的电脑')}
          {connected && <span className="count">{hostCount}</span>}
        </a>
        {connected && (
          <SidebarHostTree
            hosts={hosts}
            testingAliases={testingAliases}
            listBusy={listBusy}
            activeAlias={activeAlias}
            onOpenDetail={onOpenDetail}
            onOpenTerminal={onOpenTerminal}
          />
        )}
        <a
          href="/"
          aria-current={activeSection === 'in' ? 'page' : undefined}
          onClick={event => {
            event.preventDefault();
            onNavigateSection('in');
          }}
        >
          <Icon name="in" />
          {t('别人连我')}
        </a>
        <a
          href="/"
          aria-current={activeSection === 'backups' ? 'page' : undefined}
          onClick={event => {
            event.preventDefault();
            onNavigateSection('backups');
          }}
        >
          <Icon name="archive" />
          {t('备份与恢复')}
        </a>
      </nav>
      <div className="side-foot">
        {showIdentity && (
          <div className="me" title={identitySummary.title}>
            <b>{lang === 'en' ? `This PC: ${t(identitySummary.computer)}` : `这台电脑：${identitySummary.computer}`}</b>
            {identitySummary.line}
          </div>
        )}
        {connected && <TerminalSettings key={restoreRevision} api={apiClient} notify={onNotify} />}
        <div className="theme-seg" role="group" aria-label={t('外观主题')}>
          <button
            type="button"
            aria-pressed={theme === ''}
            title={t('外观：自动')}
            onClick={() => onThemeChange('')}
          >
            <Icon name="laptop" />
            {t('自动')}
          </button>
          <button
            type="button"
            aria-pressed={theme === 'light'}
            title={t('外观：浅色')}
            onClick={() => onThemeChange('light')}
          >
            <Icon name="sun" />
            {t('浅色')}
          </button>
          <button
            type="button"
            aria-pressed={theme === 'dark'}
            title={t('外观：深色')}
            onClick={() => onThemeChange('dark')}
          >
            <Icon name="moon" />
            {t('深色')}
          </button>
        </div>
        <div className="theme-seg" role="group" aria-label={t('语言')}>
          <button
            type="button"
            aria-pressed={lang === 'zh'}
            onClick={() => setLang('zh')}
          >
            中文
          </button>
          <button
            type="button"
            aria-pressed={lang === 'en'}
            onClick={() => setLang('en')}
          >
            EN
          </button>
        </div>
        <button
          className="btn sm ghost icon theme-btn-mini"
          type="button"
          aria-label={t(`切换外观（当前：${themeDisplay.label}）`)}
          title={t(`外观：${themeDisplay.label}`)}
          onClick={() => onThemeChange(themeDisplay.next)}
        >
          <Icon name={themeDisplay.miniIcon} />
        </button>
      </div>
    </aside>
  );
}

export function DisconnectedCard({ view, onRedetect }: {
  view: Extract<ViewState, { kind: 'disconnected' }>;
  onRedetect: () => void;
}) {
  const { lang, t } = useI18n();
  const needsAuth = view.reason === 'auth';
  return (
    <div className="card s1" aria-live="polite">
      <div className="os">
        <Icon name="alert" />
      </div>
      <h1>{t(needsAuth ? '页面授权已失效' : '无法连接本机服务')}</h1>
      {needsAuth ? (
        <p>
          {lang === 'en' ? (
            <>
              Please relaunch <b>{t('SSH 简易连接')}</b> to continue in a new browser tab.
            </>
          ) : (
            <>
              请重新双击 <b>SSH 简易连接</b>，在新打开的页面继续操作。
            </>
          )}
        </p>
      ) : (
        <>
          <p>
            {view.retry === 'waiting' && `${t('正在尝试自动重连。')}${lang === 'en' ? ' ' : ''}`}
            {view.retry === 'checking' && `${t('正在检测本机服务。')}${lang === 'en' ? ' ' : ''}`}
            {lang === 'en' ? (
              <>
                If the app exited, relaunch <b>{t('SSH 简易连接')}</b>.
              </>
            ) : (
              <>
                如果程序已退出，请重新双击 <b>SSH 简易连接</b>。
              </>
            )}
          </p>
          <button type="button" className="btn pri" disabled={view.retry === 'checking'} onClick={onRedetect}>
            {t('重新检测')}
          </button>
        </>
      )}
    </div>
  );
}

export function ErrorBanner({
  banner,
  onCopyDetail,
  onDismiss,
}: {
  banner: AppErrorBanner | null;
  onCopyDetail: (detail: string) => void;
  onDismiss: () => void;
}) {
  const { t } = useI18n();
  if (!banner) return null;
  return (
    <div className="banner bad" role="alert">
      <Icon name="alert" />
      <div className="grow">
        <b>{t(banner.message)}</b>
        <div className="acts">
          <button
            type="button"
            className="btn sm"
            onClick={() => onCopyDetail(banner.detail)}
          >
            <Icon name="copy" />
            {t('复制问题详情')}
          </button>
          <button type="button" className="btn sm ghost" onClick={onDismiss}>
            {t('关闭')}
          </button>
        </div>
      </div>
    </div>
  );
}

export function ToastRegion({
  toasts,
  liveText,
  onDismiss,
}: {
  toasts: ToastItem[];
  liveText: string;
  onDismiss: (id: number) => void;
}) {
  const { t } = useI18n();
  const regionRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const region = regionRef.current;
    if (!region) return;
    try {
      if (toasts.length > 0) {
        if (!region.matches(':popover-open')) {
          region.showPopover();
        }
      } else if (region.matches(':popover-open')) {
        region.hidePopover();
      }
    } catch {}
  }, [toasts]);

  return (
    <>
      <div
        className="toasts"
        id="toasts"
        ref={regionRef}
        popover="manual"
        role="region"
        aria-label={t('通知')}
      >
        {toasts.map(item => (
          <div className={`toast${item.error ? ' error' : ''}`} key={item.id}>
            <Icon name={item.error ? 'alert' : 'check'} />
            <span>{t(item.message)}</span>
            <button
              type="button"
              aria-label={t('关闭通知')}
              onClick={() => onDismiss(item.id)}
            >
              <Icon name="x" />
            </button>
          </div>
        ))}
      </div>
      <p className="sr" id="live" aria-live="polite">
        {t(liveText)}
      </p>
    </>
  );
}
