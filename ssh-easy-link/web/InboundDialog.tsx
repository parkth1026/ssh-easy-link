import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type Dispatch,
  type FormEvent,
  type MutableRefObject,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from 'react';
import { ApiError, type ApiClient } from './api';
import {
  DialogStatusNotices,
  extractApiErrorMessage,
  FieldInput,
  PlanList,
  reportFailureMessage,
  useModalDialogLifecycle,
} from './DialogFields';
import { useI18n } from './i18n';
import { Icon, type IconName } from './icons';
import { deriveSubnetExamples, parsePortToken } from './pairHelpers';
import type {
  AppErrorBanner,
  EngineReport,
  InboundDialogState,
  LocalInboundStatus,
  ReportRow,
} from './types';

type PeerScopeMode = 'any' | 'selected';

type InboundPlanPayload =
  | { kind: 'service'; enabled: boolean }
  | { kind: 'autostart'; enabled: boolean }
  | { kind: 'password-login'; enabled: boolean }
  | { kind: 'peers'; peers: string[] }
  | { kind: 'port'; port: number }
  | { kind: 'add-key'; publicKey: string }
  | { kind: 'remove-key'; fingerprint: string };

interface InboundReviewedPlan {
  version: number;
  payload: InboundPlanPayload;
}

interface InboundDialogMeta {
  heading: string;
  dangerHeading: boolean;
  confirmText: string;
  destructive: boolean;
  focusKind: 'cancel' | 'input';
}

interface BuiltPlanDraft {
  payload: InboundPlanPayload | null;
  fieldError: string;
  silentIncomplete: boolean;
}

function getDialogMeta(state: InboundDialogState): InboundDialogMeta {
  switch (state.kind) {
    case 'zero-keys':
      return {
        heading: '还不能关闭密码登录',
        dangerHeading: true,
        confirmText: '知道了',
        destructive: false,
        focusKind: 'cancel',
      };
    case 'service':
      return {
        heading: state.enabled ? '打开本机 SSH 服务？' : '关闭本机 SSH 服务？',
        dangerHeading: false,
        confirmText: state.enabled ? '打开' : '关闭',
        destructive: false,
        focusKind: 'cancel',
      };
    case 'autostart':
      return {
        heading: state.enabled ? '开启开机自动启动？' : '关闭开机自动启动？',
        dangerHeading: false,
        confirmText: state.enabled ? '开启' : '关闭',
        destructive: false,
        focusKind: 'cancel',
      };
    case 'password-login':
      return {
        heading: state.enabled ? '开启本机密码登录？' : '关闭本机密码登录？',
        dangerHeading: false,
        confirmText: state.enabled ? '开启' : '关闭',
        destructive: false,
        focusKind: 'cancel',
      };
    case 'peers':
      return {
        heading: '允许哪些电脑连本机',
        dangerHeading: false,
        confirmText: '保存',
        destructive: false,
        focusKind: 'cancel',
      };
    case 'port':
      return {
        heading: '修改本机 SSH 端口',
        dangerHeading: false,
        confirmText: '保存并重启',
        destructive: false,
        focusKind: 'cancel',
      };
    case 'add-key':
      return {
        heading: '添加对方公钥',
        dangerHeading: false,
        confirmText: '添加',
        destructive: false,
        focusKind: 'input',
      };
    case 'remove-key':
      return {
        heading: `删除「${state.keyItem.comment}」的钥匙？`,
        dangerHeading: false,
        confirmText: '删除',
        destructive: true,
        focusKind: 'cancel',
      };
  }
}

function planRowIcon(detail: string): IconName {
  if (detail.includes('防火墙')) return 'shield';
  if (detail.includes('重启') || detail.includes('自检')) return 'pulse';
  return 'file';
}

function isValidIPv4Token(token: string): boolean {
  const parts = token.split('.');
  if (parts.length !== 4) return false;
  return parts.every(part => {
    if (!/^\d{1,3}$/.test(part)) return false;
    if (part.length > 1 && part.startsWith('0')) return false;
    const value = Number(part);
    return value >= 0 && value <= 255;
  });
}

