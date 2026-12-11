import { useLayoutEffect, type FormEvent, type RefObject } from 'react';
import { Icon } from './icons';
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

function FieldInput({
  inputRef,
  fieldKey,
  label,
  value,
  error,
  disabled,
  onChange,
}: {
  inputRef?: RefObject<HTMLInputElement | null>;
  fieldKey: FieldKey;
  label: string;
  value: string;
  error?: string;
  disabled: boolean;
  onChange: (next: string) => void;
}) {
  const errorId = `dlg-error-${fieldKey}`;
  return (
    <label className={`field${error ? ' err' : ''}`}>
      <b>{label}</b>
      <input
        ref={inputRef}
        type="text"
        value={value}
        aria-label={label}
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
          {error}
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
  onCopyFingerprint,
}: {
  fingerprints: HostFingerprints | null;
  applying: boolean;
  onCopyFingerprint: () => void;
}) {
  const oldText = fingerprints === null ? '正在读取……' : groupedFingerprint(fingerprints.old);
  const newText = fingerprints === null ? '正在读取……' : groupedFingerprint(fingerprints.new);
  const canCopy = Boolean(fingerprints?.new) && !applying;

  return (
    <>
      <p>
        如果对方重装过系统这是正常的；否则可能有人冒充，<b>不要继续</b>。
      </p>
      <b>原来</b>
      <div className="fp-row">
        <div className="fp">{oldText}</div>
      </div>
      <b>现在</b>
      <div className="fp-row">
        <div className="fp">{newText}</div>
        <button
          type="button"
          className="btn sm"
          disabled={!canCopy}
          onClick={onCopyFingerprint}
        >
          复制
        </button>
      </div>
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
        对方电脑 <u>{host.user}</u> 的密码
      </label>
      <span className="pwrow">
        <input
          id="dlg-repair-pw"
          ref={firstInputRef}
          type={showPassword ? 'text' : 'password'}
          placeholder="只用一次，不保存"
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
          {showPassword ? '隐藏' : '显示'}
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
          我确认对方电脑重装过系统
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
          同时收回放在对方电脑上的钥匙（推荐）
        </label>
      );
    case 'repair':
    case 'rename':
    case 'edit':
    case 'adopt':
      return null;
  }
}

export function PlanList({ planning, rows }: { planning: boolean; rows: ReportRow[] }) {
  const seen = new Map<string, number>();
  return (
    <ul className="plan" aria-label="变更计划">
      {planning && <li>正在核对改动计划……</li>}
      {!planning &&
        rows.map(row => {
          const baseKey = `${row.Stage}:${row.Detail}`;
          const count = (seen.get(baseKey) ?? 0) + 1;
          seen.set(baseKey, count);
          return (
            <li key={`${baseKey}#${count}`}>
              <Icon name="file" />
              <span style={{ overflowWrap: 'anywhere' }}>{row.Detail}</span>
            </li>
          );
        })}
    </ul>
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
  onCopyFingerprint: () => void;
  onRepairPasswordChange: (next: string) => void;
  onTogglePassword: () => void;
  onTrustChange: (checked: boolean) => void;
  onRevokeChange: (checked: boolean) => void;
}) {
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
            {headingText}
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
          {needsAdmin && (
            <p className="admin">
              <Icon name="shield" />
              需要管理员权限。
            </p>
          )}
          {generalError && (
            <p className="dlg-alert" role="alert">
              {generalError}
            </p>
          )}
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
            {cancelText}
          </button>
          <button
            type="submit"
            className={`btn ${destructive ? 'danger solid' : 'pri'}`}
            disabled={confirmDisabled}
          >
            {confirmText}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
