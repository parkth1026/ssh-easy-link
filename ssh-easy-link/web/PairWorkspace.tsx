import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type MutableRefObject,
  type RefObject,
} from 'react';
import { ApiError, type ApiClient } from './api';
import { useI18n } from './i18n';
import { getOsMeta, Icon } from './icons';
import {
  defaultPairAlias,
  deriveRemoteOutputPreview,
  deriveSubnetExamples,
  formatClipboardFailure,
  groupedFingerprint,
  parseAddressInput,
  validatePairAlias,
  type ParsedAddress,
  type RemoteOutputPreview,
} from './pairHelpers';
import { PairRemoteCard, type PairProbeMode } from './PairRemoteCard';
import { PairBridge, PairDoneView, PairRunningView, PairTopoBar } from './PairStageViews';
import type { EngineReport, HostItem, LocalIdentity, PairOS } from './types';

type PairStage = 'form' | 'running' | 'done';

type PairFailureState =
  | { kind: 'bootstrap'; title: string }
  | { kind: 'password'; title: string }
  | { kind: 'other'; title: string; report: EngineReport | null };

interface SubmittedPairTarget {
  alias: string;
  ip: string;
  port: number;
  user: string;
  preProbed: boolean;
}

interface PairFormDraft {
  targetOs: PairOS;
  addressText: string;
  userText: string;
  password: string;
  showPw: boolean;
  editingAlias: boolean;
  customAlias: string;
  serverIpError: string;
  serverAliasError: string;
}

interface DerivedPairForm {
  parsed: ParsedAddress;
  ipError: string;
  effectivePort: number;
  effectiveAlias: string;
  aliasError: string;
  showAliasInput: boolean;
  probeMode: PairProbeMode;
  collapsedReady: boolean;
  shouldPoll: boolean;
  addressPlaceholder: string;
  targetEndpoint: string;
  remotePreview: RemoteOutputPreview;
  myComputer: string;
  mineSub: string;
  pillTone: 'idle' | 'warn' | 'ok';
  pillSpin: boolean;
  pillText: string;
  canStart: boolean;
  primarySpin: boolean;
  primaryText: string;
  showForceTry: boolean;
}

const INITIAL_DRAFT: PairFormDraft = {
  targetOs: 'windows',
  addressText: '',
  userText: '',
  password: '',
  showPw: false,
  editingAlias: false,
  customAlias: '',
  serverIpError: '',
  serverAliasError: '',
};

function classifyFailedPairReport(
  report: EngineReport,
  ip: string,
  port: number,
  user: string,
): PairFailureState {
  const firstFail = report.Rows?.find(row => row.State === 'FAIL');
  const retry = report.Meta?.retry;
  if (retry === 'bootstrap') {
    const raw = firstFail?.Detail ?? '';
    const title = raw.includes('密码未发送')
      ? raw
      : `连不上 ${ip}:${port}（密码未发送）`;
    return { kind: 'bootstrap', title };
  }
  if (retry === 'password') {
    const title = firstFail?.Detail || `对方密码不对，或账号 ${user} 不存在`;
    return { kind: 'password', title };
  }
  const rawDetail = (firstFail?.Detail || '放钥匙失败').replace(/[。.]$/, '');
  const rawRemedy = (firstFail?.Remedy || '').replace(/[。.]$/, '');
  const baseDetail =
    firstFail?.Stage === 'whoami' && rawRemedy
      ? `${rawRemedy}（实际返回：${rawDetail}）`
      : rawDetail;
  const title =
    report.Meta?.rolledBack === true && !/已恢复原样|已回滚/.test(baseDetail)
      ? `${baseDetail}（对方设置已恢复原样）`
      : baseDetail;
  return { kind: 'other', title, report };
}