function normalizePublicKeyLine(raw: string): string {
  const lines = raw
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line.length > 0 && !line.startsWith('#'));
  if (lines.length === 0) return '';
  if (lines.length === 1) return lines[0];
  return lines.join('\n');
}

function buildPayloadFromDraft(
  state: InboundDialogState,
  peerMode: PeerScopeMode,
  peersText: string,
  portText: string,
  publicKeyText: string,
): BuiltPlanDraft {
  switch (state.kind) {
    case 'zero-keys':
      return { payload: null, fieldError: '', silentIncomplete: true };
    case 'service':
      return {
        payload: { kind: 'service', enabled: state.enabled },
        fieldError: '',
        silentIncomplete: false,
      };
    case 'autostart':
      return {
        payload: { kind: 'autostart', enabled: state.enabled },
        fieldError: '',
        silentIncomplete: false,
      };
    case 'password-login':
      return {
        payload: { kind: 'password-login', enabled: state.enabled },
        fieldError: '',
        silentIncomplete: false,
      };
    case 'peers': {
      if (peerMode === 'any') {
        return {
          payload: { kind: 'peers', peers: [] },
          fieldError: '',
          silentIncomplete: false,
        };
      }
      const tokens = peersText
        .split(/[,，]/)
        .map(item => item.trim())
        .filter(item => item.length > 0);
      if (tokens.length === 0) {
        return { payload: null, fieldError: '', silentIncomplete: true };
      }
      if (tokens.some(token => !isValidIPv4Token(token))) {
        return {
          payload: null,
          fieldError: '请输入有效的 IPv4 地址（逗号分隔）。',
          silentIncomplete: false,
        };
      }
      return {
        payload: { kind: 'peers', peers: tokens },
        fieldError: '',
        silentIncomplete: false,
      };
    }
    case 'port': {
      const parsed = parsePortToken(portText.trim());
      if (parsed === null) {
        return {
          payload: null,
          fieldError: '端口范围 1–65535。',
          silentIncomplete: false,
        };
      }
      return {
        payload: { kind: 'port', port: parsed },
        fieldError: '',
        silentIncomplete: false,
      };
    }
    case 'add-key': {
      const trimmed = publicKeyText.trim();
      if (!trimmed) {
        return { payload: null, fieldError: '', silentIncomplete: true };
      }
      if (/[\r\n]/.test(trimmed)) {
        return {
          payload: null,
          fieldError: '请输入有效的 OpenSSH 公钥（一整行）。',
          silentIncomplete: false,
        };
      }
      return {
        payload: { kind: 'add-key', publicKey: trimmed },
        fieldError: '',
        silentIncomplete: false,
      };
    }
    case 'remove-key':
      return {
        payload: { kind: 'remove-key', fingerprint: state.keyItem.fingerprint },
        fieldError: '',
        silentIncomplete: false,
      };
  }
}

function callInboundEndpoint(
  apiClient: ApiClient,
  payload: InboundPlanPayload,
  apply: boolean,
  signal: AbortSignal,
): Promise<EngineReport> {
  switch (payload.kind) {
    case 'service':
      return apiClient.setLocalService(payload.enabled, apply, signal);
    case 'autostart':
      return apiClient.setLocalAutostart(payload.enabled, apply, signal);
    case 'password-login':
      return apiClient.setLocalPasswordLogin(payload.enabled, apply, signal);
    case 'peers':
      return apiClient.setLocalPeers(payload.peers, apply, signal);
    case 'port':
      return apiClient.setLocalPort(payload.port, apply, signal);
    case 'add-key':
      return apiClient.addLocalKey(payload.publicKey, apply, signal);
    case 'remove-key':
      return apiClient.removeLocalKey(payload.fingerprint, apply, signal);
  }
}

