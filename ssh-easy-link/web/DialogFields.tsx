import {
  useCallback,
  useLayoutEffect,
  useRef,
  type FormEvent,
  type MutableRefObject,
  type RefObject,
} from 'react';
import { ApiError } from './api';
import { useI18n } from './i18n';
import { Icon, type IconName } from './icons';
import { groupedFingerprint } from './pairHelpers';
import type { HostFingerprints, HostItem, ManagementAction, ReportRow } from './types';

export type FieldKey = 'newAlias' | 'ip' | 'port' | 'user';

export interface DialogDraft {
  newAlias: string;
  ip: string;
  portText: string;
  user: string;
  revokeRemote: boolean;
  trustChecked: boolean;
  showPassword: boolean;
  repairPassword: string;
}

export function reportFailureMessage(
  report?: { Rows?: ReportRow[] } | null,
  fallback = '操作没有完成，请重新核对。',
): string {
  const failed = report?.Rows?.find(row => row.State === 'FAIL');
  return failed?.Detail || fallback;
}

export function extractApiErrorMessage(
  error: unknown,
  fallback = '操作失败，请重试。',
): string | null {
  if (error instanceof DOMException && error.name === 'AbortError') {
    return null;
  }
  if (error instanceof ApiError) {
    if (error.disconnected) {
      return null;
    }
    const body = error.body;
    return (
      body?.error?.message ||
      (body?.Rows ? reportFailureMessage(body, '') : '') ||
      error.message ||
      fallback
    );
  }
  return error instanceof Error && error.message ? error.message : fallback;
}

export function useModalDialogLifecycle<TFocus extends HTMLElement = HTMLElement>({
  focusTarget,
  initialFocusRef,
  abortRequests,
  onClose,
}: {
  focusTarget: 'cancel' | 'input';
  initialFocusRef?: RefObject<TFocus | null>;
  abortRequests: () => void;
  onClose: () => void;
}): {
  dialogRef: RefObject<HTMLDialogElement | null>;
  cancelBtnRef: RefObject<HTMLButtonElement | null>;
  closedRef: MutableRefObject<boolean>;
  generationRef: MutableRefObject<number>;
  didInitRef: MutableRefObject<boolean>;
  closeModal: () => void;
  handleDialogClose: () => void;
} {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);
  const closedRef = useRef(false);
  const cleanupClosingRef = useRef(false);
  const generationRef = useRef(0);
  const didInitRef = useRef(false);

  const closeModal = useCallback(() => {
    if (closedRef.current) return;
    closedRef.current = true;
    generationRef.current += 1;
    abortRequests();
    if (dialogRef.current?.open) {
      dialogRef.current.close();
    }
    onClose();
  }, [abortRequests, onClose]);

  const handleDialogClose = useCallback(() => {
    if (cleanupClosingRef.current) {
      cleanupClosingRef.current = false;
      return;
    }
    if (closedRef.current || dialogRef.current?.open) return;
    closedRef.current = true;
    generationRef.current += 1;
    abortRequests();
    onClose();
  }, [abortRequests, onClose]);

  useLayoutEffect(() => {
    closedRef.current = false;
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) {
      dialog.showModal();
    }
    const target = focusTarget === 'input' ? initialFocusRef?.current : cancelBtnRef.current;
    target?.focus({ preventScroll: true });
    return () => {
      closedRef.current = true;
      didInitRef.current = false;
      generationRef.current += 1;
      abortRequests();
      if (dialog.open) {
        cleanupClosingRef.current = true;
        dialog.close();
      }
    };
  }, [abortRequests, focusTarget, initialFocusRef]);

  return {
    dialogRef,
    cancelBtnRef,
    closedRef,
    generationRef,
    didInitRef,
    closeModal,
    handleDialogClose,
  };
}

export function FieldInput({
  inputRef,
  fieldKey,
  label,
  value,
  placeholder,
  error,
  disabled,
  onChange,
}: {
  inputRef?: RefObject<HTMLInputElement | null>;
  fieldKey: string;
  label: string;
  value: string;
  placeholder?: string;
  error?: string;
  disabled: boolean;
  onChange: (next: string) => void;
}) {
  const { t } = useI18n();
  const displayLabel = t(label);
  const errorId = `dlg-error-${fieldKey}`;
  return (
    <label className={`field${error ? ' err' : ''}`}>
      <b>{displayLabel}</b>
      <input
        ref={inputRef}
        type="text"
        value={value}
        placeholder={placeholder ? t(placeholder) : undefined}
        aria-label={displayLabel}
        aria-invalid={error ? 'true' : undefined}
        aria-describedby={error ? errorId : undefined}
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
        onChange={event => onChange(event.target.value)}
      />
      {error && (
        <span className="msg" id={errorId}>
          <Icon name="alert" />
          {t(error)}
        </span>
      )}
    </label>
  );
}

