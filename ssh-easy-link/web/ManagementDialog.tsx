import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type MutableRefObject,
} from 'react';
import { ApiError, type ApiClient } from './api';
import {
  DialogModalShell,
  extractApiErrorMessage,
  reportFailureMessage,
  useModalDialogLifecycle,
  type DialogDraft,
  type FieldKey,
} from './DialogFields';
import { formatClipboardFailure, parsePortToken } from './pairHelpers';
import type {
  ActiveModal,
  ApiErrorEnvelope,
  EngineReport,
  HostFingerprints,
  HostItem,
  ManagementAction,
  ReportRow,
} from './types';

interface DialogLabels {
  title: string | ((host: HostItem) => string);
  confirmText: string;
  cancelText: string;
}

const DIALOG_LABELS: Record<ManagementAction, DialogLabels> = {
  rename: { title: '给这台电脑改名', confirmText: '改名', cancelText: '取消' },
  edit: { title: '修改对方连接信息', confirmText: '保存并测试', cancelText: '取消' },
  retrust: { title: '对方电脑的身份变了', confirmText: '信任新身份', cancelText: '先不连' },
  remove: { title: host => `删除「${host.alias}」？`, confirmText: '删除', cancelText: '取消' },
  adopt: {
    title: host => `交给本程序管理「${host.alias}」？`,
    confirmText: '交给本程序管理',
    cancelText: '取消',
  },
  repair: {
    title: host => `重新配对「${host.alias}」`,
    confirmText: '开始重新配对',
    cancelText: '取消',
  },
};

function resolveSupportedField(action: ManagementAction, raw?: string): FieldKey | null {
  const mapped: FieldKey | null =
    raw === 'host' || raw === 'ip'
      ? 'ip'
      : raw === 'newAlias' || raw === 'port' || raw === 'user'
        ? raw
        : null;
  if (!mapped) return null;
  if (action === 'rename' && mapped === 'newAlias') return mapped;
  if (action === 'edit' && (mapped === 'ip' || mapped === 'port' || mapped === 'user')) {
    return mapped;
  }
  return null;
}

interface ReviewedPlan {
  version: number;
  body: Record<string, unknown>;
}

interface ParsedErrorState {
  fieldErrors: Partial<Record<FieldKey, string>>;
  generalError: string;
  reportUnhandled: boolean;
}

function parseDialogApiError(action: ManagementAction, error: unknown): ParsedErrorState | null {
  const fallback = extractApiErrorMessage(error, '操作没有完成，请重新核对。');
  if (fallback === null) return null;
  const apiErr = error instanceof ApiError ? error : null;
  const body: ApiErrorEnvelope = apiErr?.body ?? {};
  const entries = Object.entries(body.error?.fields ?? {});
  const fieldErrors: Partial<Record<FieldKey, string>> = {};
  let handledCount = 0;

  for (const [rawKey, msg] of entries) {
    const mapped = resolveSupportedField(action, rawKey);
    if (mapped) {
      fieldErrors[mapped] = String(msg) || '请输入有效值。';
      handledCount += 1;
    }
  }

  let generalError = '';
  if (entries.length === 0 || handledCount !== entries.length) {
    const metaField = resolveSupportedField(action, body.Meta?.field);
    if (metaField) {
      fieldErrors[metaField] = fallback;
    } else {
      generalError = fallback;
    }
  }

  return {
    fieldErrors,
    generalError,
    reportUnhandled: !apiErr?.status,
  };
}

function buildEditParams(
  ip: string,
  portText: string,
  user: string,
): { body: Record<string, unknown> | null; portInvalid: boolean } {
  const numeric = parsePortToken(portText);
  if (numeric === null) {
    return { body: null, portInvalid: true };
  }
  return { body: { ip, port: numeric, user }, portInvalid: false };
}

