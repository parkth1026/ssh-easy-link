import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type ReactNode,
  type SetStateAction,
} from 'react';
import { ApiError, createApiClient, extractHashToken, initialSessionToken, type ApiClient } from './api';
import { deriveFullTestOutcome } from './checks';
import { BackupView } from './BackupView';
import { HostDetailView } from './HostDetailView';
import { HostListView } from './HostListView';
import { useI18n } from './i18n';
import { InboundView } from './InboundView';
import { ManagementDialog } from './ManagementDialog';
import { sortHostsNaturally } from './pairHelpers';
import { PairWorkspace } from './PairWorkspace';
import {
  DisconnectedCard,
  ErrorBanner,
  Sidebar,
  ToastRegion,
} from './ShellViews';
import type {
  ActiveModal,
  AppErrorBanner,
  EngineReport,
  HostDisplayStatus,
  HostFingerprints,
  HostItem,
  LocalIdentity,
  LocalPublicKey,
  ManagementAction,
  QuickCheckResult,
  ThemeMode,
  ToastItem,
  ViewState,
} from './types';

function omitRecordKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) {
    return record;
  }
  const copy = { ...record };
  delete copy[key];
  return copy;
}

function buildErrorBanner(error: unknown): AppErrorBanner {
  const apiErr = error instanceof ApiError ? error : null;
  const message =
    apiErr?.body?.error?.message ??
    (error instanceof Error ? error.message : '操作失败，请重试。');
  const detail = apiErr?.body ? JSON.stringify(apiErr.body, null, 2) : message;
  return { message, detail };
}

function useThemeDocumentSync(theme: ThemeMode): void {
  useLayoutEffect(() => {
    const rootEl = document.documentElement;
    if (theme) {
      rootEl.dataset.theme = theme;
    } else {
      delete rootEl.dataset.theme;
    }
    const meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) {
      meta.setAttribute('content', theme || 'light dark');
    }
  }, [theme]);
}

function useFeedbackState(isDisconnected: () => boolean) {
  const [errorBanner, setErrorBanner] = useState<AppErrorBanner | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [liveText, setLiveText] = useState('');
  const toastIdRef = useRef(0);

  const notify = useCallback(
    (message: string, options: { error?: boolean } = {}) => {
      if (isDisconnected()) return;
      const nextToast: ToastItem = {
        id: ++toastIdRef.current,
        message,
        error: options.error === true,
      };
      setToasts(prev => [...prev.slice(-2), nextToast]);
      setLiveText(message);
    },
    [isDisconnected],
  );

  const reportBanner = useCallback(
    (banner: AppErrorBanner | null) => {
      if (banner && isDisconnected()) return;
      setErrorBanner(banner);
      if (banner) {
        notify(banner.message, { error: true });
      }
    },
    [isDisconnected, notify],
  );

  const handleError = useCallback(
    (error: unknown) => {
      if (isDisconnected()) return;
      if (error instanceof ApiError && error.disconnected) return;
      reportBanner(buildErrorBanner(error));
    },
    [isDisconnected, reportBanner],
  );

  const clearFeedbackForDisconnect = useCallback(() => {
    setToasts([]);
    setLiveText('');
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts(prev => prev.filter(item => item.id !== id));
  }, []);

  return {
    errorBanner,
    setErrorBanner,
    reportBanner,
    toasts,
    liveText,
    notify,
    handleError,
    clearFeedbackForDisconnect,
    dismissToast,
  };
}