function extractApiFieldError(error: unknown): {
  fieldError: string;
  generalError: string;
  fatal: boolean;
} | null {
  const fallbackMessage = extractApiErrorMessage(error, '操作失败，请重试。');
  if (fallbackMessage === null) return null;
  if (error instanceof ApiError) {
    const fields = error.body?.error?.fields;
    if (fields) {
      const firstMessage = Object.values(fields).find(
        msg => typeof msg === 'string' && msg.length > 0,
      );
      if (firstMessage) {
        return { fieldError: firstMessage, generalError: '', fatal: false };
      }
    }
    if (error.status === 400 || error.body?.error?.code === 'INVALID_FIELD') {
      return {
        fieldError: extractApiErrorMessage(error, '输入内容不正确。') ?? '输入内容不正确。',
        generalError: '',
        fatal: false,
      };
    }
  }
  return { fieldError: '', generalError: fallbackMessage, fatal: true };
}

function PeersScopeFields({
  peerMode,
  peersText,
  peersPlaceholder,
  fieldError,
  applying,
  onPeerModeChange,
  onPeersTextChange,
}: {
  peerMode: PeerScopeMode;
  peersText: string;
  peersPlaceholder: string;
  fieldError: string;
  applying: boolean;
  onPeerModeChange: (mode: PeerScopeMode) => void;
  onPeersTextChange: (value: string) => void;
}) {
  const { t } = useI18n();
  return (
    <>
      <fieldset className="field">
        <legend>{t('来源范围')}</legend>
        <label className="check">
          <input
            type="radio"
            name="peer"
            checked={peerMode === 'any'}
            disabled={applying}
            onChange={() => onPeerModeChange('any')}
          />
          {t('同网络任何电脑')}
        </label>
        <label className="check">
          <input
            type="radio"
            name="peer"
            checked={peerMode === 'selected'}
            disabled={applying}
            onChange={() => onPeerModeChange('selected')}
          />
          {t('仅允许以下 IP')}
        </label>
      </fieldset>
      {peerMode === 'selected' && (
        <FieldInput
          fieldKey="peers"
          label="允许的 IP（逗号分隔）"
          value={peersText}
          placeholder={peersPlaceholder}
          error={fieldError}
          disabled={applying}
          onChange={onPeersTextChange}
        />
      )}
    </>
  );
}

function AddKeyFields({
  publicKeyText,
  fieldError,
  applying,
  textareaRef,
  fileInputRef,
  onPublicKeyChange,
  onPickKeyFile,
  onFileSelected,
}: {
  publicKeyText: string;
  fieldError: string;
  applying: boolean;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  fileInputRef: RefObject<HTMLInputElement | null>;
  onPublicKeyChange: (value: string) => void;
  onPickKeyFile: () => void;
  onFileSelected: (event: ChangeEvent<HTMLInputElement>) => void;
}) {
  const { t } = useI18n();
  const errId = 'dlg-error-pubkey';
  return (
    <>
      <label className={`field${fieldError ? ' err' : ''}`}>
        <b>{t('对方发来的公钥（一整行）')}</b>
        <textarea
          ref={textareaRef}
          value={publicKeyText}
          placeholder="ssh-ed25519 AAAAC3Nz… user@computer"
          aria-invalid={fieldError ? 'true' : undefined}
          aria-describedby={fieldError ? errId : undefined}
          spellCheck={false}
          disabled={applying}
          onChange={event => onPublicKeyChange(event.target.value)}
        />
        {fieldError && (
          <span className="msg" id={errId}>
            <Icon name="alert" />
            {t(fieldError)}
          </span>
        )}
      </label>
      <input
        ref={fileInputRef}
        type="file"
        accept=".pub"
        hidden
        onChange={onFileSelected}
      />
      <button
        type="button"
        className="btn sm file-pick-btn"
        disabled={applying}
        onClick={onPickKeyFile}
      >
        <Icon name="file" />
        {t('从文件选择…')}
      </button>
    </>
  );
}

