import type { ReactNode } from 'react';
import { computeDetailChecks, type CheckItemRow, type CheckVisualState } from './checks';
import { useI18n } from './i18n';
import { getOsMeta, Icon, OsBadge, type IconName } from './icons';
import { formatHostEndpoint } from './pairHelpers';
import { StatusPill } from './ShellViews';
import type {
  EngineReport,
  HostDisplayStatus,
  HostFingerprints,
  HostItem,
  ManagementAction,
} from './types';

const TECHNICAL_ALIAS_RE = /^[A-Za-z0-9._:-]+$/;

const CHECK_ICONS: Record<CheckVisualState, IconName> = {
  pass: 'check',
  fail: 'x',
  wait: 'chev',
};

function DetailStatusBanner({
  host,
  status,
  running,
  onOpenManagement,
  onFullTest,
}: {
  host: HostItem;
  status: HostDisplayStatus;
  running: boolean;
  onOpenManagement: (action: ManagementAction) => void;
  onFullTest: () => void;
}) {
  const { t } = useI18n();
  if (!host.managed) {
    return (
      <div className="banner info">
        <Icon name="info" />
        <div>
          <b>{t('原有手写配置（只读）')}</b>
          <p>{t('想在这里改名或删除，先「交给本程序管理」。')}</p>
          <div className="acts">
            <button
              type="button"
              className="btn sm"
              onClick={() => onOpenManagement('adopt')}
            >
              {t('交给本程序管理')}
            </button>
          </div>
        </div>
      </div>
    );
  }
  if (status === 'unreachable') {
    return (
      <div className="banner bad">
        <Icon name="alert" />
        <div>
          <b>{t(`连不上 ${host.ip}:${host.port}`)}</b>
          <p>{t('对方可能关机或换了 IP。')}</p>
          <div className="acts">
            <button
              type="button"
              className="btn sm pri"
              onClick={() => onOpenManagement('edit')}
            >
              <Icon name="edit" />
              {t('改地址')}
            </button>
            <button
              type="button"
              className="btn sm"
              disabled={running}
              onClick={onFullTest}
            >
              <Icon name="pulse" />
              {t('再测一次')}
            </button>
          </div>
        </div>
      </div>
    );
  }
  if (status === 'auth_failed') {
    return (
      <div className="banner bad">
        <Icon name="alert" />
        <div>
          <b>{t('对方不认这台电脑的钥匙了')}</b>
          <p>{t('输一次对方密码即可重新放好。')}</p>
          <div className="acts">
            <button
              type="button"
              className="btn sm pri"
              onClick={() => onOpenManagement('repair')}
            >
              <Icon name="key" />
              {t('重新配对')}
            </button>
          </div>
        </div>
      </div>
    );
  }
  if (status === 'hostkey_changed') {
    return (
      <div className="banner bad">
        <Icon name="alert" />
        <div>
          <b>{t('对方电脑的身份变了')}</b>
          <p>{t('先核对身份指纹，不要直接连过去。')}</p>
          <div className="acts">
            <button
              type="button"
              className="btn sm pri"
              onClick={() => onOpenManagement('retrust')}
            >
              {t('对比指纹')}
            </button>
          </div>
        </div>
      </div>
    );
  }
  return null;
}

export function ChecksList({ checks }: { checks: CheckItemRow[] }) {
  const { t } = useI18n();
  return (
    <ul className="checks">
      {checks.map(item => (
        <li className={item.state} key={item.label}>
          <span className="ic">
            <Icon name={CHECK_ICONS[item.state]} />
          </span>
          <span className="check-label">{t(item.label)}</span>
          <span className="d">
            {t(item.detail)}
            {item.remedy && <><br />{t(item.remedy)}</>}
          </span>
        </li>
      ))}
    </ul>
  );
}

function untestedSummaryText(status: HostDisplayStatus): string {
  if (status === 'port_open') return '仅确认了端口已通。';
  if (status === 'ok') return '快速检查已通过。';
  return '需要完整测试。';
}