function useHostDetailActions({
  apiClient,
  hostsRef,
  publicKeyRef,
  testingRef,
  viewRef,
  isDisconnected,
  updateHosts,
  updateView,
  loadHostsOnly,
  openList,
  setPublicKey,
  setCopiedKey,
  setReports,
  setResults,
  setFingerprints,
  setTestingAliases,
  setErrorBanner,
  notify,
  handleError,
}: {
  apiClient: ApiClient;
  hostsRef: MutableRefObject<HostItem[]>;
  publicKeyRef: MutableRefObject<LocalPublicKey | null>;
  testingRef: MutableRefObject<Set<string>>;
  viewRef: MutableRefObject<ViewState>;
  isDisconnected: () => boolean;
  updateHosts: (next: HostItem[]) => void;
  updateView: (next: ViewState) => void;
  loadHostsOnly: () => Promise<HostItem[]>;
  openList: (announce?: boolean) => Promise<void>;
  setPublicKey: Dispatch<SetStateAction<LocalPublicKey | null>>;
  setCopiedKey: Dispatch<SetStateAction<string>>;
  setReports: Dispatch<SetStateAction<Record<string, EngineReport>>>;
  setResults: Dispatch<SetStateAction<Record<string, QuickCheckResult>>>;
  setFingerprints: Dispatch<SetStateAction<Record<string, HostFingerprints>>>;
  setTestingAliases: Dispatch<SetStateAction<Record<string, boolean>>>;
  setErrorBanner: Dispatch<SetStateAction<AppErrorBanner | null>>;
  notify: (message: string, options?: { error?: boolean }) => void;
  handleError: (error: unknown) => void;
}) {
  const copyText = useCallback(
    async (text: string, key: string) => {
      try {
        const res = await apiClient.writeClipboard(text);
        if (!res.ok) {
          throw new Error(res.message ?? '剪贴板暂时不可用，请手动复制。');
        }
        setCopiedKey(key);
        notify('已复制');
      } catch (error) {
        handleError(error);
      }
    },
    [apiClient, handleError, notify, setCopiedKey],
  );

  const runFullTest = useCallback(
    async (alias: string) => {
      if (testingRef.current.has(alias)) return;
      testingRef.current.add(alias);
      setTestingAliases(prev => ({ ...prev, [alias]: true }));
      setErrorBanner(null);
      try {
        const report = await apiClient.testHost(alias);
        setReports(prev => ({ ...prev, [alias]: report }));
        const outcome = deriveFullTestOutcome(alias, report, hostsRef.current);
        updateHosts(outcome.nextHosts);
        setResults(prev =>
          outcome.quickResult
            ? { ...prev, [alias]: outcome.quickResult }
            : omitRecordKey(prev, alias),
        );
        if (outcome.failureMessage === null) {
          notify('完整测试已完成。');
        } else {
          setErrorBanner({
            message: outcome.failureMessage,
            detail: JSON.stringify(report, null, 2),
          });
        }
      } catch (error) {
        handleError(error);
      } finally {
        testingRef.current.delete(alias);
        setTestingAliases(prev => omitRecordKey(prev, alias));
      }
    },
    [
      apiClient,
      handleError,
      hostsRef,
      notify,
      setErrorBanner,
      setReports,
      setResults,
      setTestingAliases,
      testingRef,
      updateHosts,
    ],
  );

  const handleDialogApplied = useCallback(
    async ({
      action,
      alias,
      newAlias,
    }: {
      action: ManagementAction;
      alias: string;
      newAlias?: string;
    }) => {
      if (isDisconnected()) return;
      if (action === 'remove' || viewRef.current.kind === 'list') {
        await openList(false);
        return;
      }
      const updatedHosts = await loadHostsOnly();
      if (action === 'rename') {
        setReports(prev => omitRecordKey(prev, alias));
        setFingerprints(prev => omitRecordKey(prev, alias));
        const target =
          newAlias && updatedHosts.some(item => item.alias === newAlias) ? newAlias : alias;
        updateView({ kind: 'detail', alias: target });
      }
      if (action === 'edit') {
        await runFullTest(alias);
      }
      if (action === 'repair') {
        setErrorBanner(null);
        setReports(prev => omitRecordKey(prev, alias));
        setResults(prev => ({
          ...prev,
          [alias]: { alias, mode: 'pubkey', state: 'ok' },
        }));
      }
    },
    [
      isDisconnected,
      loadHostsOnly,
      openList,
      runFullTest,
      setErrorBanner,
      setFingerprints,
      setReports,
      setResults,
      updateView,
      viewRef,
    ],
  );

  const handleCopyPublicKey = useCallback(async () => {
    try {
      let key = publicKeyRef.current;
      if (!key?.publicKey) {
        key = await apiClient.getPublicKey();
        publicKeyRef.current = key;
        setPublicKey(key);
      }
      if (!key.publicKey) {
        throw new Error('还没有公钥。');
      }
      await copyText(key.publicKey, 'key');
    } catch (error) {
      handleError(error);
    }
  }, [apiClient, copyText, handleError, publicKeyRef, setPublicKey]);

  const opening = useRef(new Set<string>());
  const handleOpenTerminal = useCallback(
    async (alias: string) => {
      if (opening.current.has(alias)) return;
      opening.current.add(alias);
      try {
        const res = await apiClient.openTerminal(alias);
        if (!res.ok) {
          throw new Error(res.message ?? '无法打开终端。');
        }
        notify(`已打开终端，正在连「${alias}」${res.message ? ' · ' + res.message : ''}`);
      } catch (error) {
        handleError(error);
      } finally {
        opening.current.delete(alias);
      }
    },
    [apiClient, handleError, notify],
  );

  const handleOpenFolder = useCallback(async () => {
    try {
      const res = await apiClient.openFolder();
      if (!res.ok) {
        throw new Error(res.message ?? '无法打开文件夹。');
      }
      notify('已打开 ~/.ssh 文件夹');
    } catch (error) {
      handleError(error);
    }
  }, [apiClient, handleError, notify]);

  const handleFetchFingerprint = useCallback(
    async (alias: string) => {
      try {
        const fp = await apiClient.getFingerprint(alias);
        setFingerprints(prev => ({ ...prev, [alias]: fp }));
      } catch (error) {
        handleError(error);
      }
    },
    [apiClient, handleError, setFingerprints],
  );

  return {
    copyText,
    runFullTest,
    handleDialogApplied,
    handleCopyPublicKey,
    handleOpenTerminal,
    handleOpenFolder,
    handleFetchFingerprint,
  };
}

