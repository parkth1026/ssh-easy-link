import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { ApiError, type ApiClient } from './api';
import {
  DialogStatusNotices,
  extractApiErrorMessage,
  PlanList,
  reportFailureMessage,
  useModalDialogLifecycle,
} from './DialogFields';
import { useI18n } from './i18n';
import { Icon } from './icons';
import type {
  AppErrorBanner,
  BackupDialogState,
  BackupItem,
  ReportRow,
} from './types';
function formatBackupTime(raw: string): string {
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    return raw;
  }
  const now = new Date();
  const hhmm = `${String(parsed.getHours()).padStart(2, '0')}:${String(parsed.getMinutes()).padStart(2, '0')}`;
  const sameYear = parsed.getFullYear() === now.getFullYear();
  const sameDay =
    sameYear &&
    parsed.getMonth() === now.getMonth() &&
    parsed.getDate() === now.getDate();
  if (sameDay) {
    return `今天 ${hhmm}`;
  }
  const mmdd = `${String(parsed.getMonth() + 1).padStart(2, '0')}-${String(parsed.getDate()).padStart(2, '0')}`;
  if (sameYear) {
    return `${mmdd} ${hhmm}`;
  }
  return `${parsed.getFullYear()}-${mmdd} ${hhmm}`;
}

function backupDisplayTitle(item: BackupItem): string {
  if (item.what && item.what.trim().length > 0) {
    return item.what;
  }
  if (item.format === 1) {
    return '旧版备份（v1 格式）';
  }
  return item.files.join('、') || item.id;
}

function BackupRestoreDialog({
  item,
  apiClient,
  onClose,
  onRestored,
  onReportFailure,
  onNotify,
  onError,
}: {
  item: BackupItem;
  apiClient: ApiClient;
  onClose: () => void;
  onRestored: () => Promise<void>;
  onReportFailure: (banner: AppErrorBanner) => void;
  onNotify: (message: string, options?: { error?: boolean }) => void;
  onError: (error: unknown) => void;
}) {
  const { t } = useI18n();
  const planAbortRef = useRef<AbortController | null>(null);
  const applyAbortRef = useRef<AbortController | null>(null);

  const [planning, setPlanning] = useState(true);
  const [planRows, setPlanRows] = useState<ReportRow[]>([]);
  const [needsAdmin, setNeedsAdmin] = useState(false);
  const [planReady, setPlanReady] = useState(false);
  const [applying, setApplying] = useState(false);
  const [generalError, setGeneralError] = useState('');

  const abortAll = useCallback(() => {
    planAbortRef.current?.abort();
    planAbortRef.current = null;
    applyAbortRef.current?.abort();
    applyAbortRef.current = null;
  }, []);

  const {
    dialogRef,
    cancelBtnRef,
    closedRef,
    generationRef,
    didInitRef,
    closeModal,
    handleDialogClose,
  } = useModalDialogLifecycle({
    focusTarget: 'cancel',
    abortRequests: abortAll,
    onClose,
  });

  const fetchRestorePlan = useCallback(async () => {
    const version = ++generationRef.current;
    planAbortRef.current?.abort();
    const controller = new AbortController();
    planAbortRef.current = controller;
    setPlanning(true);
    setPlanReady(false);
    setGeneralError('');

    try {
      const report = await apiClient.restoreBackup(item.id, false, controller.signal);
      if (closedRef.current || controller.signal.aborted || version !== generationRef.current) {
        return;
      }
      if (!report.Success) {
        setGeneralError(reportFailureMessage(report, '恢复未完成。'));
        setPlanRows([]);
        return;
      }
      setPlanRows((report.Rows ?? []).filter(row => row.State === 'PLAN'));
      setNeedsAdmin(report.Meta?.needsAdmin === true);
      setPlanReady(true);
    } catch (error) {
      if (closedRef.current || controller.signal.aborted || version !== generationRef.current) {
        return;
      }
      if (error instanceof ApiError && error.disconnected) return;
      const message = extractApiErrorMessage(error, '无法读取恢复计划。');
      if (message === null) return;
      setGeneralError(message);
      onError(error);
    } finally {
      if (planAbortRef.current === controller) {
        planAbortRef.current = null;
      }
      if (!closedRef.current && !controller.signal.aborted && version === generationRef.current) {
        setPlanning(false);
      }
    }
  }, [apiClient, closedRef, generationRef, item.id, onError]);

  useEffect(() => {
    if (didInitRef.current) return;
    didInitRef.current = true;
    void fetchRestorePlan();
  }, [didInitRef, fetchRestorePlan]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (applying || planning || !planReady) return;

    const version = generationRef.current;
    const controller = new AbortController();
    applyAbortRef.current?.abort();
    applyAbortRef.current = controller;
    setApplying(true);

    try {
      const report = await apiClient.restoreBackup(item.id, true, controller.signal);
      if (closedRef.current || controller.signal.aborted || version !== generationRef.current) {
        return;
      }

      if (!report.Success) {
        const message = reportFailureMessage(report, '恢复未完成。');
        closeModal();
        onReportFailure({ message, detail: JSON.stringify(report, null, 2) });
        return;
      }

      closeModal();
      onNotify('配置已恢复');
      await onRestored().catch(onError);
    } catch (error) {
      if (closedRef.current || controller.signal.aborted || version !== generationRef.current) {
        return;
      }
      if (error instanceof ApiError && error.disconnected) return;
      const message = extractApiErrorMessage(error, '恢复失败，请重试。');
      if (message === null) return;
      setGeneralError(message);
      onError(error);
    } finally {
      if (applyAbortRef.current === controller) {
        applyAbortRef.current = null;
      }
      if (!closedRef.current && !controller.signal.aborted && version === generationRef.current) {
        setApplying(false);
      }
    }
  }

  return (
    <dialog
      id="dlg"
      ref={dialogRef}
      aria-labelledby="dlg-t"
      onCancel={event => {
        event.preventDefault();
        if (!applying) closeModal();
      }}
      onClose={handleDialogClose}
    >
      <form onSubmit={event => void handleSubmit(event)}>
        <header>
          <h2 id="dlg-t">{t(`恢复到「${formatBackupTime(item.time)}」以前？`)}</h2>
        </header>
        <div className="body">
          <PlanList
            planning={planning}
            rows={planRows}
            loadingText="正在核对恢复计划……"
            detailClassName="v"
          />
          <p className="bk-dlg-note">
            {t('仅恢复以上文件（不是系统还原）；恢复前会先备份当前文件。')}
          </p>
          <DialogStatusNotices needsAdmin={needsAdmin} generalError={generalError} />
        </div>
        <footer>
          <button
            ref={cancelBtnRef}
            type="button"
            value="cancel"
            className="btn"
            disabled={applying}
            onClick={closeModal}
          >
            {t('取消')}
          </button>
          <button
            type="submit"
            className="btn pri"
            disabled={applying || planning || !planReady}
          >
            {needsAdmin ? (
              <Icon name="shield" className="i shield" />
            ) : (
              <Icon name="undo" />
            )}
            {t('恢复')}
          </button>
        </footer>
      </form>
    </dialog>
  );
}