function InboundDialogFields({
  state,
  keyCount,
  peerMode,
  peersText,
  peersPlaceholder,
  portText,
  publicKeyText,
  fieldError,
  applying,
  textareaRef,
  fileInputRef,
  onPeerModeChange,
  onPeersTextChange,
  onPortTextChange,
  onPublicKeyChange,
  onPickKeyFile,
  onFileSelected,
}: {
  state: InboundDialogState;
  keyCount: number;
  peerMode: PeerScopeMode;
  peersText: string;
  peersPlaceholder: string;
  portText: string;
  publicKeyText: string;
  fieldError: string;
  applying: boolean;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  fileInputRef: RefObject<HTMLInputElement | null>;
  onPeerModeChange: (mode: PeerScopeMode) => void;
  onPeersTextChange: (value: string) => void;
  onPortTextChange: (value: string) => void;
  onPublicKeyChange: (value: string) => void;
  onPickKeyFile: () => void;
  onFileSelected: (event: ChangeEvent<HTMLInputElement>) => void;
}) {
  const { t } = useI18n();
  switch (state.kind) {
    case 'zero-keys':
      return (
        <div className="banner bad" style={{ marginBottom: 8 }}>
          <Icon name="alert" />
          <div>
            <b>{t('目前没有免密钥匙')}</b>
            <p>{t('现在关闭后任何电脑都无法连入本机。请先添加至少一把钥匙。')}</p>
          </div>
        </div>
      );
    case 'password-login':
      return !state.enabled ? (
        <p>{t(`关闭后，仅上面列出的 ${keyCount} 台电脑可免密连入本机。`)}</p>
      ) : null;
    case 'peers':
      return (
        <PeersScopeFields
          peerMode={peerMode}
          peersText={peersText}
          peersPlaceholder={peersPlaceholder}
          fieldError={fieldError}
          applying={applying}
          onPeerModeChange={onPeerModeChange}
          onPeersTextChange={onPeersTextChange}
        />
      );
    case 'port':
      return (
        <FieldInput
          fieldKey="port"
          label="新端口"
          value={portText}
          placeholder="1–65535"
          error={fieldError}
          disabled={applying}
          onChange={onPortTextChange}
        />
      );
    case 'add-key':
      return (
        <AddKeyFields
          publicKeyText={publicKeyText}
          fieldError={fieldError}
          applying={applying}
          textareaRef={textareaRef}
          fileInputRef={fileInputRef}
          onPublicKeyChange={onPublicKeyChange}
          onPickKeyFile={onPickKeyFile}
          onFileSelected={onFileSelected}
        />
      );
    case 'service':
    case 'autostart':
    case 'remove-key':
      return null;
  }
}