function DetailCheckPanel({
  checks,
  raw,
  status,
  running,
  hasTest,
  lastTime,
  onFullTest,
}: {
  checks: CheckItemRow[];
  raw: boolean;
  status: HostDisplayStatus;
  running: boolean;
  hasTest: boolean;
  lastTime: string;
  onFullTest: () => void;
}) {
  const { t } = useI18n();
  const allPassed = !running && checks.every(item => item.state === 'pass');
  const hasFailure = !running && checks.some(item => item.state === 'fail');
  const buttonLabel = t(raw && !hasTest ? '完整测试' : '再测一次');

  const testButton = (
    <button type="button" className="btn sm" disabled={running} onClick={onFullTest}>
      <Icon name="pulse" />
      {buttonLabel}
    </button>
  );

  if (allPassed) {
    return (
      <div className="card">
        <div className="row">
          <span className="okdot">
            <Icon name="check" />
          </span>
          <div className="grow">
            <div className="t">{t('6 项检查全部通过')}</div>
            <div className="d">{t(`上次测试：${lastTime}`)}</div>
          </div>
          {testButton}
        </div>
        <details className="sum">
          <summary>
            <Icon name="chev" className="i chev" />
            {t('查看明细')}
          </summary>
          <ChecksList checks={checks} />
        </details>
      </div>
    );
  }

  if (!running && !hasTest && (raw || !hasFailure)) {
    return (
      <div className="card">
        <div className="row">
          <div className="grow">
            <div className="t">{t('还没做过完整 6 项测试')}</div>
            <div className="d">{t(untestedSummaryText(status))}</div>
          </div>
          <button type="button" className="btn sm" onClick={onFullTest}>
            <Icon name="pulse" />
            {t('完整测试')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="card">
      <ChecksList checks={checks} />
      <div className="row">
        <div className="grow d">{running ? t('正在测试……') : t(`上次测试：${lastTime}`)}</div>
        {testButton}
      </div>
    </div>
  );
}

function DetailConnectCard({
  alias,
  cmdCopied,
  unhealthy,
  disableConnect,
  onCopyCommand,
  onOpenTerminal,
}: {
  alias: string;
  cmdCopied: boolean;
  unhealthy: boolean;
  disableConnect: boolean;
  onCopyCommand: () => void;
  onOpenTerminal: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="card">
      <div className="row tight-head">
        <span className="grow">
          <span className="t">{t('终端连接命令')}</span>
        </span>
      </div>
      <div style={{ padding: '0 18px 14px' }}>
        <div className="code">
          <span>ssh {alias}</span>
          <button
            type="button"
            className={`btn sm${cmdCopied ? ' done' : ''}`}
            onClick={onCopyCommand}
          >
            <Icon name={cmdCopied ? 'check' : 'copy'} />
            {cmdCopied ? t('已复制') : t('复制')}
          </button>
        </div>
      </div>
      <div className="row">
        <div className="grow">
          <div className="t">{t('打开终端并连过去')}</div>
        </div>
        <button
          type="button"
          className={`btn sm${unhealthy ? '' : ' pri'}`}
          disabled={disableConnect}
          onClick={onOpenTerminal}
        >
          <Icon name="term" />
          {t('连接')}
        </button>
      </div>
    </div>
  );
}

function InfoEditRow({
  label,
  value,
  readOnly,
  onEdit,
}: {
  label: string;
  value: string;
  readOnly: boolean;
  onEdit: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="row">
      <div className="grow">
        <div className="d">{t(label)}</div>
        <div className="t">{value}</div>
      </div>
      {!readOnly && (
        <button type="button" className="btn sm ghost" onClick={onEdit}>
          <Icon name="edit" />
          {t('修改')}
        </button>
      )}
    </div>
  );
}

function FingerprintRow({
  alias,
  fingerprintRecord,
  onFetchFingerprint,
  onCopyText,
}: {
  alias: string;
  fingerprintRecord: HostFingerprints | undefined;
  onFetchFingerprint: () => void;
  onCopyText: (text: string, key: string) => void;
}) {
  const { t } = useI18n();
  if (fingerprintRecord === undefined) {
    return (
      <div className="row">
        <div className="grow">
          <div className="t">{t('对方身份指纹')}</div>
          <div className="v trunc">{t('点击查看')}</div>
        </div>
        <button type="button" className="btn sm" onClick={onFetchFingerprint}>
          <Icon name="info" />
          {t('查看指纹')}
        </button>
      </div>
    );
  }

  const recorded = fingerprintRecord.old;
  if (typeof recorded === 'string' && recorded.length > 0) {
    return (
      <div className="row">
        <div className="grow">
          <div className="t">{t('对方身份指纹')}</div>
          <div className="v trunc">{recorded}</div>
        </div>
        <button
          type="button"
          className="btn sm"
          onClick={() => onCopyText(recorded, `fp:${alias}`)}
        >
          <Icon name="copy" />
          {t('复制指纹')}
        </button>
      </div>
    );
  }

  return (
    <div className="row">
      <div className="grow">
        <div className="t">{t('对方身份指纹')}</div>
        <div className="v trunc">{t('未记录指纹')}</div>
      </div>
    </div>
  );
}

function DetailInfoPanel({
  host,
  raw,
  fingerprintRecord,
  onFetchFingerprint,
  onCopyText,
  onOpenManagement,
}: {
  host: HostItem;
  raw: boolean;
  fingerprintRecord: HostFingerprints | undefined;
  onFetchFingerprint: () => void;
  onCopyText: (text: string, key: string) => void;
  onOpenManagement: (action: ManagementAction) => void;
}) {
  const { t } = useI18n();
  return (
    <>
      <h2 className="sec">{t('对方连接信息')}</h2>
      <div className="card">
        <InfoEditRow
          label="名字"
          value={host.alias}
          readOnly={raw}
          onEdit={() => onOpenManagement('rename')}
        />
        <InfoEditRow
          label="对方地址与端口"
          value={`${host.ip} : ${host.port}`}
          readOnly={raw}
          onEdit={() => onOpenManagement('edit')}
        />
        <InfoEditRow
          label="对方账号"
          value={host.user}
          readOnly={raw}
          onEdit={() => onOpenManagement('edit')}
        />
      </div>

      <h2 className="sec">{t('安全')}</h2>
      <div className="card">
        <FingerprintRow
          alias={host.alias}
          fingerprintRecord={fingerprintRecord}
          onFetchFingerprint={onFetchFingerprint}
          onCopyText={onCopyText}
        />
        {!raw && (
          <div className="row">
            <div className="grow">
              <div className="t">{t('对方重装过系统？')}</div>
              <div className="d">{t('重装后需重新确认指纹。')}</div>
            </div>
            <button
              type="button"
              className="btn sm"
              onClick={() => onOpenManagement('retrust')}
            >
              {t('重新确认身份')}
            </button>
          </div>
        )}
      </div>

      {!raw && (
        <>
          <h2 className="sec">{t('危险操作')}</h2>
          <div className="card">
            <div className="row">
              <div className="grow">
                <div className="t">{t('删除这台电脑')}</div>
                <div className="d">{t('从本机删除，可选同时收回对方钥匙。')}</div>
              </div>
              <button
                type="button"
                className="btn sm danger"
                onClick={() => onOpenManagement('remove')}
              >
                <Icon name="trash" />
                {t('删除')}
              </button>
            </div>
          </div>
        </>
      )}
    </>
  );
}

function isUnhealthyDetail(status: HostDisplayStatus, checks: CheckItemRow[], running: boolean): boolean {
  if (status === 'unreachable' || status === 'auth_failed' || status === 'hostkey_changed') {
    return true;
  }
  return !running && checks.some(item => item.state === 'fail');
}

export function HostDetailView({
  host,
  status,
  running,
  report,
  fingerprintRecord,
  copiedKey,
  errorBanner,
  onBack,
  onFullTest,
  onOpenTerminal,
  onCopyText,
  onFetchFingerprint,
  onOpenManagement,
}: {
  host: HostItem;
  status: HostDisplayStatus;
  running: boolean;
  report: EngineReport | undefined;
  fingerprintRecord: HostFingerprints | undefined;
  copiedKey: string;
  errorBanner: ReactNode;
  onBack: () => void;
  onFullTest: () => void;
  onOpenTerminal: () => void;
  onCopyText: (text: string, key: string) => void;
  onFetchFingerprint: () => void;
  onOpenManagement: (action: ManagementAction) => void;
}) {
  const { t } = useI18n();
  const raw = !host.managed;
  const checks = computeDetailChecks(host, running, report, status);
  const sftpFailed = checks.some(item => item.label === 'SFTP 子系统' && item.state === 'fail');
  const unhealthy = isUnhealthyDetail(status, checks, running);
  const hasTest = Boolean(report || host.lastTest);
  const lastTime = report?.Time ?? host.lastTest?.time ?? '刚刚';
  const [osTitle] = getOsMeta(host.os);
  const headingClass = TECHNICAL_ALIAS_RE.test(host.alias) ? 'tech trunc' : 'trunc';

  return (
    <>
      <button type="button" className="crumb" onClick={onBack}>
        <Icon name="back" />
        {t('我能连的电脑')}
      </button>

      <div className="ph">
        <OsBadge os={host.os} />
        <div className="grow">
          <h1 className={headingClass}>{host.alias}</h1>
          <p>
            {t(osTitle)} · {formatHostEndpoint(host)}
          </p>
        </div>
        <div className="acts">
          {sftpFailed ? <span className="pill warn">{t('SFTP 检查失败')}</span> : <StatusPill status={status} />}
        </div>
      </div>

      <DetailStatusBanner
        host={host}
        status={status}
        running={running}
        onOpenManagement={onOpenManagement}
        onFullTest={onFullTest}
      />
      {errorBanner}

      <DetailConnectCard
        alias={host.alias}
        cmdCopied={copiedKey === `ssh:${host.alias}`}
        unhealthy={unhealthy}
        disableConnect={status === 'hostkey_changed'}
        onCopyCommand={() => onCopyText(`ssh ${host.alias}`, `ssh:${host.alias}`)}
        onOpenTerminal={onOpenTerminal}
      />

      <h2 className="sec">{t('连接测试')}</h2>
      <DetailCheckPanel
        checks={checks}
        raw={raw}
        status={status}
        running={running}
        hasTest={hasTest}
        lastTime={lastTime}
        onFullTest={onFullTest}
      />

      <DetailInfoPanel
        host={host}
        raw={raw}
        fingerprintRecord={fingerprintRecord}
        onFetchFingerprint={onFetchFingerprint}
        onCopyText={onCopyText}
        onOpenManagement={onOpenManagement}
      />
    </>
  );
}
