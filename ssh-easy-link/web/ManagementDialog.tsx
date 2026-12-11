import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { ApiError, type ApiClient } from './api';
import { DialogModalShell, type DialogDraft, type FieldKey } from './DialogFields';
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

function reportFailureMessage(report?: { Rows?: ReportRow[] } | null): string {
  const failed = report?.Rows?.find(row => row.State === 'FAIL');
  return failed?.Detail ?? '操作没有完成，请重新核对。';
}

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
  const apiErr = error instanceof ApiError ? error : null;
  if (apiErr?.disconnected) return null;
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
    const fallback =
      body.error?.message ||
      (body.Rows ? reportFailureMessage(body) : apiErr?.message) ||
      (error instanceof Error ? error.message : '操作没有完成，请重新核对。');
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
  const numeric =
    /^\d+$/.test(portText) && Number.isSafeInteger(Number(portText))
      ? Number(portText)
      : NaN;
  if (!Number.isInteger(numeric) || numeric < 1 || numeric > 65535) {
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

async function copyFreshFingerprint(
  apiClient: ApiClient,
  fresh: string | null | undefined,
  isClosed: () => boolean,
  onNotify: (message: string, options?: { error?: boolean }) => void,
  onApiError: (error: unknown) => void,
): Promise<void> {
  if (!fresh || isClosed()) return;
  try {
    const result = await apiClient.writeClipboard(fresh);
    if (isClosed()) return;
    onNotify(
      result.ok ? '已复制到剪贴板' : result.message || '剪贴板复制失败。',
      result.ok ? undefined : { error: true },
    );
  } catch (error) {
    if (!isClosed()) onApiError(error);
  }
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

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const firstInputRef = useRef<HTMLInputElement | null>(null);
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);
  const generationRef = useRef(0);
  const closedRef = useRef(false);
  const cleanupClosingRef = useRef(false);
  const planAbortRef = useRef<AbortController | null>(null);

  const [draft, setDraft] = useState<DialogDraft>(() => ({
    newAlias: host.alias,
    ip: host.ip,
    portText: String(host.port),
    user: host.user,
    revokeRemote: true,
    trustChecked: false,
    showPassword: false,
  }));
  const [fingerprints, setFingerprints] = useState<HostFingerprints | null>(null);
  const [planning, setPlanning] = useState(false);
  const [planRows, setPlanRows] = useState<ReportRow[]>([]);
  const [needsAdmin, setNeedsAdmin] = useState(false);
  const [reviewed, setReviewed] = useState<ReviewedPlan | null>(null);
  const [applying, setApplying] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<FieldKey, string>>>({});
  const [generalError, setGeneralError] = useState('');

  const patchDraft = useCallback((patch: Partial<DialogDraft>) => {
    setDraft(prev => ({ ...prev, ...patch }));
  }, []);

  const abortPlan = useCallback(() => {
    planAbortRef.current?.abort();
    planAbortRef.current = null;
  }, []);

  const closeModal = useCallback(() => {
    if (closedRef.current) return;
    closedRef.current = true;
    generationRef.current += 1;
    abortPlan();
    if (dialogRef.current?.open) dialogRef.current.close();
    onClose();
  }, [abortPlan, onClose]);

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

  const runPlan = useCallback(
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
          host.alias,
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
    [abortPlan, action, apiClient, applyApiError, host.alias],
  );

  useLayoutEffect(() => {
    closedRef.current = false;
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    const focusInput = action === 'rename' || action === 'edit' || action === 'repair';
    (focusInput ? firstInputRef.current : cancelBtnRef.current)?.focus({ preventScroll: true });
    return () => {
      closedRef.current = true;
      generationRef.current += 1;
      abortPlan();
      if (dialog.open) {
        cleanupClosingRef.current = true;
        dialog.close();
      }
    };
  }, [abortPlan, action]);

  useEffect(() => {
    if (action === 'retrust') {
      let active = true;
      void (async () => {
        try {
          const fp = await apiClient.getFingerprint(host.alias);
          if (!active || closedRef.current) return;
          setFingerprints(fp);
          if (typeof fp.new !== 'string' || !fp.new) {
            setGeneralError('无法读取对方当前身份，不能继续。');
            return;
          }
          await runPlan({ fingerprint: fp.new });
        } catch (error) {
          if (
            active &&
            !closedRef.current &&
            !(error instanceof DOMException && error.name === 'AbortError')
          ) {
            applyApiError(error);
          }
        }
      })();
      return () => {
        active = false;
        abortPlan();
      };
    }

    const initial = buildCurrentParams(
      action,
      { newAlias: host.alias, ip: host.ip, portText: String(host.port), user: host.user, revokeRemote: true },
      null,
    );
    void runPlan(initial.body, initial.portInvalid);
    return () => abortPlan();
  }, [abortPlan, action, apiClient, applyApiError, host, runPlan]);

  const confirmDisabled =
    applying ||
    !reviewed ||
    reviewed.version !== generationRef.current ||
    (action === 'retrust' && !draft.trustChecked) ||
    action === 'repair';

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
    setApplying(true);
    try {
      const result = await apiClient.changeHost(host.alias, action, {
        ...snapshot.body,
        apply: true,
      });
      if (closedRef.current || snapshot.version !== generationRef.current) return;
      const failure = interpretApplyReport(result);
      if (failure !== null) {
        setReviewed(null);
        setGeneralError(failure);
        return;
      }

      const targetNewAlias =
        typeof snapshot.body.newAlias === 'string' ? snapshot.body.newAlias : undefined;
      closeModal();
      onNotify('改动已完成');
      await onApplied({ action, alias: host.alias, newAlias: targetNewAlias }).catch(onError);
    } catch (error) {
      if (!closedRef.current && snapshot.version === generationRef.current) {
        setReviewed(null);
        applyApiError(error);
      }
    } finally {
      if (!closedRef.current) setApplying(false);
    }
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
      onDialogClose={() => {
        if (cleanupClosingRef.current) {
          cleanupClosingRef.current = false;
          return;
        }
        if (closedRef.current || dialogRef.current?.open) return;
        closedRef.current = true;
        generationRef.current += 1;
        abortPlan();
        onClose();
      }}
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
      onCopyFingerprint={() =>
        void copyFreshFingerprint(
          apiClient,
          fingerprints?.new,
          () => closedRef.current,
          onNotify,
          applyApiError,
        )
      }
      onTogglePassword={() => patchDraft({ showPassword: !draft.showPassword })}
      onTrustChange={trustChecked => patchDraft({ trustChecked })}
      onRevokeChange={revokeRemote => {
        patchDraft({ revokeRemote });
        void runPlan({ revokeRemote });
      }}
    />
  );
}