function useInboundPlanRunner({
  dialogKind,
  apiClient,
  closedRef,
  generationRef,
  planAbortRef,
  abortPlan,
  onTransitionZeroKeys,
  onError,
  setReviewed,
  setPlanRows,
  setNeedsAdmin,
  setFieldError,
  setGeneralError,
  setPlanning,
}: {
  dialogKind: InboundDialogState['kind'];
  apiClient: ApiClient;
  closedRef: MutableRefObject<boolean>;
  generationRef: MutableRefObject<number>;
  planAbortRef: MutableRefObject<AbortController | null>;
  abortPlan: () => void;
  onTransitionZeroKeys: () => void;
  onError: (error: unknown) => void;
  setReviewed: Dispatch<SetStateAction<InboundReviewedPlan | null>>;
  setPlanRows: Dispatch<SetStateAction<ReportRow[]>>;
  setNeedsAdmin: Dispatch<SetStateAction<boolean>>;
  setFieldError: Dispatch<SetStateAction<string>>;
  setGeneralError: Dispatch<SetStateAction<string>>;
  setPlanning: Dispatch<SetStateAction<boolean>>;
}) {
  return useCallback(
    async (built: BuiltPlanDraft) => {
      const version = ++generationRef.current;
      abortPlan();
      setReviewed(null);
      setGeneralError('');

      if (built.fieldError) {
        setFieldError(built.fieldError);
        setPlanRows([]);
        setPlanning(false);
        return;
      }

      setFieldError('');
      if (built.silentIncomplete || !built.payload) {
        setPlanRows([]);
        setPlanning(false);
        return;
      }

      const controller = new AbortController();
      planAbortRef.current = controller;
      setPlanning(true);
      try {
        const report = await callInboundEndpoint(
          apiClient,
          built.payload,
          false,
          controller.signal,
        );
        if (closedRef.current || version !== generationRef.current) return;

        if (report.Meta?.reason === 'NO_AUTHORIZED_KEYS') {
          onTransitionZeroKeys();
          return;
        }

        if (!report.Success) {
          const message = reportFailureMessage(report, '操作未完成。');
          const hasInlineField =
            dialogKind === 'peers' || dialogKind === 'port' || dialogKind === 'add-key';
          if (hasInlineField) {
            setFieldError(message);
          } else {
            setGeneralError(message);
          }
          setPlanRows([]);
          return;
        }

        setPlanRows((report.Rows ?? []).filter(row => row.State === 'PLAN'));
        setNeedsAdmin(report.Meta?.needsAdmin !== false);
        setReviewed({ version, payload: built.payload });
      } catch (error) {
        if (closedRef.current || version !== generationRef.current) return;
        const parsed = extractApiFieldError(error);
        if (!parsed) return;
        setPlanRows([]);
        if (parsed.fieldError) {
          setFieldError(parsed.fieldError);
        } else {
          setGeneralError(parsed.generalError);
        }
        if (parsed.fatal) {
          onError(error);
        }
      } finally {
        if (planAbortRef.current === controller) {
          planAbortRef.current = null;
        }
        if (!closedRef.current && version === generationRef.current) {
          setPlanning(false);
        }
      }
    },
    [
      abortPlan,
      apiClient,
      closedRef,
      dialogKind,
      generationRef,
      onError,
      onTransitionZeroKeys,
      planAbortRef,
      setFieldError,
      setGeneralError,
      setNeedsAdmin,
      setPlanRows,
      setPlanning,
      setReviewed,
    ],
  );
}

function InboundDialogShell({
  dialogRef,
  cancelBtnRef,
  meta,
  isZeroKeys,
  applying,
  planning,
  planRows,
  needsAdmin,
  generalError,
  confirmDisabled,
  fieldsNode,
  onCancelEvent,
  onCloseEvent,
  onSubmit,
  onCancelClick,
}: {
  dialogRef: RefObject<HTMLDialogElement | null>;
  cancelBtnRef: RefObject<HTMLButtonElement | null>;
  meta: InboundDialogMeta;
  isZeroKeys: boolean;
  applying: boolean;
  planning: boolean;
  planRows: ReportRow[];
  needsAdmin: boolean;
  generalError: string;
  confirmDisabled: boolean;
  fieldsNode: ReactNode;
  onCancelEvent: () => void;
  onCloseEvent: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancelClick: () => void;
}) {
  const { t } = useI18n();
  return (
    <dialog
      id="dlg"
      ref={dialogRef}
      aria-labelledby="dlg-t"
      onCancel={event => {
        event.preventDefault();
        onCancelEvent();
      }}
      onClose={onCloseEvent}
    >
      <form onSubmit={onSubmit}>
        <header>
          <h2
            id="dlg-t"
            style={meta.dangerHeading ? { color: 'var(--danger)' } : undefined}
          >
            {t(meta.heading)}
          </h2>
        </header>
        <div className="body">
          {fieldsNode}
          {!isZeroKeys && (planning || planRows.length > 0) && (
            <PlanList planning={planning} rows={planRows} resolveIcon={planRowIcon} />
          )}
          <DialogStatusNotices
            needsAdmin={!isZeroKeys && needsAdmin}
            generalError={generalError}
          />
        </div>
        <footer>
          {isZeroKeys ? (
            <button
              ref={cancelBtnRef}
              type="button"
              value="cancel"
              className="btn pri"
              onClick={onCancelClick}
            >
              {t('知道了')}
            </button>
          ) : (
            <>
              <button
                ref={cancelBtnRef}
                type="button"
                value="cancel"
                className="btn"
                disabled={applying}
                onClick={onCancelClick}
              >
                {t('取消')}
              </button>
              <button
                type="submit"
                className={`btn ${meta.destructive ? 'danger solid' : 'pri'}`}
                disabled={confirmDisabled}
              >
                {needsAdmin && <Icon name="shield" className="i shield" />}
                {t(meta.confirmText)}
              </button>
            </>
          )}
        </footer>
      </form>
    </dialog>
  );
}