function derivePairForm(
  draft: PairFormDraft,
  stage: PairStage,
  probeStatus: PairProbeMode,
  manualShowCommand: boolean,
  failure: PairFailureState | null,
  identity: LocalIdentity,
  hosts: readonly HostItem[],
): DerivedPairForm {
  const isReady = probeStatus === 'ready';
  const parsed = parseAddressInput(draft.addressText, identity.ips ?? []);
  const ipError = parsed.error || draft.serverIpError;
  const effectivePort = parsed.port >= 1 && parsed.port <= 65535 ? parsed.port : 22;

  const existingAliases = new Set(hosts.map(item => item.alias.toLowerCase()));
  const generatedAlias = defaultPairAlias(draft.targetOs, parsed.ip);
  const effectiveAlias = draft.editingAlias ? draft.customAlias : generatedAlias;
  const computedAliasError = draft.editingAlias
    ? validatePairAlias(draft.customAlias, existingAliases)
    : parsed.ip && !ipError
      ? validatePairAlias(generatedAlias, existingAliases)
      : '';
  const aliasError = computedAliasError || draft.serverAliasError;
  const showAliasInput = draft.editingAlias || Boolean(aliasError);

  const hasValidIp = Boolean(parsed.ip) && !ipError;
  const probeMode: PairProbeMode = isReady
    ? 'ready'
    : failure?.kind === 'bootstrap'
      ? 'no_port'
      : probeStatus;
  const collapsedReady = stage === 'form' && isReady && !manualShowCommand;
  const shouldPoll = stage === 'form' && hasValidIp && !isReady;

  const myComputer = identity.computer ?? '这台电脑';
  const myIp = identity.ips?.[0] ?? '';
  const mineSub = [myComputer, myIp].filter(Boolean).join(' · ');
  const credentialsReady =
    hasValidIp &&
    Boolean(draft.userText.trim()) &&
    draft.password.length > 0 &&
    Boolean(effectiveAlias) &&
    !aliasError;
  const canStart = isReady && credentialsReady;

  const pillTone: 'idle' | 'warn' | 'ok' = isReady ? 'ok' : hasValidIp ? 'warn' : 'idle';
  const pillSpin = !isReady && shouldPoll;
  const pillText = isReady ? '对方已就绪' : hasValidIp ? '等待对方就绪' : '在这台填';

  let primaryText = '开始连接 ▶';
  let primarySpin = false;
  if (!hasValidIp) {
    primaryText = '先填对方地址与账号';
  } else if (!isReady) {
    primaryText = '等待右侧命令执行完毕…';
    primarySpin = shouldPoll;
  } else if (!credentialsReady) {
    primaryText = '填完账号与密码后开始连接';
  } else if (failure?.kind === 'other') {
    primaryText = '再试一次';
  }

  const showForceTry = stage === 'form' && hasValidIp && !isReady && probeMode !== 'idle';
  const subnetExamples = deriveSubnetExamples(identity.ips);
  const remotePreview = deriveRemoteOutputPreview({
    targetOs: draft.targetOs,
    hasValidIp,
    targetIp: parsed.ip,
    effectivePort,
    userText: draft.userText,
    localIps: identity.ips,
  });

  return {
    parsed,
    ipError,
    effectivePort,
    effectiveAlias,
    aliasError,
    showAliasInput,
    probeMode,
    collapsedReady,
    shouldPoll,
    addressPlaceholder: subnetExamples.singlePlaceholder,
    targetEndpoint: `${parsed.ip || subnetExamples.patternChip}:${effectivePort}`,
    remotePreview,
    myComputer,
    mineSub,
    pillTone,
    pillSpin,
    pillText,
    canStart,
    primarySpin,
    primaryText,
    showForceTry,
  };
}

function extractProbeFieldError(error: ApiError): string {
  return (
    error.body?.error?.fields?.ip ??
    error.body?.error?.fields?.port ??
    error.body?.error?.message ??
    error.message
  );
}

async function runSingleProbe(
  apiClient: ApiClient,
  ip: string,
  port: number,
  user: string,
  signal: AbortSignal,
): Promise<
  | { kind: 'aborted' }
  | { kind: 'ready'; fingerprint: string; detectedOs?: PairOS }
  | { kind: 'waiting' }
  | { kind: 'invalid'; message: string }
  | { kind: 'error'; error: unknown }
> {
  try {
    const res = await apiClient.probeReady(ip, port, signal, user);
    if (signal.aborted) return { kind: 'aborted' };
    if (res.ready) {
      return {
        kind: 'ready',
        fingerprint: res.hostKey?.fingerprint ?? '',
        detectedOs: res.detectedOs,
      };
    }
    return { kind: 'waiting' };
  } catch (error) {
    if (signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) {
      return { kind: 'aborted' };
    }
    if (error instanceof ApiError && error.disconnected) {
      return { kind: 'aborted' };
    }
    if (error instanceof ApiError && error.status === 400) {
      return { kind: 'invalid', message: extractProbeFieldError(error) };
    }
    return { kind: 'error', error };
  }
}

function usePairProbePolling({
  apiClient,
  shouldPoll,
  targetIp,
  targetPort,
  targetUser,
  probeRestartNonce,
  onProbeReady,
  onProbeWaiting,
  onProbeIdle,
  onProbeInvalidIp,
  onError,
}: {
  apiClient: ApiClient;
  shouldPoll: boolean;
  targetIp: string;
  targetPort: number;
  targetUser: string;
  probeRestartNonce: number;
  onProbeReady: (fingerprint: string, detectedOs?: PairOS) => void;
  onProbeWaiting: () => void;
  onProbeIdle: () => void;
  onProbeInvalidIp: (message: string) => void;
  onError: (error: unknown) => void;
}): void {
  const userRef = useRef(targetUser);
  userRef.current = targetUser;

  useEffect(() => {
    if (!shouldPoll) return;

    let cancelled = false;
    let timerId: number | null = null;
    let activeController: AbortController | null = null;
    const initialDelay = probeRestartNonce > 0 ? 0 : 300;

    const tick = async () => {
      if (cancelled) return;
      const controller = new AbortController();
      activeController = controller;
      const outcome = await runSingleProbe(
        apiClient,
        targetIp,
        targetPort,
        userRef.current,
        controller.signal,
      );
      if (cancelled || outcome.kind === 'aborted') return;
      if (outcome.kind === 'ready') {
        onProbeReady(outcome.fingerprint, outcome.detectedOs);
        return;
      }
      if (outcome.kind === 'invalid') {
        onProbeInvalidIp(outcome.message);
        return;
      }
      if (outcome.kind === 'error') {
        onProbeIdle();
        onError(outcome.error);
        return;
      }
      onProbeWaiting();
      timerId = window.setTimeout(() => {
        void tick();
      }, 1500);
    };

    timerId = window.setTimeout(() => {
      void tick();
    }, initialDelay);

    return () => {
      cancelled = true;
      if (timerId !== null) window.clearTimeout(timerId);
      activeController?.abort();
    };
  }, [
    apiClient,
    onError,
    onProbeIdle,
    onProbeInvalidIp,
    onProbeReady,
    onProbeWaiting,
    probeRestartNonce,
    shouldPoll,
    targetIp,
    targetPort,
  ]);
}