function MainPageView({
  apiClient,
  identity,
  view,
  hosts,
  results,
  reports,
  fingerprints,
  testingAliases,
  checking,
  loading,
  copiedKey,
  publicKey,
  errorBanner,
  actions,
  onHostAdded,
  onAfterRestore,
  onNotify,
  onReportBanner,
  onError,
  onRedetect,
  onBackToList,
  onCheckAll,
  onOpenPair,
  onOpenDetail,
  onOpenManagement,
}: {
  apiClient: ApiClient;
  identity: LocalIdentity;
  view: ViewState;
  hosts: HostItem[];
  results: Record<string, QuickCheckResult>;
  reports: Record<string, EngineReport>;
  fingerprints: Record<string, HostFingerprints>;
  testingAliases: Record<string, boolean>;
  checking: boolean;
  loading: boolean;
  copiedKey: string;
  publicKey: LocalPublicKey | null;
  errorBanner: ReactNode;
  actions: HostDetailActions;
  onHostAdded: () => Promise<HostItem[]>;
  onAfterRestore: () => Promise<void>;
  onReportBanner: (banner: AppErrorBanner | null) => void;
  onNotify: (message: string, options?: { error?: boolean }) => void;
  onError: (error: unknown) => void;
  onRedetect: () => void;
  onBackToList: () => void;
  onCheckAll: () => void;
  onOpenPair: () => void;
  onOpenDetail: (alias: string) => void;
  onOpenManagement: (action: ManagementAction, alias: string) => void;
}) {
  const { t } = useI18n();
  if (view.kind === 'connecting') {
    return <p role="status">{t('正在连接本机服务…')}</p>;
  }
  if (view.kind === 'disconnected') {
    return <DisconnectedCard view={view} onRedetect={onRedetect} />;
  }

  const selectedHost =
    view.kind === 'detail' ? hosts.find(item => item.alias === view.alias) : undefined;
  if (selectedHost) {
    const running = Boolean(testingAliases[selectedHost.alias]);
    const status: HostDisplayStatus =
      running || checking ? 'checking' : (results[selectedHost.alias]?.state ?? 'idle');
    return (
      <HostDetailView
        host={selectedHost}
        status={status}
        running={running}
        report={reports[selectedHost.alias]}
        fingerprintRecord={fingerprints[selectedHost.alias]}
        copiedKey={copiedKey}
        errorBanner={errorBanner}
        onBack={onBackToList}
        onFullTest={() => void actions.runFullTest(selectedHost.alias)}
        onOpenTerminal={() => void actions.handleOpenTerminal(selectedHost.alias)}
        onCopyText={(text, key) => void actions.copyText(text, key)}
        onFetchFingerprint={() => void actions.handleFetchFingerprint(selectedHost.alias)}
        onOpenManagement={action => onOpenManagement(action, selectedHost.alias)}
      />
    );
  }

  if (view.kind === 'pair') {
    return (
      <>
        {errorBanner}
        <PairWorkspace
          apiClient={apiClient}
          identity={identity}
          hosts={hosts}
          onBackToList={onBackToList}
          onHostAdded={onHostAdded}
          onOpenTerminal={alias => void actions.handleOpenTerminal(alias)}
          onNotify={onNotify}
          onError={onError}
        />
      </>
    );
  }

  if (view.kind === 'in') {
    return (
      <InboundView
        apiClient={apiClient}
        fallbackComputer={identity.computer}
        copiedKey={copiedKey}
        errorBanner={errorBanner}
        onCopyText={(text, key) => void actions.copyText(text, key)}
        onReportBanner={onReportBanner}
        onNotify={onNotify}
        onError={onError}
      />
    );
  }

  if (view.kind === 'backups') {
    return (
      <BackupView
        apiClient={apiClient}
        errorBanner={errorBanner}
        onReportBanner={onReportBanner}
        onAfterRestore={onAfterRestore}
        onNotify={onNotify}
        onError={onError}
      />
    );
  }

  return (
    <HostListView
      hosts={hosts}
      results={results}
      testingAliases={testingAliases}
      checking={checking}
      loading={loading}
      copiedKey={copiedKey}
      publicKey={publicKey}
      errorBanner={errorBanner}
      onCheckAll={onCheckAll}
      onOpenPair={onOpenPair}
      onOpenDetail={onOpenDetail}
      onOpenTerminal={alias => void actions.handleOpenTerminal(alias)}
      onCopyText={(text, key) => void actions.copyText(text, key)}
      onOpenManagement={onOpenManagement}
      onCopyPublicKey={() => void actions.handleCopyPublicKey()}
      onOpenFolder={() => void actions.handleOpenFolder()}
    />
  );
}