function buildCurrentParams(
  action: ManagementAction,
  draft: Pick<DialogDraft, 'newAlias' | 'ip' | 'portText' | 'user' | 'revokeRemote'>,
  fingerprints: HostFingerprints | null,
): { body: Record<string, unknown> | null; portInvalid?: boolean } {
  switch (action) {
    case 'rename':
      return { body: { newAlias: draft.newAlias } };
    case 'edit':
      return buildEditParams(draft.ip, draft.portText, draft.user);
    case 'retrust':
      return { body: fingerprints?.new ? { fingerprint: fingerprints.new } : null };
    case 'remove':
      return { body: { revokeRemote: draft.revokeRemote } };
    case 'adopt':
    case 'repair':
      return { body: {} };
  }
}

function interpretPlanReport(
  action: ManagementAction,
  report: EngineReport,
):
  | { ok: true; rows: ReportRow[]; needsAdmin: boolean }
  | { ok: false; fieldErrors: Partial<Record<FieldKey, string>>; generalError: string } {
  const rows = report.Rows?.filter(row => row.State === 'PLAN') ?? [];
  const valid =
    report.SchemaVersion === 2 &&
    report.Executed === false &&
    report.Success === true &&
    !report.Rows?.some(row => row.State === 'FAIL') &&
    rows.length > 0;
  if (!valid) {
    const metaKey = resolveSupportedField(action, report.Meta?.field);
    const msg = reportFailureMessage(report);
    return metaKey
      ? { ok: false, fieldErrors: { [metaKey]: msg }, generalError: '' }
      : { ok: false, fieldErrors: {}, generalError: msg };
  }
  return { ok: true, rows, needsAdmin: report.Meta?.needsAdmin === true };
}

function interpretApplyReport(report: EngineReport): string | null {
  const succeeded =
    report.SchemaVersion === 2 &&
    report.Executed === true &&
    report.Success === true &&
    !report.Rows?.some(row => row.State === 'FAIL');
  return succeeded ? null : reportFailureMessage(report);
}

function buildApplyPayload(
  action: ManagementAction,
  reviewedBody: Record<string, unknown>,
  repairPassword: string,
): Record<string, unknown> {
  if (action === 'repair') {
    return { ...reviewedBody, password: repairPassword, apply: true };
  }
  return { ...reviewedBody, apply: true };
}

type ApplyAttemptOutcome =
  | { kind: 'aborted' }
  | { kind: 'report_failure'; message: string }
  | { kind: 'success'; newAlias?: string }
  | { kind: 'api_error'; error: unknown };

async function executeDialogApplyAttempt({
  apiClient,
  alias,
  action,
  snapshotBody,
  repairPassword,
  signal,
}: {
  apiClient: ApiClient;
  alias: string;
  action: ManagementAction;
  snapshotBody: Record<string, unknown>;
  repairPassword: string;
  signal: AbortSignal;
}): Promise<ApplyAttemptOutcome> {
  try {
    const applyBody = buildApplyPayload(action, snapshotBody, repairPassword);
    const result = await apiClient.changeHost(alias, action, applyBody, signal);
    if (signal.aborted) {
      return { kind: 'aborted' };
    }
    const failure = interpretApplyReport(result);
    if (failure !== null) {
      return { kind: 'report_failure', message: failure };
    }
    const newAlias =
      typeof snapshotBody.newAlias === 'string' ? snapshotBody.newAlias : undefined;
    return { kind: 'success', newAlias };
  } catch (error) {
    if (signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) {
      return { kind: 'aborted' };
    }
    return { kind: 'api_error', error };
  }
}