export function InboundDialog({
  dialogState,
  local,
  apiClient,
  onTransitionZeroKeys,
  onClose,
  onApplied,
  onReportFailure,
  onNotify,
  onError,
}: {
  dialogState: InboundDialogState;
  local: LocalInboundStatus;
  apiClient: ApiClient;
  onTransitionZeroKeys: () => void;
  onClose: () => void;
  onApplied: () => Promise<void>;
  onReportFailure: (banner: AppErrorBanner) => void;
  onNotify: (message: string, options?: { error?: boolean }) => void;
  onError: (error: unknown) => void;
}) {
  const meta = getDialogMeta(dialogState);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const planAbortRef = useRef<AbortController | null>(null);
  const applyAbortRef = useRef<AbortController | null>(null);
  const [peerMode, setPeerMode] = useState<PeerScopeMode>(() =>
    local.peers.length > 0 ? 'selected' : 'any',
  );
  const [peersText, setPeersText] = useState(() => local.peers.join(', '));
  const [portText, setPortText] = useState(() => String(local.service.port));
  const [publicKeyText, setPublicKeyText] = useState('');
  const [planning, setPlanning] = useState(false);
  const [planRows, setPlanRows] = useState<ReportRow[]>([]);
  const [needsAdmin, setNeedsAdmin] = useState(dialogState.kind !== 'zero-keys');
  const [reviewed, setReviewed] = useState<InboundReviewedPlan | null>(null);
  const [applying, setApplying] = useState(false);
  const [fieldError, setFieldError] = useState('');
  const [generalError, setGeneralError] = useState('');

  const abortPlan = useCallback(() => {
    planAbortRef.current?.abort();
    planAbortRef.current = null;
  }, []);

  const abortAll = useCallback(() => {
    abortPlan();
    applyAbortRef.current?.abort();
    applyAbortRef.current = null;
  }, [abortPlan]);

  const {
    dialogRef,
    cancelBtnRef,
    closedRef,
    generationRef,
    didInitRef,
    closeModal,
    handleDialogClose,
  } = useModalDialogLifecycle({
    focusTarget: meta.focusKind,
    initialFocusRef: textareaRef,
    abortRequests: abortAll,
    onClose,
  });

  const runPlan = useInboundPlanRunner({
    dialogKind: dialogState.kind,
    apiClient,
    closedRef,
    generationRef,
    planAbortRef,
    abortPlan,
    onTransitionZeroKeys,
    onError,
    setReviewed,
    setPlanRows,
    setNeedsAdmin,
    setFieldError,
    setGeneralError,
    setPlanning,
  });

  useEffect(() => {
    if (didInitRef.current) return;
    didInitRef.current = true;
    if (dialogState.kind === 'zero-keys') return;
    const initialPeerMode: PeerScopeMode = local.peers.length > 0 ? 'selected' : 'any';
    const built = buildPayloadFromDraft(
      dialogState,
      initialPeerMode,
      local.peers.join(', '),
      String(local.service.port),
      '',
    );
    void runPlan(built);
  }, [didInitRef, dialogState, local.peers, local.service.port, runPlan]);

  const confirmDisabled =
    applying ||
    planning ||
    Boolean(fieldError) ||
    !reviewed ||
    reviewed.version !== generationRef.current;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (dialogState.kind === 'zero-keys') {
      closeModal();
      return;
    }
    if (confirmDisabled || !reviewed) return;

    const current = buildPayloadFromDraft(
      dialogState,
      peerMode,
      peersText,
      portText,
      publicKeyText,
    );
    if (
      current.fieldError ||
      current.silentIncomplete ||
      !current.payload ||
      JSON.stringify(current.payload) !== JSON.stringify(reviewed.payload)
    ) {
      void runPlan(current);
      return;
    }

    const snapshot = reviewed;
    const controller = new AbortController();
    applyAbortRef.current?.abort();
    applyAbortRef.current = controller;
    setApplying(true);

    try {
      const report = await callInboundEndpoint(
        apiClient,
        snapshot.payload,
        true,
        controller.signal,
      );
      if (closedRef.current || snapshot.version !== generationRef.current) return;

      if (report.Meta?.reason === 'NO_AUTHORIZED_KEYS') {
        onTransitionZeroKeys();
        return;
      }

      if (!report.Success) {
        const message = reportFailureMessage(report, '操作未完成。');
        closeModal();
        onReportFailure({ message, detail: JSON.stringify(report, null, 2) });
        return;
      }

      closeModal();
      onNotify('设置已更新');
      await onApplied().catch(onError);
    } catch (error) {
      if (closedRef.current || snapshot.version !== generationRef.current) return;
      const parsed = extractApiFieldError(error);
      if (!parsed) return;
      setReviewed(null);
      if (parsed.fieldError) {
        setFieldError(parsed.fieldError);
      } else {
        setGeneralError(parsed.generalError);
      }
      if (parsed.fatal) onError(error);
    } finally {
      if (applyAbortRef.current === controller) {
        applyAbortRef.current = null;
      }
      if (!closedRef.current && snapshot.version === generationRef.current) {
        setApplying(false);
      }
    }
  }

  async function handleFileSelected(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const content = await file.text();
      if (closedRef.current) return;
      const normalized = normalizePublicKeyLine(content);
      setPublicKeyText(normalized);
      void runPlan(buildPayloadFromDraft(dialogState, peerMode, peersText, portText, normalized));
    } catch (error) {
      if (!closedRef.current) onError(error);
    }
  }

  return (
    <InboundDialogShell
      dialogRef={dialogRef}
      cancelBtnRef={cancelBtnRef}
      meta={meta}
      isZeroKeys={dialogState.kind === 'zero-keys'}
      applying={applying}
      planning={planning}
      planRows={planRows}
      needsAdmin={needsAdmin}
      generalError={generalError}
      confirmDisabled={confirmDisabled}
      onCancelEvent={() => {
        if (!applying) closeModal();
      }}
      onCloseEvent={handleDialogClose}
      onSubmit={event => void handleSubmit(event)}
      onCancelClick={closeModal}
      fieldsNode={
        <InboundDialogFields
          state={dialogState}
          keyCount={local.keys.length}
          peerMode={peerMode}
          peersText={peersText}
          peersPlaceholder={deriveSubnetExamples(local.ips.map(item => item.addr)).multiPlaceholder}
          portText={portText}
          publicKeyText={publicKeyText}
          fieldError={fieldError}
          applying={applying}
          textareaRef={textareaRef}
          fileInputRef={fileInputRef}
          onPeerModeChange={mode => {
            setPeerMode(mode);
            void runPlan(
              buildPayloadFromDraft(dialogState, mode, peersText, portText, publicKeyText),
            );
          }}
          onPeersTextChange={value => {
            setPeersText(value);
            void runPlan(
              buildPayloadFromDraft(dialogState, peerMode, value, portText, publicKeyText),
            );
          }}
          onPortTextChange={value => {
            setPortText(value);
            void runPlan(
              buildPayloadFromDraft(dialogState, peerMode, peersText, value, publicKeyText),
            );
          }}
          onPublicKeyChange={value => {
            setPublicKeyText(value);
            void runPlan(
              buildPayloadFromDraft(dialogState, peerMode, peersText, portText, value),
            );
          }}
          onPickKeyFile={() => fileInputRef.current?.click()}
          onFileSelected={event => void handleFileSelected(event)}
        />
      }
    />
  );
}