interface HostDetailActions {
  copyText: (text: string, key: string) => Promise<void>;
  runFullTest: (alias: string) => Promise<void>;
  handleDialogApplied: (result: {
    action: ManagementAction;
    alias: string;
    newAlias?: string;
  }) => Promise<void>;
  handleCopyPublicKey: () => Promise<void>;
  handleOpenTerminal: (alias: string) => Promise<void>;
  handleOpenFolder: () => Promise<void>;
  handleFetchFingerprint: (alias: string) => Promise<void>;
}

function WorkbenchLayout({
  view,
  hosts,
  results,
  reports,
  fingerprints,
  testingAliases,
  checking,
  loading,
  copiedKey,
  publicKey,
  identity,
  theme,
  errorBanner,
  toasts,
  liveText,
  modal,
  apiClient,
  actions,
  onHostAdded,
  onReportBanner,
  onStopped,
  onThemeChange,
  onRedetect,
  onBackToList,
  onCheckAll,
  onNavigateSection,
  onOpenPair,
  onOpenDetail,
  onOpenManagement,
  onDismissError,
  onDismissToast,
  onCloseModal,
  onNotify,
  onError,
}: {
  view: ViewState;
  hosts: HostItem[];
  results: Record<string, QuickCheckResult>;
  reports: Record<string, EngineReport>;
  fingerprints: Record<string, HostFingerprints>;
  testingAliases: Record<string, boolean>;
  checking: boolean;
  loading: boolean;
  copiedKey: string;
  publicKey: LocalPublicKey | null;
  identity: LocalIdentity;
  theme: ThemeMode;
  errorBanner: AppErrorBanner | null;
  toasts: ToastItem[];
  liveText: string;
  modal: ActiveModal | null;
  apiClient: ApiClient;
  actions: HostDetailActions;
  onHostAdded: () => Promise<HostItem[]>;
  onReportBanner: (banner: AppErrorBanner | null) => void;
  onStopped: () => void;
  onThemeChange: (next: ThemeMode) => void;
  onRedetect: () => void;
  onBackToList: () => void;
  onCheckAll: () => void;
  onNavigateSection: (section: 'in' | 'backups') => void;
  onOpenPair: () => void;
  onOpenDetail: (alias: string) => void;
  onOpenManagement: (action: ManagementAction, alias: string) => void;
  onDismissError: () => void;
  onDismissToast: (id: number) => void;
  onCloseModal: () => void;
  onNotify: (message: string, options?: { error?: boolean }) => void;
  onError: (error: unknown) => void;
}) {
  const [restoreRevision, setRestoreRevision] = useState(0);
  const listBusy = loading || checking;
  const bannerNode = (
    <ErrorBanner
      banner={view.kind === 'disconnected' ? null : errorBanner}
      onCopyDetail={detail => void actions.copyText(detail, 'error')}
      onDismiss={onDismissError}
    />
  );

  return (
    <>
      <div className="app">
        <Sidebar
          apiClient={apiClient}
          restoreRevision={restoreRevision}
          onNotify={onNotify}
          view={view}
          hosts={hosts}
          results={results}
          testingAliases={testingAliases}
          listBusy={listBusy}
          hostCount={hosts.length}
          identity={identity}
          theme={theme}
          onStopped={onStopped}
          onThemeChange={onThemeChange}
          onNavigateList={() => {
            if (view.kind === 'disconnected') return;
            if (view.kind === 'list' && listBusy) return;
            onBackToList();
          }}
          onNavigateSection={section => {
            if (view.kind === 'disconnected') return;
            onNavigateSection(section);
          }}
          onOpenDetail={alias => {
            if (view.kind === 'disconnected') return;
            onOpenDetail(alias);
          }}
          onOpenTerminal={alias => {
            if (view.kind === 'disconnected') return;
            void actions.handleOpenTerminal(alias);
          }}
        />
        <main className="main" id="main">
          <div className="page">
            <MainPageView
              apiClient={apiClient}
              identity={identity}
              view={view}
              hosts={hosts}
              results={results}
              reports={reports}
              fingerprints={fingerprints}
              testingAliases={testingAliases}
              checking={checking}
              loading={loading}
              copiedKey={copiedKey}
              publicKey={publicKey}
              errorBanner={bannerNode}
              actions={actions}
              onHostAdded={onHostAdded}
              onAfterRestore={async () => {
                setRestoreRevision(previous => previous + 1);
                await onHostAdded();
              }}
              onReportBanner={onReportBanner}
              onNotify={onNotify}
              onError={onError}
              onRedetect={onRedetect}
              onBackToList={onBackToList}
              onCheckAll={onCheckAll}
              onOpenPair={onOpenPair}
              onOpenDetail={onOpenDetail}
              onOpenManagement={onOpenManagement}
            />
          </div>
        </main>
      </div>

      <ToastRegion toasts={toasts} liveText={liveText} onDismiss={onDismissToast} />

      {modal && view.kind !== 'disconnected' && (
        <ManagementDialog
          key={modal.id}
          modal={modal}
          apiClient={apiClient}
          onClose={onCloseModal}
          onNotify={onNotify}
          onApplied={actions.handleDialogApplied}
          onError={onError}
        />
      )}
    </>
  );
}