function RenameFields({
  firstInputRef,
  draft,
  fieldErrors,
  applying,
  onNewAliasChange,
}: {
  firstInputRef: RefObject<HTMLInputElement | null>;
  draft: DialogDraft;
  fieldErrors: Partial<Record<FieldKey, string>>;
  applying: boolean;
  onNewAliasChange: (next: string) => void;
}) {
  return (
    <FieldInput
      inputRef={firstInputRef}
      fieldKey="newAlias"
      label="新名字"
      value={draft.newAlias}
      error={fieldErrors.newAlias}
      disabled={applying}
      onChange={onNewAliasChange}
    />
  );
}

function EditFields({
  firstInputRef,
  draft,
  fieldErrors,
  applying,
  onEditChange,
}: {
  firstInputRef: RefObject<HTMLInputElement | null>;
  draft: DialogDraft;
  fieldErrors: Partial<Record<FieldKey, string>>;
  applying: boolean;
  onEditChange: (next: Pick<DialogDraft, 'ip' | 'portText' | 'user'>) => void;
}) {
  return (
    <>
      <FieldInput
        inputRef={firstInputRef}
        fieldKey="ip"
        label="对方地址 (IP)"
        value={draft.ip}
        error={fieldErrors.ip}
        disabled={applying}
        onChange={ip => onEditChange({ ip, portText: draft.portText, user: draft.user })}
      />
      <div className="edit-grid">
        <FieldInput
          fieldKey="port"
          label="端口"
          value={draft.portText}
          error={fieldErrors.port}
          disabled={applying}
          onChange={portText => onEditChange({ ip: draft.ip, portText, user: draft.user })}
        />
        <FieldInput
          fieldKey="user"
          label="对方账号"
          value={draft.user}
          error={fieldErrors.user}
          disabled={applying}
          onChange={user => onEditChange({ ip: draft.ip, portText: draft.portText, user })}
        />
      </div>
    </>
  );
}

function RetrustComparisonFields({
  fingerprints,
  applying,
  copyMessage,
  onCopyFingerprint,
}: {
  fingerprints: HostFingerprints | null;
  applying: boolean;
  copyMessage: string;
  onCopyFingerprint: () => void;
}) {
  const { lang, t } = useI18n();
  const oldText = t(fingerprints === null ? '正在读取……' : groupedFingerprint(fingerprints.old));
  const newText = t(fingerprints === null ? '正在读取……' : groupedFingerprint(fingerprints.new));
  const canCopy = Boolean(fingerprints?.new) && !applying;

  return (
    <>
      <p>
        {lang === 'en' ? (
          <>
            Normal if the target reinstalled its OS; otherwise someone may be impersonating it — <b>do not proceed</b>.
          </>
        ) : (
          <>
            如果对方重装过系统这是正常的；否则可能有人冒充，<b>不要继续</b>。
          </>
        )}
      </p>
      <b>{t('原来')}</b>
      <div className="fp-row">
        <div className="fp">{oldText}</div>
      </div>
      <b>{t('现在')}</b>
      <div className="fp-row">
        <div className="fp">{newText}</div>
        <button
          type="button"
          className="btn sm"
          disabled={!canCopy}
          onClick={onCopyFingerprint}
        >
          {t('复制')}
        </button>
      </div>
      <div role="status" style={{ overflowWrap: 'anywhere' }}>{t(copyMessage)}</div>
    </>
  );
}