function useDialogPlanRunner({
  action,
  alias,
  apiClient,
  closedRef,
  generationRef,
  planAbortRef,
  abortPlan,
  applyApiError,
  setReviewed,
  setPlanRows,
  setNeedsAdmin,
  setFieldErrors,
  setGeneralError,
  setPlanning,
}: {
  action: ManagementAction;
  alias: string;
  apiClient: ApiClient;
  closedRef: MutableRefObject<boolean>;
  generationRef: MutableRefObject<number>;
  planAbortRef: MutableRefObject<AbortController | null>;
  abortPlan: () => void;
  applyApiError: (error: unknown) => void;
  setReviewed: (next: ReviewedPlan | null) => void;
  setPlanRows: (next: ReportRow[]) => void;
  setNeedsAdmin: (next: boolean) => void;
  setFieldErrors: (next: Partial<Record<FieldKey, string>>) => void;
  setGeneralError: (next: string) => void;
  setPlanning: (next: boolean) => void;
}) {
  return useCallback(
    async (body: Record<string, unknown> | null, portInvalid?: boolean) => {
      abortPlan();
      const version = ++generationRef.current;
      setReviewed(null);
      setPlanRows([]);
      setNeedsAdmin(false);
      setFieldErrors(portInvalid ? { port: '端口范围 1–65535。' } : {});
      setGeneralError('');
      if (portInvalid || !body) return;

      const controller = new AbortController();
      planAbortRef.current = controller;
      setPlanning(true);
      try {
        const report = await apiClient.changeHost(
          alias,
          action,
          { ...body, apply: false },
          controller.signal,
        );
        if (controller.signal.aborted || closedRef.current || generationRef.current !== version) {
          return;
        }
        const evaluated = interpretPlanReport(action, report);
        if (!evaluated.ok) {
          setFieldErrors(evaluated.fieldErrors);
          setGeneralError(evaluated.generalError);
          return;
        }
        setPlanRows(evaluated.rows);
        setNeedsAdmin(evaluated.needsAdmin);
        setReviewed({ version, body });
      } catch (error) {
        if (
          (error instanceof DOMException && error.name === 'AbortError') ||
          controller.signal.aborted ||
          closedRef.current ||
          generationRef.current !== version
        ) {
          return;
        }
        applyApiError(error);
      } finally {
        if (planAbortRef.current === controller) {
          planAbortRef.current = null;
        }
        if (!closedRef.current && generationRef.current === version) {
          setPlanning(false);
        }
      }
    },
    [
      abortPlan,
      action,
      alias,
      apiClient,
      applyApiError,
      closedRef,
      generationRef,
      planAbortRef,
      setFieldErrors,
      setGeneralError,
      setNeedsAdmin,
      setPlanRows,
      setPlanning,
      setReviewed,
    ],
  );
}

function useInitialDialogPlan({
  action,
  host,
  apiClient,
  didInitRef,
  closedRef,
  setFingerprints,
  setGeneralError,
  runPlan,
  applyApiError,
}: {
  action: ManagementAction;
  host: HostItem;
  apiClient: ApiClient;
  didInitRef: MutableRefObject<boolean>;
  closedRef: MutableRefObject<boolean>;
  setFingerprints: (next: HostFingerprints | null) => void;
  setGeneralError: (next: string) => void;
  runPlan: (body: Record<string, unknown> | null, portInvalid?: boolean) => Promise<void>;
  applyApiError: (error: unknown) => void;
}): void {
  useEffect(() => {
    if (didInitRef.current) return;
    didInitRef.current = true;
    if (action === 'retrust') {
      void (async () => {
        try {
          const fp = await apiClient.getFingerprint(host.alias);
          if (closedRef.current) return;
          setFingerprints(fp);
          if (typeof fp.new !== 'string' || !fp.new) {
            setGeneralError('无法读取对方当前身份，不能继续。');
            return;
          }
          await runPlan({ fingerprint: fp.new });
        } catch (error) {
          if (
            !closedRef.current &&
            !(error instanceof DOMException && error.name === 'AbortError')
          ) {
            applyApiError(error);
          }
        }
      })();
      return;
    }

    const initial = buildCurrentParams(
      action,
      {
        newAlias: host.alias,
        ip: host.ip,
        portText: String(host.port),
        user: host.user,
        revokeRemote: true,
      },
      null,
    );
    void runPlan(initial.body, initial.portInvalid);
  }, [
    action,
    apiClient,
    applyApiError,
    closedRef,
    didInitRef,
    host,
    runPlan,
    setFingerprints,
    setGeneralError,
  ]);
}