function useHostInventory({
  apiClient,
  listVersionRef,
  isDisconnected,
  updateView,
  setCopiedKey,
  setErrorBanner,
  notify,
  handleError,
}: {
  apiClient: ApiClient;
  listVersionRef: MutableRefObject<number>;
  isDisconnected: () => boolean;
  updateView: (next: ViewState) => void;
  setCopiedKey: Dispatch<SetStateAction<string>>;
  setErrorBanner: Dispatch<SetStateAction<AppErrorBanner | null>>;
  notify: (message: string, options?: { error?: boolean }) => void;
  handleError: (error: unknown) => void;
}) {
  const [hosts, setHosts] = useState<HostItem[]>([]);
  const [results, setResults] = useState<Record<string, QuickCheckResult>>({});
  const [identity, setIdentity] = useState<LocalIdentity>({});
  const [publicKey, setPublicKey] = useState<LocalPublicKey | null>(null);
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);

  const hostsRef = useRef<HostItem[]>([]);
  const publicKeyRef = useRef<LocalPublicKey | null>(null);

  const updateHosts = useCallback((next: HostItem[]) => {
    const sorted = sortHostsNaturally(next);
    hostsRef.current = sorted;
    setHosts(sorted);
  }, []);

  const loadHostsOnly = useCallback(async (): Promise<HostItem[]> => {
    const payload = await apiClient.getHosts();
    const fetched = payload.hosts;
    updateHosts(fetched);
    const validAliases = new Set(fetched.map(item => item.alias));
    setResults(prev => {
      if (Object.keys(prev).every(alias => validAliases.has(alias))) return prev;
      const next: Record<string, QuickCheckResult> = {};
      for (const [alias, res] of Object.entries(prev)) {
        if (validAliases.has(alias)) next[alias] = res;
      }
      return next;
    });
    return fetched;
  }, [apiClient, updateHosts]);

  const loadCachedPublicKey = useCallback(async (): Promise<LocalPublicKey | null> => {
    if (publicKeyRef.current) return publicKeyRef.current;
    const loaded = await apiClient.getPublicKey().catch(() => null);
    if (loaded) publicKeyRef.current = loaded;
    return loaded;
  }, [apiClient]);

  const runQuickCheck = useCallback(
    async (requestVersion: number, currentHosts: HostItem[], announce: boolean) => {
      if (currentHosts.length === 0) {
        if (announce) notify('检查完成：0 台电脑');
        return;
      }
      setChecking(true);
      setErrorBanner(null);
      try {
        const payload = await apiClient.quickCheck();
        if (requestVersion !== listVersionRef.current || isDisconnected()) return;
        const mapped: Record<string, QuickCheckResult> = {};
        for (const item of payload.results) mapped[item.alias] = item;
        setResults(mapped);
        if (announce) notify(`检查完成：${payload.results.length} 台电脑`);
      } catch (error) {
        if (requestVersion === listVersionRef.current) handleError(error);
      } finally {
        setChecking(false);
      }
    },
    [apiClient, handleError, isDisconnected, listVersionRef, notify, setErrorBanner],
  );

  const fetchListSnapshot = useCallback(
    async (requestVersion: number, includeIdentity: boolean): Promise<HostItem[] | null> => {
      updateView({ kind: 'list' });
      setErrorBanner(null);
      setCopiedKey('');
      setLoading(true);
      try {
        const [me, hostsList, keyInfo] = await Promise.all([
          includeIdentity ? apiClient.getIdentity() : Promise.resolve(null),
          loadHostsOnly(),
          loadCachedPublicKey(),
        ]);
        if (requestVersion !== listVersionRef.current || isDisconnected()) return null;
        if (me) setIdentity(me);
        setPublicKey(keyInfo);
        return hostsList;
      } finally {
        setLoading(false);
      }
    },
    [
      apiClient,
      isDisconnected,
      listVersionRef,
      loadCachedPublicKey,
      loadHostsOnly,
      setCopiedKey,
      setErrorBanner,
      updateView,
    ],
  );

  const openList = useCallback(
    async (announce = false) => {
      const requestVersion = ++listVersionRef.current;
      try {
        const hostsList = await fetchListSnapshot(requestVersion, false);
        if (!hostsList) return;
        await runQuickCheck(requestVersion, hostsList, announce);
      } catch (error) {
        if (requestVersion === listVersionRef.current) handleError(error);
      }
    },
    [fetchListSnapshot, handleError, listVersionRef, runQuickCheck],
  );

  return {
    hosts,
    results,
    setResults,
    identity,
    setIdentity,
    publicKey,
    setPublicKey,
    loading,
    checking,
    hostsRef,
    publicKeyRef,
    updateHosts,
    loadHostsOnly,
    runQuickCheck,
    fetchListSnapshot,
    openList,
  };
}