function usePairPasswordDomEffects({
  passwordInputRef,
  stage,
  focusPasswordNonce,
  runningRef,
  linkGenRef,
  linkAbortRef,
  apiClient,
}: {
  passwordInputRef: RefObject<HTMLInputElement | null>;
  stage: PairStage;
  focusPasswordNonce: number;
  runningRef: MutableRefObject<boolean>;
  linkGenRef: MutableRefObject<number>;
  linkAbortRef: MutableRefObject<AbortController | null>;
  apiClient: ApiClient;
}): void {
  useLayoutEffect(() => {
    if (focusPasswordNonce > 0 && stage === 'form') {
      passwordInputRef.current?.focus();
    }
  }, [focusPasswordNonce, passwordInputRef, stage]);

  useEffect(() => {
    return () => {
      const activeLink = linkAbortRef.current;
      linkAbortRef.current = null;
      activeLink?.abort();
      if (runningRef.current) {
        runningRef.current = false;
        linkGenRef.current += 1;
        void apiClient.pairCancel().catch(() => {});
      }
    };
  }, [apiClient, linkAbortRef, linkGenRef, runningRef]);
}

function PairFailureBanner({
  failure,
  diagCopied,
  onStartAutoWait,
  onCopyFailedReport,
}: {
  failure: PairFailureState | null;
  diagCopied: boolean;
  onStartAutoWait: () => void;
  onCopyFailedReport: () => void;
}) {
  const { t } = useI18n();
  if (!failure) return null;
  if (failure.kind === 'bootstrap') {
    return (
      <div className="banner warn" role="alert">
        <Icon name="alert" />
        <div>
          <b>{t(failure.title)}</b>
          <p>{t('请先完成右侧对方电脑操作。')}</p>
          <div className="acts">
            <button type="button" className="btn sm" onClick={onStartAutoWait}>
              <Icon name="pulse" />
              {t('自动等待')}
            </button>
          </div>
        </div>
      </div>
    );
  }
  if (failure.kind === 'password') {
    return (
      <div className="banner bad" role="alert">
        <Icon name="alert" />
        <div>
          <b>{t(failure.title)}</b>
          <p>{t('地址和账号已保留，重输密码即可。')}</p>
        </div>
      </div>
    );
  }
  return (
    <div className="banner bad" role="alert">
      <Icon name="alert" />
      <div>
        <b>{t(failure.title)}</b>
        {failure.report && (
          <div className="acts">
            <button
              type="button"
              className={`btn sm${diagCopied ? ' done' : ''}`}
              onClick={onCopyFailedReport}
            >
              <Icon name={diagCopied ? 'check' : 'copy'} />
              {diagCopied ? t('已复制') : t('复制问题详情')}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function PairAddressField({
  ipInputRef,
  addressText,
  placeholder,
  ipError,
  onAddressChange,
}: {
  ipInputRef: RefObject<HTMLInputElement | null>;
  addressText: string;
  placeholder: string;
  ipError: string;
  onAddressChange: (next: string) => void;
}) {
  const { t } = useI18n();
  return (
    <div className={ipError ? 'field err' : 'field'}>
      <label className="field-label" htmlFor="pair-ip">
        <span className="ab">A</span>
        {t('对方地址 (IP)')}
        <span className="hint">{t('可加 :端口')}</span>
      </label>
      <input
        id="pair-ip"
        ref={ipInputRef}
        type="text"
        name="ip"
        value={addressText}
        placeholder={t(placeholder)}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="none"
        spellCheck={false}
        aria-invalid={ipError ? 'true' : undefined}
        aria-describedby={ipError ? 'pair-ip-err' : undefined}
        onChange={event => onAddressChange(event.target.value)}
      />
      {ipError && (
        <span className="msg" id="pair-ip-err">
          <Icon name="alert" />
          {t(ipError)}
        </span>
      )}
    </div>
  );
}

function PairUserField({
  userInputRef,
  userText,
  isReady,
  onUserChange,
}: {
  userInputRef: RefObject<HTMLInputElement | null>;
  userText: string;
  isReady: boolean;
  onUserChange: (next: string) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="field">
      <label className="field-label" htmlFor="pair-user">
        <span className="ab">B</span>
        {t('对方登录账号')}
        {!isReady && <span className="hint">{t('对照 B')}</span>}
      </label>
      <input
        id="pair-user"
        ref={userInputRef}
        type="text"
        name="user"
        value={userText}
        placeholder="Administrator"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="none"
        spellCheck={false}
        onChange={event => onUserChange(event.target.value)}
      />
    </div>
  );
}

function PairPasswordField({
  passwordInputRef,
  password,
  showPw,
  onPasswordChange,
  onToggleShowPw,
}: {
  passwordInputRef: RefObject<HTMLInputElement | null>;
  password: string;
  showPw: boolean;
  onPasswordChange: (next: string) => void;
  onToggleShowPw: () => void;
}) {
  const { t } = useI18n();
  useLayoutEffect(() => {
    const input = passwordInputRef.current;
    if (!input) return;
    input.removeAttribute('value');
    if (input.value !== password) {
      input.value = password;
    }
  }, [password, passwordInputRef, showPw]);

  return (
    <div className="field">
      <label className="field-label" htmlFor="pair-pw">
        <span className="ab k">
          <Icon name="key" />
        </span>
        {t('对方登录密码')}
        <span className="hint">{t('只用一次，不保存')}</span>
      </label>
      <span className="pwrow">
        <input
          id="pair-pw"
          ref={passwordInputRef}
          type={showPw ? 'text' : 'password'}
          name="password"
          autoComplete="off"
          placeholder={t('对方电脑的开机/登录密码')}
          onChange={event => onPasswordChange(event.target.value)}
        />
        <button
          className="btn"
          type="button"
          aria-pressed={showPw}
          onClick={onToggleShowPw}
        >
          <Icon name="eye" />
          {showPw ? t('隐藏') : t('显示')}
        </button>
      </span>
    </div>
  );
}

function PairAliasControl({
  aliasInputRef,
  showAliasInput,
  effectiveAlias,
  aliasError,
  onExpandAlias,
  onAliasChange,
}: {
  aliasInputRef: RefObject<HTMLInputElement | null>;
  showAliasInput: boolean;
  effectiveAlias: string;
  aliasError: string;
  onExpandAlias: () => void;
  onAliasChange: (next: string) => void;
}) {
  const { t } = useI18n();
  if (!showAliasInput) {
    return (
      <div className="alias-inline">
        <span>{t('连接名')}</span>
        <code>{effectiveAlias}</code>
        <button className="btn sm ghost" type="button" onClick={onExpandAlias}>
          <Icon name="edit" />
          {t('改名')}
        </button>
      </div>
    );
  }

  return (
    <div className={aliasError ? 'field err' : 'field'}>
      <label className="field-label" htmlFor="pair-alias">
        {t('给它起个名字')}
      </label>
      <input
        id="pair-alias"
        ref={aliasInputRef}
        type="text"
        name="alias"
        value={effectiveAlias}
        placeholder={t('支持中文，如「办公室电脑」')}
        autoComplete="off"
        spellCheck={false}
        aria-invalid={aliasError ? 'true' : undefined}
        aria-describedby={aliasError ? 'pair-alias-err' : undefined}
        onChange={event => onAliasChange(event.target.value)}
      />
      {aliasError && (
        <span className="msg" id="pair-alias-err">
          <Icon name="alert" />
          {t(aliasError)}
        </span>
      )}
    </div>
  );
}

function PairMineCard({
  derived,
  draft,
  isReady,
  fingerprint,
  failure,
  diagCopied,
  ipInputRef,
  userInputRef,
  passwordInputRef,
  aliasInputRef,
  onAddressChange,
  onUserChange,
  onPasswordChange,
  onToggleShowPw,
  onExpandAlias,
  onAliasChange,
  onStartAutoWait,
  onForceTry,
  onCopyFailedReport,
  onCancel,
  onSubmit,
}: {
  derived: DerivedPairForm;
  draft: PairFormDraft;
  isReady: boolean;
  fingerprint: string;
  failure: PairFailureState | null;
  diagCopied: boolean;
  ipInputRef: RefObject<HTMLInputElement | null>;
  userInputRef: RefObject<HTMLInputElement | null>;
  passwordInputRef: RefObject<HTMLInputElement | null>;
  aliasInputRef: RefObject<HTMLInputElement | null>;
  onAddressChange: (next: string) => void;
  onUserChange: (next: string) => void;
  onPasswordChange: (next: string) => void;
  onToggleShowPw: () => void;
  onExpandAlias: () => void;
  onAliasChange: (next: string) => void;
  onStartAutoWait: () => void;
  onForceTry: () => void;
  onCopyFailedReport: () => void;
  onCancel: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const { t } = useI18n();
  const pillClass = `pill ${derived.pillTone}${derived.pillSpin ? ' has-spin' : ''}`;
  const submitClass = derived.canStart
    ? 'btn pri lg full'
    : `btn lg full${derived.primarySpin ? ' waiting-disabled' : ''}`;

  return (
    <section className="pcard card-mine" aria-label={t('在这台电脑填写对方信息')}>
      <div className="host-hd">
        <span className="pc-glyph">
          <Icon name="laptop" />
        </span>
        <div className="meta">
          <b>{t('这台电脑（我）')}</b>
          <span>{t(derived.mineSub)}</span>
        </div>
        <span className={pillClass}>
          {derived.pillSpin && <progress className="spin" aria-label={t('等待对方就绪')} />}
          {t(derived.pillText)}
        </span>
      </div>
      <form className="pcard-body" onSubmit={onSubmit} noValidate>
        <div className="whose-tag">
          <Icon name="server" />
          <span>{t('以下全填【对方电脑】的信息')}</span>
        </div>
        <PairFailureBanner
          failure={failure}
          diagCopied={diagCopied}
          onStartAutoWait={onStartAutoWait}
          onCopyFailedReport={onCopyFailedReport}
        />
        <PairAddressField
          ipInputRef={ipInputRef}
          addressText={draft.addressText}
          placeholder={derived.addressPlaceholder}
          ipError={derived.ipError}
          onAddressChange={onAddressChange}
        />
        <PairUserField
          userInputRef={userInputRef}
          userText={draft.userText}
          isReady={isReady}
          onUserChange={onUserChange}
        />
        <PairPasswordField
          passwordInputRef={passwordInputRef}
          password={draft.password}
          showPw={draft.showPw}
          onPasswordChange={onPasswordChange}
          onToggleShowPw={onToggleShowPw}
        />
        <PairAliasControl
          aliasInputRef={aliasInputRef}
          showAliasInput={derived.showAliasInput}
          effectiveAlias={derived.effectiveAlias}
          aliasError={derived.aliasError}
          onExpandAlias={onExpandAlias}
          onAliasChange={onAliasChange}
        />
        <details className="fp-details">
          <summary>{t('高级：对方身份指纹（首次自动信任）')}</summary>
          <p>{fingerprint ? t(groupedFingerprint(fingerprint)) : t('连通后自动读取')}</p>
        </details>
        <div className="pair-foot-acts">
          <button className="btn ghost" type="button" onClick={onCancel}>
            {t('取消')}
          </button>
          <button
            className={submitClass}
            id="start-pair"
            type="submit"
            disabled={!derived.canStart}
          >
            {derived.primarySpin && <progress className="spin" aria-label={t('等待对方就绪')} />}
            {t(derived.primaryText)}
          </button>
        </div>
        {derived.showForceTry && (
          <div className="pair-escape">
            <span>{t('已在对方跑完命令仍未变绿？')}</span>
            <button type="button" onClick={onForceTry}>
              {t('强制尝试一次')}
            </button>
          </div>
        )}
      </form>
    </section>
  );
}

function resolveHalfTopoProps(probeMode: PairProbeMode, targetEndpoint: string): {
  sub: string;
  statusText: string;
  statusCls: 'ok' | 'wait' | 'bad';
} {
  if (probeMode === 'waiting') {
    return { sub: targetEndpoint, statusText: '检测中…', statusCls: 'wait' };
  }
  if (probeMode === 'no_port') {
    return { sub: targetEndpoint, statusText: '未连通', statusCls: 'bad' };
  }
  if (probeMode === 'ready') {
    return { sub: targetEndpoint, statusText: '✓ SSH 已就绪', statusCls: 'ok' };
  }
  return { sub: '先去这台操作', statusText: '连过去', statusCls: 'wait' };
}

function PairFormStage({
  apiClient,
  derived,
  targetOs,
  mineCard,
  onBack,
  onShowCommand,
  onSelectOs,
  onNotify,
  onError,
}: {
  apiClient: ApiClient;
  derived: DerivedPairForm;
  targetOs: PairOS;
  mineCard: React.ReactNode;
  onBack: () => void;
  onShowCommand: () => void;
  onSelectOs: (next: PairOS) => void;
  onNotify: (message: string, options?: { error?: boolean }) => void;
  onError: (error: unknown) => void;
}) {
  const { lang, t } = useI18n();
  const header = (
    <>
      <button type="button" className="crumb" onClick={onBack}>
        <Icon name="back" />
        {t('我能连的电脑')}
      </button>
      <div className="ph pair-ph">
        <div>
          <h1>{t('连一台新电脑')}</h1>
        </div>
      </div>
    </>
  );

  if (derived.collapsedReady) {
    return (
      <div className="pair-solo">
        {header}
        <PairTopoBar
          myComputer={derived.myComputer}
          targetLabel={t('对方电脑')}
          targetSub={derived.targetEndpoint}
          statusText={t('✓ SSH 已就绪')}
          statusCls="ok"
          extraButton={
            <button type="button" className="btn sm ghost" onClick={onShowCommand}>
              {t('看命令')}
            </button>
          }
        />
        {mineCard}
      </div>
    );
  }

  const [osTitle] = getOsMeta(targetOs);
  const half = resolveHalfTopoProps(derived.probeMode, derived.targetEndpoint);

  return (
    <>
      {header}
      <PairTopoBar
        myComputer={derived.myComputer}
        targetLabel={lang === 'en' ? `Target Computer (${osTitle})` : `对方电脑（${osTitle}）`}
        targetSub={t(half.sub)}
        statusText={t(half.statusText)}
        statusCls={half.statusCls}
        className="half-only"
      />
      <div className="pair-stage">
        {mineCard}
        <PairBridge
          mode={derived.probeMode}
          backLabel={derived.remotePreview.bridgeBackLabel}
        />
        <PairRemoteCard
          apiClient={apiClient}
          targetOs={targetOs}
          effectivePort={derived.effectivePort}
          probeMode={derived.probeMode}
          targetEndpoint={derived.targetEndpoint}
          preview={derived.remotePreview}
          onSelectOs={onSelectOs}
          onNotify={onNotify}
          onError={onError}
        />
      </div>
    </>
  );
}

function validateBeforeSubmit(
  derived: DerivedPairForm,
  draft: PairFormDraft,
  refs: {
    ip: RefObject<HTMLInputElement | null>;
    user: RefObject<HTMLInputElement | null>;
    pw: RefObject<HTMLInputElement | null>;
    alias: RefObject<HTMLInputElement | null>;
  },
): { ok: true; user: string } | { ok: false; expandAlias: boolean } {
  if (!derived.parsed.ip || derived.ipError) {
    refs.ip.current?.focus();
    return { ok: false, expandAlias: false };
  }
  const trimmedUser = draft.userText.trim();
  if (!trimmedUser) {
    refs.user.current?.focus();
    return { ok: false, expandAlias: false };
  }
  if (!draft.password) {
    refs.pw.current?.focus();
    return { ok: false, expandAlias: false };
  }
  if (!derived.effectiveAlias || derived.aliasError) {
    refs.alias.current?.focus();
    return { ok: false, expandAlias: !draft.editingAlias };
  }
  return { ok: true, user: trimmedUser };
}

function parseLinkBadRequest(error: unknown): {
  disconnected: boolean;
  ipFieldError?: string;
  aliasFieldError?: string;
} {
  if (!(error instanceof ApiError)) {
    return { disconnected: false };
  }
  if (error.disconnected) {
    return { disconnected: true };
  }
  if (error.status === 400) {
    const fields = error.body?.error?.fields;
    if (fields?.ip || fields?.port) {
      return { disconnected: false, ipFieldError: fields.ip ?? fields.port ?? error.message };
    }
    if (fields?.alias) {
      return { disconnected: false, aliasFieldError: fields.alias };
    }
  }
  return { disconnected: false };
}

function resolveCompletedAlias(report: EngineReport, fallbackAlias: string): string {
  const metaAlias = report.Meta?.alias;
  return typeof metaAlias === 'string' && metaAlias ? metaAlias : fallbackAlias;
}

type PairLinkAttemptOutcome =
  | { kind: 'aborted' }
  | { kind: 'cancelled' }
  | { kind: 'success'; report: EngineReport }
  | { kind: 'failed_report'; failure: PairFailureState }
  | { kind: 'disconnected' }
  | { kind: 'ip_error'; message: string }
  | { kind: 'alias_error'; message: string }
  | { kind: 'error'; error: unknown };

async function executePairLinkAttempt({
  apiClient,
  submitted,
  targetOs,
  fingerprint,
  password,
  signal,
}: {
  apiClient: ApiClient;
  submitted: SubmittedPairTarget;
  targetOs: PairOS;
  fingerprint: string;
  password: string;
  signal: AbortSignal;
}): Promise<PairLinkAttemptOutcome> {
  try {
    const report = await apiClient.pairLink(
      {
        ip: submitted.ip,
        port: submitted.port,
        user: submitted.user,
        alias: submitted.alias,
        os: targetOs,
        ...(fingerprint ? { fingerprint } : {}),
        password,
      },
      signal,
    );
    if (signal.aborted) {
      return { kind: 'aborted' };
    }
    if (report.Meta?.cancelled === true) {
      return { kind: 'cancelled' };
    }
    if (report.Success) {
      return { kind: 'success', report };
    }
    return {
      kind: 'failed_report',
      failure: classifyFailedPairReport(report, submitted.ip, submitted.port, submitted.user),
    };
  } catch (error) {
    if (signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) {
      return { kind: 'aborted' };
    }
    const badReq = parseLinkBadRequest(error);
    if (badReq.disconnected) return { kind: 'disconnected' };
    if (badReq.ipFieldError) return { kind: 'ip_error', message: badReq.ipFieldError };
    if (badReq.aliasFieldError) return { kind: 'alias_error', message: badReq.aliasFieldError };
    return { kind: 'error', error };
  }
}

async function copyFailureDiagnostic(
  apiClient: ApiClient,
  failure: PairFailureState | null,
  onCopied: () => void,
  onNotify: (message: string, options?: { error?: boolean }) => void,
  onError: (error: unknown) => void,
): Promise<void> {
  if (failure?.kind !== 'other' || !failure.report) return;
  try {
    const ack = await apiClient.writeClipboard(JSON.stringify(failure.report, null, 2));
    if (!ack.ok) {
      onNotify(formatClipboardFailure(ack), { error: true });
      return;
    }
    onCopied();
    onNotify('已复制到剪贴板');
  } catch (error) {
    onError(error);
  }
}

interface OutcomeContext {
  editingAlias: boolean;
  customAlias: string;
  submittedAlias: string;
  patchDraft: (patch: Partial<PairFormDraft>) => void;
  setStage: (next: PairStage) => void;
  setDoneReport: (report: EngineReport) => void;
  bumpDoneNonce: () => void;
  setFailure: (next: PairFailureState | null) => void;
  setProbeStatus: (mode: PairProbeMode) => void;
  bumpFocusPassword: () => void;
  onHostAdded: () => Promise<HostItem[]>;
  onError: (error: unknown) => void;
}

function handleLinkOutcome(outcome: PairLinkAttemptOutcome, ctx: OutcomeContext): void {
  if (outcome.kind === 'disconnected' || outcome.kind === 'aborted') return;
  if (outcome.kind === 'cancelled') {
    ctx.patchDraft({ password: '' });
    ctx.setStage('form');
    return;
  }
  if (outcome.kind === 'success') {
    ctx.patchDraft({ password: '' });
    ctx.setDoneReport(outcome.report);
    ctx.bumpDoneNonce();
    ctx.setStage('done');
    void ctx.onHostAdded().catch(() => {});
    return;
  }
  if (outcome.kind === 'failed_report') {
    ctx.setFailure(outcome.failure);
    if (outcome.failure.kind === 'bootstrap') {
      ctx.setProbeStatus('no_port');
    } else if (outcome.failure.kind === 'password') {
      ctx.patchDraft({ password: '' });
      ctx.bumpFocusPassword();
    }
    ctx.setStage('form');
    return;
  }
  if (outcome.kind === 'ip_error') {
    ctx.patchDraft({ serverIpError: outcome.message });
  } else if (outcome.kind === 'alias_error') {
    ctx.patchDraft({
      editingAlias: true,
      customAlias: ctx.editingAlias ? ctx.customAlias : ctx.submittedAlias,
      serverAliasError: outcome.message,
    });
  } else {
    ctx.onError(outcome.error);
  }
  ctx.setStage('form');
}

export function PairWorkspace({
  apiClient,
  identity,
  hosts,
  onBackToList,
  onHostAdded,
  onOpenTerminal,
  onNotify,
  onError,
}: {
  apiClient: ApiClient;
  identity: LocalIdentity;
  hosts: HostItem[];
  onBackToList: () => void;
  onHostAdded: () => Promise<HostItem[]>;
  onOpenTerminal: (alias: string) => void;
  onNotify: (message: string, options?: { error?: boolean }) => void;
  onError: (error: unknown) => void;
}) {
  const [stage, setStage] = useState<PairStage>('form');
  const [draft, setDraft] = useState<PairFormDraft>(INITIAL_DRAFT);
  const [probeStatus, setProbeStatus] = useState<PairProbeMode>('idle');
  const isReady = probeStatus === 'ready';
  const [fingerprint, setFingerprint] = useState('');
  const [manualShowCommand, setManualShowCommand] = useState(false);
  const [probeRestartNonce, setProbeRestartNonce] = useState(0);
  const [failure, setFailure] = useState<PairFailureState | null>(null);
  const [diagCopied, setDiagCopied] = useState(false);
  const [focusPasswordNonce, setFocusPasswordNonce] = useState(0);
  const [activeTarget, setActiveTarget] = useState<SubmittedPairTarget | null>(null);
  const [doneReport, setDoneReport] = useState<EngineReport | null>(null);
  const [doneNonce, setDoneNonce] = useState(0);

  const ipInputRef = useRef<HTMLInputElement | null>(null);
  const userInputRef = useRef<HTMLInputElement | null>(null);
  const passwordInputRef = useRef<HTMLInputElement | null>(null);
  const aliasInputRef = useRef<HTMLInputElement | null>(null);
  const linkGenRef = useRef(0);
  const runningRef = useRef(false);
  const linkAbortRef = useRef<AbortController | null>(null);

  const patchDraft = (patch: Partial<PairFormDraft>) => {
    setDraft(prev => ({ ...prev, ...patch }));
  };

  const derived = derivePairForm(
    draft,
    stage,
    probeStatus,
    manualShowCommand,
    failure,
    identity,
    hosts,
  );

  usePairPasswordDomEffects({
    passwordInputRef,
    stage,
    focusPasswordNonce,
    runningRef,
    linkGenRef,
    linkAbortRef,
    apiClient,
  });

  const handleProbeReady = useCallback((nextFp: string, detectedOs?: PairOS) => {
    setProbeStatus('ready');
    setManualShowCommand(false);
    setFingerprint(nextFp);
    setFailure(prev => (prev?.kind === 'bootstrap' ? null : prev));
    if (detectedOs) {
      setDraft(prev => (prev.targetOs === detectedOs ? prev : { ...prev, targetOs: detectedOs }));
    }
  }, []);

  const handleProbeWaiting = useCallback(() => {
    setProbeStatus('waiting');
  }, []);

  const handleProbeIdle = useCallback(() => {
    setProbeStatus('idle');
  }, []);

  const handleProbeInvalidIp = useCallback((message: string) => {
    setDraft(prev => ({ ...prev, serverIpError: message }));
    setProbeStatus('idle');
  }, []);

  usePairProbePolling({
    apiClient,
    shouldPoll: derived.shouldPoll,
    targetIp: derived.parsed.ip,
    targetPort: derived.parsed.port,
    targetUser: draft.userText.trim(),
    probeRestartNonce,
    onProbeReady: handleProbeReady,
    onProbeWaiting: handleProbeWaiting,
    onProbeIdle: handleProbeIdle,
    onProbeInvalidIp: handleProbeInvalidIp,
    onError,
  });
  const abortInFlightLink = () => {
    const controller = linkAbortRef.current;
    linkAbortRef.current = null;
    controller?.abort();
  };

  const handleBackFromWorkspace = async () => {
    const wasRunning = runningRef.current;
    if (wasRunning) {
      linkGenRef.current += 1;
      runningRef.current = false;
      abortInFlightLink();
      await apiClient.pairCancel().catch(() => {});
    }
    patchDraft({ password: '' });
    onBackToList();
  };

  const handleCancelRunning = async () => {
    linkGenRef.current += 1;
    runningRef.current = false;
    abortInFlightLink();
    await apiClient.pairCancel().catch(() => {});
    patchDraft({ password: '' });
    setStage('form');
  };

  const handlePairAnother = () => {
    linkGenRef.current += 1;
    runningRef.current = false;
    abortInFlightLink();
    setStage('form');
    setDraft(INITIAL_DRAFT);
    setProbeStatus('idle');
    setFingerprint('');
    setManualShowCommand(false);
    setProbeRestartNonce(0);
    setFailure(null);
    setDiagCopied(false);
    setActiveTarget(null);
    setDoneReport(null);
    window.scrollTo({ top: 0 });
  };

  const runValidatedLinkAttempt = async () => {
    const check = validateBeforeSubmit(derived, draft, {
      ip: ipInputRef,
      user: userInputRef,
      pw: passwordInputRef,
      alias: aliasInputRef,
    });
    if (!check.ok) {
      if (check.expandAlias) {
        patchDraft({ editingAlias: true, customAlias: derived.effectiveAlias });
      }
      return;
    }

    const gen = ++linkGenRef.current;
    const submitted: SubmittedPairTarget = {
      alias: derived.effectiveAlias,
      ip: derived.parsed.ip,
      port: derived.parsed.port,
      user: check.user,
      preProbed: isReady,
    };
    abortInFlightLink();
    const controller = new AbortController();
    linkAbortRef.current = controller;
    setActiveTarget(submitted);
    setFailure(null);
    setDiagCopied(false);
    runningRef.current = true;
    setStage('running');

    const outcome = await executePairLinkAttempt({
      apiClient,
      submitted,
      targetOs: draft.targetOs,
      fingerprint,
      password: draft.password,
      signal: controller.signal,
    });
    if (linkAbortRef.current === controller) {
      linkAbortRef.current = null;
    }
    if (linkGenRef.current !== gen) return;
    runningRef.current = false;
    handleLinkOutcome(outcome, {
      editingAlias: draft.editingAlias,
      customAlias: draft.customAlias,
      submittedAlias: submitted.alias,
      patchDraft,
      setStage,
      setDoneReport,
      bumpDoneNonce: () => setDoneNonce(prev => prev + 1),
      setFailure,
      setProbeStatus,
      bumpFocusPassword: () => setFocusPasswordNonce(prev => prev + 1),
      onHostAdded,
      onError,
    });
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!isReady) {
      return;
    }
    await runValidatedLinkAttempt();
  };

  const handleForceTry = async () => {
    setProbeRestartNonce(prev => prev + 1);
    await runValidatedLinkAttempt();
  };

  if (stage === 'running' && activeTarget) {
    return (
      <PairRunningView
        myComputer={derived.myComputer}
        alias={activeTarget.alias}
        user={activeTarget.user}
        ip={activeTarget.ip}
        port={activeTarget.port}
        preProbed={activeTarget.preProbed}
        onBack={() => void handleBackFromWorkspace()}
        onCancel={() => void handleCancelRunning()}
      />
    );
  }

  if (stage === 'done' && activeTarget && doneReport) {
    const resolvedAlias = resolveCompletedAlias(doneReport, activeTarget.alias);
    return (
      <PairDoneView
        key={doneNonce}
        apiClient={apiClient}
        myComputer={derived.myComputer}
        alias={resolvedAlias}
        user={activeTarget.user}
        ip={activeTarget.ip}
        port={activeTarget.port}
        report={doneReport}
        onPairAnother={handlePairAnother}
        onFinish={() => void handleBackFromWorkspace()}
        onOpenTerminal={() => onOpenTerminal(resolvedAlias)}
        onNotify={onNotify}
        onError={onError}
      />
    );
  }

  const mineCard = (
    <PairMineCard
      derived={derived}
      draft={draft}
      isReady={isReady}
      fingerprint={fingerprint}
      failure={failure}
      diagCopied={diagCopied}
      ipInputRef={ipInputRef}
      userInputRef={userInputRef}
      passwordInputRef={passwordInputRef}
      aliasInputRef={aliasInputRef}
      onAddressChange={next => {
        patchDraft({ addressText: next, serverIpError: '' });
        setProbeStatus('idle');
        setFingerprint('');
        setManualShowCommand(false);
        setProbeRestartNonce(0);
        if (failure?.kind === 'bootstrap') setFailure(null);
      }}
      onUserChange={userText => patchDraft({ userText })}
      onPasswordChange={password => patchDraft({ password })}
      onToggleShowPw={() => patchDraft({ showPw: !draft.showPw })}
      onExpandAlias={() => patchDraft({ editingAlias: true, customAlias: derived.effectiveAlias })}
      onAliasChange={customAlias =>
        patchDraft({ editingAlias: true, customAlias, serverAliasError: '' })
      }
      onStartAutoWait={() => {
        setFailure(null);
        setProbeStatus('waiting');
        setProbeRestartNonce(prev => prev + 1);
      }}
      onForceTry={() => void handleForceTry()}
      onCopyFailedReport={() =>
        void copyFailureDiagnostic(
          apiClient,
          failure,
          () => setDiagCopied(true),
          onNotify,
          onError,
        )
      }
      onCancel={() => void handleBackFromWorkspace()}
      onSubmit={event => void handleSubmit(event)}
    />
  );

  return (
    <PairFormStage
      apiClient={apiClient}
      derived={derived}
      targetOs={draft.targetOs}
      mineCard={mineCard}
      onBack={() => void handleBackFromWorkspace()}
      onShowCommand={() => setManualShowCommand(true)}
      onSelectOs={targetOs => patchDraft({ targetOs })}
      onNotify={onNotify}
      onError={onError}
    />
  );
}