export interface ManagementDialogProps {
  modal: ActiveModal;
  apiClient: ApiClient;
  onClose: () => void;
  onNotify: (message: string, options?: { error?: boolean }) => void;
  onApplied: (result: {
    action: ManagementAction;
    alias: string;
    newAlias?: string;
  }) => Promise<void>;
  onError: (error: unknown) => void;
}

export function ManagementDialog({
  modal,
  apiClient,
  onClose,
  onNotify,
  onApplied,
  onError,
}: ManagementDialogProps) {
  const { host, action } = modal;
  const config = DIALOG_LABELS[action];
  const headingText = typeof config.title === 'function' ? config.title(host) : config.title;
  const destructive = action === 'retrust' || action === 'remove';

  const firstInputRef = useRef<HTMLInputElement | null>(null);
  const planAbortRef = useRef<AbortController | null>(null);
  const applyAbortRef = useRef<AbortController | null>(null);
  const [draft, setDraft] = useState<DialogDraft>(() => ({
    newAlias: host.alias,
    ip: host.ip,
    portText: String(host.port),
    user: host.user,
    revokeRemote: true,
    trustChecked: false,
    showPassword: false,
    repairPassword: '',
  }));
  const copyAttempt = useRef(0);
  const [copyMessage, setCopyMessage] = useState('');
  const [fingerprints, setFingerprints] = useState<HostFingerprints | null>(null);
  const [planning, setPlanning] = useState(false);
  const [planRows, setPlanRows] = useState<ReportRow[]>([]);
  const [needsAdmin, setNeedsAdmin] = useState(false);
  const [reviewed, setReviewed] = useState<ReviewedPlan | null>(null);
  const [applying, setApplying] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<FieldKey, string>>>({});
  const [generalError, setGeneralError] = useState('');
  const [focusInputNonce, setFocusInputNonce] = useState(0);

  const patchDraft = useCallback((patch: Partial<DialogDraft>) => {
    setDraft(prev => ({ ...prev, ...patch }));
  }, []);

  const abortPlan = useCallback(() => {
    planAbortRef.current?.abort();
    planAbortRef.current = null;
  }, []);

  const abortRequests = useCallback(() => {
    abortPlan();
    const activeApply = applyAbortRef.current;
    applyAbortRef.current = null;
    if (activeApply) {
      activeApply.abort();
      if (action === 'repair') {
        void apiClient.pairCancel().catch(() => {});
      }
    }
  }, [abortPlan, action, apiClient]);

  const focusTarget =
    action === 'rename' || action === 'edit' || action === 'repair' ? 'input' : 'cancel';
  const {
    dialogRef,
    cancelBtnRef,
    closedRef,
    generationRef,
    didInitRef,
    closeModal,
    handleDialogClose,
  } = useModalDialogLifecycle({
    focusTarget,
    initialFocusRef: firstInputRef,
    abortRequests,
    onClose,
  });

  const applyApiError = useCallback(
    (error: unknown) => {
      const parsed = parseDialogApiError(action, error);
      if (!parsed) return;
      setFieldErrors(parsed.fieldErrors);
      setGeneralError(parsed.generalError);
      if (parsed.reportUnhandled) onError(error);
    },
    [action, onError],
  );

  const runPlan = useDialogPlanRunner({
    action,
    alias: host.alias,
    apiClient,
    closedRef,
    generationRef,
    planAbortRef,
    abortPlan,
    applyApiError,
    setReviewed,
    setPlanRows,
    setNeedsAdmin,
    setFieldErrors,
    setGeneralError,
    setPlanning,
  });

  useLayoutEffect(() => {
    if (focusInputNonce > 0 && !applying) {
      firstInputRef.current?.focus({ preventScroll: true });
    }
  }, [applying, focusInputNonce]);

  useInitialDialogPlan({
    action,
    host,
    apiClient,
    didInitRef,
    closedRef,
    setFingerprints,
    setGeneralError,
    runPlan,
    applyApiError,
  });

  const confirmDisabled =
    applying ||
    !reviewed ||
    reviewed.version !== generationRef.current ||
    (action === 'retrust' && !draft.trustChecked) ||
    (action === 'repair' && draft.repairPassword.length === 0);

  async function copyFreshFingerprint() {
    if (!fingerprints?.new || closedRef.current) return;
    const attempt = ++copyAttempt.current;
    setCopyMessage('');
    try {
      const result = await apiClient.writeClipboard(fingerprints.new);
      if (closedRef.current || attempt !== copyAttempt.current) return;
      setCopyMessage(result.ok ? '已复制到剪贴板' : formatClipboardFailure(result));
    } catch (error) {
      if (closedRef.current || attempt !== copyAttempt.current) return;
      const parsed = parseDialogApiError(action, error);
      if (!parsed) return;
      setCopyMessage(parsed.generalError);
      if (parsed.reportUnhandled) onError(error);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (confirmDisabled || !reviewed) return;

    const current = buildCurrentParams(action, draft, fingerprints);
    if (
      current.portInvalid ||
      !current.body ||
      JSON.stringify(current.body) !== JSON.stringify(reviewed.body)
    ) {
      void runPlan(current.body, current.portInvalid);
      return;
    }

    const snapshot = reviewed;
    const controller = new AbortController();
    applyAbortRef.current?.abort();
    applyAbortRef.current = controller;
    setApplying(true);
    const outcome = await executeDialogApplyAttempt({
      apiClient,
      alias: host.alias,
      action,
      snapshotBody: snapshot.body,
      repairPassword: draft.repairPassword,
      signal: controller.signal,
    });
    if (applyAbortRef.current === controller) {
      applyAbortRef.current = null;
    }
    if (!closedRef.current && snapshot.version === generationRef.current) setApplying(false);
    if (outcome.kind === 'aborted' || closedRef.current || snapshot.version !== generationRef.current) {
      return;
    }
    if (outcome.kind === 'report_failure') {
      if (action === 'repair') {
        patchDraft({ repairPassword: '' });
        setGeneralError(outcome.message);
        setFocusInputNonce(prev => prev + 1);
      } else {
        setReviewed(null);
        setGeneralError(outcome.message);
      }
      return;
    }
    if (outcome.kind === 'api_error') {
      if (action === 'repair') {
        patchDraft({ repairPassword: '' });
        setFocusInputNonce(prev => prev + 1);
      } else {
        setReviewed(null);
      }
      applyApiError(outcome.error);
      return;
    }

    closeModal();
    onNotify('改动已完成');
    await onApplied({ action, alias: host.alias, newAlias: outcome.newAlias }).catch(onError);
  }

  return (
    <DialogModalShell
      dialogRef={dialogRef}
      firstInputRef={firstInputRef}
      cancelBtnRef={cancelBtnRef}
      action={action}
      host={host}
      headingText={headingText}
      cancelText={config.cancelText}
      confirmText={config.confirmText}
      destructive={destructive}
      confirmDisabled={confirmDisabled}
      applying={applying}
      planning={planning}
      planRows={planRows}
      needsAdmin={needsAdmin}
      generalError={generalError}
      draft={draft}
      fingerprints={fingerprints}
      fieldErrors={fieldErrors}
      onDialogCancel={() => {
        if (!applying) closeModal();
      }}
      onDialogClose={handleDialogClose}
      onSubmit={event => void handleSubmit(event)}
      onCancelClick={closeModal}
      onNewAliasChange={newAlias => {
        patchDraft({ newAlias });
        void runPlan({ newAlias });
      }}
      onEditChange={next => {
        patchDraft(next);
        const built = buildEditParams(next.ip, next.portText, next.user);
        void runPlan(built.body, built.portInvalid);
      }}
      copyMessage={copyMessage}
      onCopyFingerprint={copyFreshFingerprint}
      onRepairPasswordChange={repairPassword => patchDraft({ repairPassword })}
      onTogglePassword={() => patchDraft({ showPassword: !draft.showPassword })}
      onTrustChange={trustChecked => patchDraft({ trustChecked })}
      onRevokeChange={revokeRemote => {
        patchDraft({ revokeRemote });
        void runPlan({ revokeRemote });
      }}
    />
  );
}