const retryDelays = [1000, 2000, 4000];

export function App() {
  const { t } = useI18n();
  const [stopped, setStopped] = useState(false);
  const [view, setView] = useState<ViewState>({ kind: 'connecting' });
  const [reports, setReports] = useState<Record<string, EngineReport>>({});
  const [fingerprints, setFingerprints] = useState<Record<string, HostFingerprints>>({});
  const [testingAliases, setTestingAliases] = useState<Record<string, boolean>>({});
  const [theme, setTheme] = useState<ThemeMode>('');
  const [copiedKey, setCopiedKey] = useState('');
  const [modal, setModal] = useState<ActiveModal | null>(null);

  const viewRef = useRef<ViewState>(view);
  const testingRef = useRef<Set<string>>(new Set());
  const initGenRef = useRef(0);
  const initializingRef = useRef(false);
  const listVersionRef = useRef(0);
  const modalIdRef = useRef(0);
  const heartbeatRef = useRef<number | null>(null);
  const retryTimer = useRef<number | undefined>(undefined);
  const retryCount = useRef(0);
  const connectedAt = useRef<number | null>(null);
  const apiClientRef = useRef<ApiClient | null>(null);

  const updateView = useCallback((next: ViewState) => {
    viewRef.current = next;
    setView(next);
  }, []);

  const isDisconnected = useCallback(() => viewRef.current.kind === 'disconnected', []);
  const feedback = useFeedbackState(isDisconnected);
  const { setErrorBanner, notify, handleError, clearFeedbackForDisconnect } = feedback;

  const stopLifecycle = useCallback(() => {
    initGenRef.current += 1;
    listVersionRef.current += 1;
    initializingRef.current = false;
    window.clearTimeout(retryTimer.current);
    if (heartbeatRef.current !== null) {
      window.clearInterval(heartbeatRef.current);
      heartbeatRef.current = null;
    }
    apiClientRef.current?.stopWatch();
  }, []);

  const enterDisconnected = useCallback((reason: 'auth' | 'network') => {
    stopLifecycle();
    if (connectedAt.current !== null && performance.now() - connectedAt.current >= 10_000) {
      retryCount.current = 0;
    }
    connectedAt.current = null;
    const canRetry = reason === 'network' && retryCount.current < retryDelays.length;
    testingRef.current.clear();
    setTestingAliases({});
    setModal(null);
    clearFeedbackForDisconnect();
    updateView({ kind: 'disconnected', reason, retry: canRetry ? 'waiting' : 'idle' });
  }, [clearFeedbackForDisconnect, stopLifecycle, updateView]);

  if (apiClientRef.current === null) {
    apiClientRef.current = createApiClient(initialSessionToken(), enterDisconnected);
  }
  const apiClient = apiClientRef.current;

  useThemeDocumentSync(theme);

  const {
    hosts,
    results,
    setResults,
    identity,
    setIdentity,
    publicKey,
    setPublicKey,
    loading,
    checking,
    hostsRef,
    publicKeyRef,
    updateHosts,
    loadHostsOnly,
    runQuickCheck,
    fetchListSnapshot,
    openList,
  } = useHostInventory({
    apiClient,
    listVersionRef,
    isDisconnected,
    updateView,
    setCopiedKey,
    setErrorBanner,
    notify,
    handleError,
  });

  const initialize = useCallback(async () => {
    if (initializingRef.current) return;
    if (apiClient.isTokenBad()) {
      enterDisconnected('auth');
      return;
    }
    window.clearTimeout(retryTimer.current);
    if (viewRef.current.kind === 'disconnected') {
      updateView({ ...viewRef.current, retry: 'checking' });
    }
    const gen = ++initGenRef.current;
    initializingRef.current = true;
    let activeListVersion: number | null = null;
    try {
      await apiClient.session('open');
      if (initGenRef.current !== gen) return;
      connectedAt.current = performance.now();
      apiClient.startWatch();
      if (heartbeatRef.current !== null) window.clearInterval(heartbeatRef.current);
      heartbeatRef.current = window.setInterval(() => {
        if (!isDisconnected() && !apiClient.isWatching()) {
          void apiClient.session('heartbeat').catch(() => {});
        }
      }, 2500);

      const requestVersion = ++listVersionRef.current;
      activeListVersion = requestVersion;
      const hostsList = await fetchListSnapshot(requestVersion, true);
      if (initGenRef.current !== gen || !hostsList) return;
      await runQuickCheck(requestVersion, hostsList, false);
    } catch (error) {
      if (initGenRef.current !== gen) return;
      if (activeListVersion === null) {
        enterDisconnected(apiClient.isTokenBad() ? 'auth' : 'network');
      } else if (activeListVersion === listVersionRef.current) {
        handleError(error);
      }
    } finally {
      if (initGenRef.current === gen) initializingRef.current = false;
    }
  }, [
    apiClient,
    enterDisconnected,
    fetchListSnapshot,
    handleError,
    isDisconnected,
    runQuickCheck,
    updateView,
  ]);

  useEffect(() => {
    if (view.kind !== 'disconnected' || view.retry !== 'waiting') return;
    retryTimer.current = window.setTimeout(() => {
      retryCount.current += 1;
      void initialize();
    }, retryDelays[retryCount.current]);
    return () => window.clearTimeout(retryTimer.current);
  }, [view, initialize]);

  useEffect(() => {
    if (stopped) return;
    void initialize();
    const onPageHide = () => {
      stopLifecycle();
      apiClient.sendCloseKeepalive();
    };
    const restart = () => {
      stopLifecycle();
      retryCount.current = 0;
      setModal(null);
      updateView({ kind: 'connecting' });
      void initialize();
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) restart();
    };
    const onHashChange = () => {
      const supplied = extractHashToken();
      if (supplied === null) return;
      apiClient.setToken(supplied);
      restart();
    };
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('hashchange', onHashChange);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('hashchange', onHashChange);
      stopLifecycle();
    };
  }, [apiClient, initialize, stopLifecycle, stopped, updateView]);
  const actions = useHostDetailActions({
    apiClient,
    hostsRef,
    publicKeyRef,
    testingRef,
    viewRef,
    isDisconnected,
    updateHosts,
    updateView,
    loadHostsOnly,
    openList,
    setPublicKey,
    setCopiedKey,
    setReports,
    setResults,
    setFingerprints,
    setTestingAliases,
    setErrorBanner,
    notify,
    handleError,
  });

  const navigateBackToList = () => {
    void openList(false);
    window.scrollTo({ top: 0 });
  };

  if (stopped) {
    return <main className="card s1"><h1>{t('程序已退出')}</h1><p>{t('可以关闭此页面。')}</p></main>;
  }

  return (
    <WorkbenchLayout
      onStopped={() => {
        stopLifecycle();
        setStopped(true);
      }}
      view={view}
      hosts={hosts}
      results={results}
      reports={reports}
      fingerprints={fingerprints}
      testingAliases={testingAliases}
      checking={checking}
      loading={loading}
      copiedKey={copiedKey}
      publicKey={publicKey}
      identity={identity}
      theme={theme}
      errorBanner={feedback.errorBanner}
      toasts={feedback.toasts}
      liveText={feedback.liveText}
      modal={modal}
      apiClient={apiClient}
      actions={actions}
      onHostAdded={loadHostsOnly}
      onReportBanner={feedback.reportBanner}
      onThemeChange={setTheme}
      onRedetect={() => void initialize()}
      onBackToList={navigateBackToList}
      onCheckAll={() => void openList(true)}
      onNavigateSection={section => {
        listVersionRef.current += 1;
        setErrorBanner(null);
        setCopiedKey('');
        setModal(null);
        updateView({ kind: section });
        window.scrollTo({ top: 0 });
      }}
      onOpenPair={() => {
        listVersionRef.current += 1;
        setErrorBanner(null);
        setCopiedKey('');
        updateView({ kind: 'pair' });
        window.scrollTo({ top: 0 });
      }}
      onOpenDetail={alias => {
        if (!hostsRef.current.some(item => item.alias === alias)) return;
        listVersionRef.current += 1;
        setErrorBanner(null);
        setCopiedKey('');
        updateView({ kind: 'detail', alias });
        window.scrollTo({ top: 0 });
      }}
      onOpenManagement={(action, alias) => {
        const target = hostsRef.current.find(item => item.alias === alias);
        if (target) setModal({ id: ++modalIdRef.current, action, host: target });
      }}
      onDismissError={() => setErrorBanner(null)}
      onDismissToast={feedback.dismissToast}
      onCloseModal={() => setModal(null)}
      onNotify={notify}
      onError={handleError}
    />
  );
}