function RepairPasswordField({
  host,
  firstInputRef,
  repairPassword,
  showPassword,
  applying,
  onRepairPasswordChange,
  onTogglePassword,
}: {
  host: HostItem;
  firstInputRef: RefObject<HTMLInputElement | null>;
  repairPassword: string;
  showPassword: boolean;
  applying: boolean;
  onRepairPasswordChange: (next: string) => void;
  onTogglePassword: () => void;
}) {
  const { lang, t } = useI18n();
  useLayoutEffect(() => {
    const input = firstInputRef.current;
    if (!input) return;
    input.removeAttribute('value');
    if (input.value !== repairPassword) {
      input.value = repairPassword;
    }
  }, [firstInputRef, repairPassword, showPassword]);

  return (
    <div className="field">
      <label className="field-label" htmlFor="dlg-repair-pw">
        {lang === 'en' ? (
          <>
            Password for <u>{host.user}</u> on target computer
          </>
        ) : (
          <>
            对方电脑 <u>{host.user}</u> 的密码
          </>
        )}
      </label>
      <span className="pwrow">
        <input
          id="dlg-repair-pw"
          ref={firstInputRef}
          type={showPassword ? 'text' : 'password'}
          placeholder={t('只用一次，不保存')}
          autoComplete="off"
          disabled={applying}
          onChange={event => onRepairPasswordChange(event.target.value)}
        />
        <button
          type="button"
          className="btn"
          aria-pressed={showPassword}
          disabled={applying}
          onClick={onTogglePassword}
        >
          <Icon name="eye" />
          {showPassword ? t('隐藏') : t('显示')}
        </button>
      </span>
    </div>
  );
}

function DialogUpperFields({
  action,
  host,
  firstInputRef,
  draft,
  fingerprints,
  fieldErrors,
  applying,
  onNewAliasChange,
  onEditChange,
  copyMessage,
  onCopyFingerprint,
  onRepairPasswordChange,
  onTogglePassword,
}: {
  action: ManagementAction;
  host: HostItem;
  firstInputRef: RefObject<HTMLInputElement | null>;
  draft: DialogDraft;
  fingerprints: HostFingerprints | null;
  fieldErrors: Partial<Record<FieldKey, string>>;
  applying: boolean;
  onNewAliasChange: (next: string) => void;
  onEditChange: (next: Pick<DialogDraft, 'ip' | 'portText' | 'user'>) => void;
  copyMessage: string;
  onCopyFingerprint: () => void;
  onRepairPasswordChange: (next: string) => void;
  onTogglePassword: () => void;
}) {
  switch (action) {
    case 'rename':
      return (
        <RenameFields
          firstInputRef={firstInputRef}
          draft={draft}
          fieldErrors={fieldErrors}
          applying={applying}
          onNewAliasChange={onNewAliasChange}
        />
      );
    case 'edit':
      return (
        <EditFields
          firstInputRef={firstInputRef}
          draft={draft}
          fieldErrors={fieldErrors}
          applying={applying}
          onEditChange={onEditChange}
        />
      );
    case 'retrust':
      return (
        <RetrustComparisonFields
          fingerprints={fingerprints}
          applying={applying}
          copyMessage={copyMessage}
          onCopyFingerprint={onCopyFingerprint}
        />
      );
    case 'repair':
      return (
        <RepairPasswordField
          host={host}
          firstInputRef={firstInputRef}
          repairPassword={draft.repairPassword}
          showPassword={draft.showPassword}
          applying={applying}
          onRepairPasswordChange={onRepairPasswordChange}
          onTogglePassword={onTogglePassword}
        />
      );
    case 'remove':
    case 'adopt':
      return null;
  }
}

function DialogLowerFields({
  action,
  draft,
  applying,
  onTrustChange,
  onRevokeChange,
}: {
  action: ManagementAction;
  draft: DialogDraft;
  applying: boolean;
  onTrustChange: (checked: boolean) => void;
  onRevokeChange: (checked: boolean) => void;
}) {
  const { t } = useI18n();
  switch (action) {
    case 'retrust':
      return (
        <label className="check">
          <input
            type="checkbox"
            checked={draft.trustChecked}
            disabled={applying}
            onChange={event => onTrustChange(event.target.checked)}
          />
          {t('我确认对方电脑重装过系统')}
        </label>
      );
    case 'remove':
      return (
        <label className="check">
          <input
            type="checkbox"
            checked={draft.revokeRemote}
            disabled={applying}
            onChange={event => onRevokeChange(event.target.checked)}
          />
          {t('同时收回放在对方电脑上的钥匙（推荐）')}
        </label>
      );
    case 'repair':
    case 'rename':
    case 'edit':
    case 'adopt':
      return null;
  }
}

export function PlanList({
  planning,
  rows,
  loadingText = '正在核对改动计划……',
  detailClassName,
  resolveIcon,
}: {
  planning: boolean;
  rows: ReportRow[];
  loadingText?: string;
  detailClassName?: string;
  resolveIcon?: (detail: string) => IconName;
}) {
  const { t } = useI18n();
  const seen = new Map<string, number>();
  return (
    <ul className="plan" aria-label={t('变更计划')}>
      {planning && <li>{t(loadingText)}</li>}
      {!planning &&
        rows.map(row => {
          const baseKey = `${row.Stage}:${row.Detail}`;
          const count = (seen.get(baseKey) ?? 0) + 1;
          seen.set(baseKey, count);
          return (
            <li key={`${baseKey}#${count}`}>
              <Icon name={resolveIcon ? resolveIcon(row.Detail) : 'file'} />
              <span className={detailClassName} style={{ overflowWrap: 'anywhere' }}>
                {t(row.Detail)}
              </span>
            </li>
          );
        })}
    </ul>
  );
}