function BackupListContent({
  backups,
  loading,
  onSelectRestore,
}: {
  backups: BackupItem[];
  loading: boolean;
  onSelectRestore: (item: BackupItem) => void;
}) {
  const { lang, t } = useI18n();
  if (loading && backups.length === 0) {
    return (
      <div className="card empty">
        <p>{t('正在读取备份记录……')}</p>
      </div>
    );
  }
  if (backups.length === 0) {
    return (
      <div className="card empty">
        <div className="os">
          <Icon name="archive" />
        </div>
        <h2>{t('还没有备份记录')}</h2>
        <p>{t('修改连接或本机 SSH 设置时会自动生成备份。')}</p>
      </div>
    );
  }
  const sep = lang === 'en' ? ', ' : '、';
  return (
    <div className="card">
      {backups.map(item => {
        const canRestore = item.restorable && item.format === 2;
        const rawTitle = backupDisplayTitle(item);
        const displayTitle =
          !item.what && item.format !== 1 ? item.files.join(sep) || item.id : t(rawTitle);
        const subtitle = `${t(formatBackupTime(item.time))} · ${item.files.join(sep)}`;
        return (
          <div className="row" key={item.id}>
            <span className="os">
              <Icon name="file" />
            </span>
            <div className="grow">
              <div className="t">{displayTitle}</div>
              <div className="d">{subtitle}</div>
            </div>
            {canRestore ? (
              <button
                type="button"
                className="btn sm"
                onClick={() => onSelectRestore(item)}
              >
                <Icon name="undo" />
                {t('恢复')}
              </button>
            ) : (
              <span className="pill idle">{t('只能查看')}</span>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function BackupView({
  apiClient,
  errorBanner,
  onReportBanner,
  onAfterRestore,
  onNotify,
  onError,
}: {
  apiClient: ApiClient;
  errorBanner: ReactNode;
  onReportBanner: (banner: AppErrorBanner | null) => void;
  onAfterRestore: () => Promise<void>;
  onNotify: (message: string, options?: { error?: boolean }) => void;
  onError: (error: unknown) => void;
}) {
  const { t } = useI18n();
  const [backups, setBackups] = useState<BackupItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [dialogItem, setDialogItem] = useState<BackupDialogState>(null);
  const [dialogNonce, setDialogNonce] = useState(0);

  const loadGenRef = useRef(0);
  const mountedRef = useRef(true);

  const loadBackups = useCallback(
    async (silent = false) => {
      const gen = ++loadGenRef.current;
      if (!silent) setLoading(true);
      try {
        const res = await apiClient.getBackups();
        if (!mountedRef.current || gen !== loadGenRef.current) return;
        setBackups(res.backups);
      } catch (error) {
        if (!mountedRef.current || gen !== loadGenRef.current) return;
        if (error instanceof DOMException && error.name === 'AbortError') return;
        if (error instanceof ApiError && error.disconnected) return;
        onError(error);
      } finally {
        if (mountedRef.current && gen === loadGenRef.current) {
          setLoading(false);
        }
      }
    },
    [apiClient, onError],
  );

  useEffect(() => {
    mountedRef.current = true;
    void loadBackups(false);
    return () => {
      mountedRef.current = false;
    };
  }, [loadBackups]);

  return (
    <>
      <div className="ph">
        <div>
          <h1>{t('备份与恢复')}</h1>
          <p>{t('每次改文件前都会自动备份。')}</p>
        </div>
      </div>
      {errorBanner}

      <BackupListContent
        backups={backups}
        loading={loading}
        onSelectRestore={item => {
          onReportBanner(null);
          setDialogNonce(prev => prev + 1);
          setDialogItem(item);
        }}
      />

      <p className="bk-note">{t('仅恢复配置文件，不是系统还原。')}</p>

      {dialogItem && (
        <BackupRestoreDialog
          key={`${dialogItem.id}:${dialogNonce}`}
          item={dialogItem}
          apiClient={apiClient}
          onClose={() => setDialogItem(null)}
          onRestored={async () => {
            onReportBanner(null);
            await Promise.all([loadBackups(true), onAfterRestore()]);
          }}
          onReportFailure={onReportBanner}
          onNotify={onNotify}
          onError={onError}
        />
      )}
    </>
  );
}
