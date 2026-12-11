import { useLayoutEffect, useRef } from 'react';
import { PILL_META } from './checks';
import { Icon } from './icons';
import type {
  AppErrorBanner,
  HostDisplayStatus,
  LocalIdentity,
  ThemeMode,
  ToastItem,
  ViewState,
} from './types';

export function StatusPill({ status }: { status: HostDisplayStatus }) {
  const [cls, text] = PILL_META[status];
  return (
    <span className={`pill ${cls}`}>
      {status === 'checking' && <progress className="spin" aria-label="检查中" />}
      {text}
    </span>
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
  view,
  hostCount,
  identity,
  theme,
  onThemeChange,
  onNavigateList,
  onNavigateSection,
}: {
  view: ViewState;
  hostCount: number;
  identity: LocalIdentity;
  theme: ThemeMode;
  onThemeChange: (next: ThemeMode) => void;
  onNavigateList: () => void;
  onNavigateSection: (section: 'in' | 'backups') => void;
}) {
  const activeSection = resolveActiveSection(view.kind);
  const themeDisplay = resolveThemeDisplay(theme);
  const identitySummary = formatIdentitySummary(identity);

  return (
    <aside className="side">
      <div className="logo">
        <b>
          <Icon name="link" />
        </b>
        <span>SSH 简易连接</span>
      </div>
      <nav className="nav" aria-label="主导航">
        <a
          href="/"
          aria-current={activeSection === 'list' ? 'page' : undefined}
          onClick={event => {
            event.preventDefault();
            onNavigateList();
          }}
        >
          <Icon name="out" />
          我能连的电脑
          <span className="count">{hostCount}</span>
        </a>
        <a
          href="/"
          aria-current={activeSection === 'in' ? 'page' : undefined}
          onClick={event => {
            event.preventDefault();
            onNavigateSection('in');
          }}
        >
          <Icon name="in" />
          别人连我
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
          备份与恢复
        </a>
      </nav>
      <div className="side-foot">
        <div className="me" title={identitySummary.title}>
          <b>这台电脑：{identitySummary.computer}</b>
          {identitySummary.line}
        </div>
        <div className="theme-seg" role="group" aria-label="外观主题">
          <button
            type="button"
            aria-pressed={theme === ''}
            title="外观：自动"
            onClick={() => onThemeChange('')}
          >
            <Icon name="laptop" />
            自动
          </button>
          <button
            type="button"
            aria-pressed={theme === 'light'}
            title="外观：浅色"
            onClick={() => onThemeChange('light')}
          >
            <Icon name="sun" />
            浅色
          </button>
          <button
            type="button"
            aria-pressed={theme === 'dark'}
            title="外观：深色"
            onClick={() => onThemeChange('dark')}
          >
            <Icon name="moon" />
            深色
          </button>
        </div>
        <button
          className="btn sm ghost icon theme-btn-mini"
          type="button"
          aria-label={`切换外观（当前：${themeDisplay.label}）`}
          title={`外观：${themeDisplay.label}`}
          onClick={() => onThemeChange(themeDisplay.next)}
        >
          <Icon name={themeDisplay.miniIcon} />
        </button>
      </div>
    </aside>
  );
}

export function DisconnectedCard({ onRedetect }: { onRedetect: () => void }) {
  return (
    <div className="card s1">
      <div className="os">
        <Icon name="alert" />
      </div>
      <h1>本机服务已退出</h1>
      <p>
        页面关闭 60 秒后程序自动退出。重新双击 <b>SSH 简易连接</b> 即可。
      </p>
      <button type="button" className="btn pri" onClick={onRedetect}>
        重新检测
      </button>
    </div>
  );
}

const PLACEHOLDER_HEADINGS: Record<'in' | 'backups' | 'pair', string> = {
  in: '别人连我',
  backups: '备份与恢复',
  pair: '连一台新电脑',
};

export function PlaceholderView({
  kind,
  onBack,
}: {
  kind: 'in' | 'backups' | 'pair';
  onBack: () => void;
}) {
  return (
    <>
      <div className="ph">
        <h1>{PLACEHOLDER_HEADINGS[kind]}</h1>
      </div>
      <div className="card empty">
        <div className="os">
          <Icon name="info" />
        </div>
        <h2>即将推出</h2>
        <p>此版本先支持我能连的电脑。</p>
        <button type="button" className="btn" onClick={onBack}>
          返回我能连的电脑
        </button>
      </div>
    </>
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
  if (!banner) return null;
  return (
    <div className="banner bad" role="alert">
      <Icon name="alert" />
      <div className="grow">
        <b>{banner.message}</b>
        <div className="acts">
          <button
            type="button"
            className="btn sm"
            onClick={() => onCopyDetail(banner.detail)}
          >
            <Icon name="copy" />
            复制问题详情
          </button>
          <button type="button" className="btn sm ghost" onClick={onDismiss}>
            关闭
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
        aria-label="通知"
      >
        {toasts.map(item => (
          <div className={`toast${item.error ? ' error' : ''}`} key={item.id}>
            <Icon name={item.error ? 'alert' : 'check'} />
            <span>{item.message}</span>
            <button
              type="button"
              aria-label="关闭通知"
              onClick={() => onDismiss(item.id)}
            >
              <Icon name="x" />
            </button>
          </div>
        ))}
      </div>
      <p className="sr" id="live" aria-live="polite">
        {liveText}
      </p>
    </>
  );
}