export function DialogStatusNotices({
  needsAdmin,
  generalError,
}: {
  needsAdmin: boolean;
  generalError: string;
}) {
  const { t } = useI18n();
  return (
    <>
      {needsAdmin && (
        <p className="admin">
          <Icon name="shield" />
          {t('需要管理员权限。')}
        </p>
      )}
      {generalError && (
        <p className="dlg-alert" role="alert">
          {t(generalError)}
        </p>
      )}
    </>
  );
}

export function DialogModalShell({
  dialogRef,
  firstInputRef,
  cancelBtnRef,
  action,
  host,
  headingText,
  cancelText,
  confirmText,
  destructive,
  confirmDisabled,
  applying,
  planning,
  planRows,
  needsAdmin,
  generalError,
  draft,
  fingerprints,
  fieldErrors,
  onDialogCancel,
  onDialogClose,
  onSubmit,
  onCancelClick,
  onNewAliasChange,
  onEditChange,
  copyMessage,
  onCopyFingerprint,
  onRepairPasswordChange,
  onTogglePassword,
  onTrustChange,
  onRevokeChange,
}: {
  dialogRef: RefObject<HTMLDialogElement | null>;
  firstInputRef: RefObject<HTMLInputElement | null>;
  cancelBtnRef: RefObject<HTMLButtonElement | null>;
  action: ManagementAction;
  host: HostItem;
  headingText: string;
  cancelText: string;
  confirmText: string;
  destructive: boolean;
  confirmDisabled: boolean;
  applying: boolean;
  planning: boolean;
  planRows: ReportRow[];
  needsAdmin: boolean;
  generalError: string;
  draft: DialogDraft;
  fingerprints: HostFingerprints | null;
  fieldErrors: Partial<Record<FieldKey, string>>;
  onDialogCancel: () => void;
  onDialogClose: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancelClick: () => void;
  onNewAliasChange: (next: string) => void;
  onEditChange: (next: Pick<DialogDraft, 'ip' | 'portText' | 'user'>) => void;
  copyMessage: string;
  onCopyFingerprint: () => void;
  onRepairPasswordChange: (next: string) => void;
  onTogglePassword: () => void;
  onTrustChange: (checked: boolean) => void;
  onRevokeChange: (checked: boolean) => void;
}) {
  const { t } = useI18n();
  return (
    <dialog
      id="dlg"
      ref={dialogRef}
      aria-labelledby="dlg-t"
      onCancel={event => {
        event.preventDefault();
        onDialogCancel();
      }}
      onClose={onDialogClose}
    >
      <form onSubmit={onSubmit}>
        <header>
          <h2 id="dlg-t" style={action === 'retrust' ? { color: 'var(--danger)' } : undefined}>
            {t(headingText)}
          </h2>
        </header>
        <div className="body">
          <DialogUpperFields
            action={action}
            host={host}
            firstInputRef={firstInputRef}
            draft={draft}
            fingerprints={fingerprints}
            fieldErrors={fieldErrors}
            applying={applying}
            onNewAliasChange={onNewAliasChange}
            onEditChange={onEditChange}
            copyMessage={copyMessage}
            onCopyFingerprint={onCopyFingerprint}
            onRepairPasswordChange={onRepairPasswordChange}
            onTogglePassword={onTogglePassword}
          />
          <PlanList planning={planning} rows={planRows} />
          <DialogLowerFields
            action={action}
            draft={draft}
            applying={applying}
            onTrustChange={onTrustChange}
            onRevokeChange={onRevokeChange}
          />
          <DialogStatusNotices needsAdmin={needsAdmin} generalError={generalError} />
        </div>
        <footer>
          <button
            ref={cancelBtnRef}
            type="button"
            value="cancel"
            className="btn"
            disabled={applying}
            onClick={onCancelClick}
          >
            {t(cancelText)}
          </button>
          <button
            type="submit"
            className={`btn ${destructive ? 'danger solid' : 'pri'}`}
            disabled={confirmDisabled}
          >
            {t(confirmText)}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
