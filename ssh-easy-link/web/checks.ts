import type {
  EngineReport,
  HostDisplayStatus,
  HostItem,
  QuickCheckResult,
  QuickCheckState,
  ReportRow,
} from './types';

export type StageName = 'ssh -G' | 'TCP' | '主机校验' | '公钥认证' | 'whoami' | 'SFTP 子系统';

export interface StageSpec {
  readonly stage: StageName;
  readonly label: string;
  readonly technical: string;
  readonly quickFailState?: QuickCheckState;
}

export const STAGES: readonly StageSpec[] = [
  { stage: 'ssh -G', label: '配置有效', technical: 'ssh -G' },
  { stage: 'TCP', label: '能连通', technical: 'TCP', quickFailState: 'unreachable' },
  {
    stage: '主机校验',
    label: '对方身份没变',
    technical: 'known_hosts',
    quickFailState: 'hostkey_changed',
  },
  {
    stage: '公钥认证',
    label: '免密登录',
    technical: 'publickey',
    quickFailState: 'auth_failed',
  },
  { stage: 'whoami', label: '账号与主机匹配', technical: '' },
  { stage: 'SFTP 子系统', label: 'SFTP 子系统', technical: '' },
];

const stageByQuickMap: Partial<Record<HostDisplayStatus, StageName>> = {};
const stateByStageMap: Record<string, QuickCheckState | undefined> = {};

for (const item of STAGES) {
  if (item.quickFailState) {
    stageByQuickMap[item.quickFailState] = item.stage;
    stateByStageMap[item.stage] = item.quickFailState;
  }
}

export const STAGE_BY_QUICK: Readonly<Partial<Record<HostDisplayStatus, StageName>>> =
  stageByQuickMap;
export const STATE_BY_STAGE: Readonly<Record<string, QuickCheckState | undefined>> =
  stateByStageMap;

export const PILL_META: Record<HostDisplayStatus, readonly [string, string]> = {
  ok: ['ok', '能连上'],
  port_open: ['ok', '端口已通'],
  unreachable: ['bad', '连不上'],
  auth_failed: ['warn', '免密失效'],
  hostkey_changed: ['warn', '身份变了'],
  checking: ['idle has-spin', '检查中'],
  idle: ['idle', '还没测'],
};

export type CheckVisualState = 'pass' | 'fail' | 'wait';

export interface CheckItemRow {
  state: CheckVisualState;
  label: string;
  detail: string;
  remedy?: string;
}

const QUICK_FAIL_DETAIL: Partial<Record<StageName, string>> = {
  TCP: 'TCP 超时',
  公钥认证: '对方拒绝了钥匙',
};

function passTechnicalDetail(spec: StageSpec, host: HostItem): string {
  return spec.stage === 'TCP' ? `TCP ${host.port}` : spec.technical;
}

function resolveStageName(raw?: string): StageName | null {
  if (!raw) return null;
  if (raw === 'hostname') return 'whoami';
  const match = STAGES.find(item => item.stage === raw);
  return match ? match.stage : null;
}

function formatReportStage(
  spec: StageSpec,
  host: HostItem,
  rows: ReportRow[] | undefined,
): CheckItemRow {
  const row = rows?.find(item => item.Stage === spec.stage);
  if (!row) {
    return { state: 'wait', label: spec.label, detail: '未执行' };
  }
  const machine =
    spec.stage === 'whoami' ? rows?.find(item => item.Stage === 'hostname') : undefined;
  const pass = row.State === 'PASS' && (!machine || machine.State === 'PASS');
  const fail = row.State === 'FAIL' || machine?.State === 'FAIL';
  const detail =
    pass && spec.technical
      ? passTechnicalDetail(spec, host)
      : [row.Detail, machine?.Detail].filter(Boolean).join(' · ');
  return {
    state: pass ? 'pass' : fail ? 'fail' : 'wait',
    label: spec.label,
    detail,
    ...(spec.stage === 'SFTP 子系统' && fail && row.Remedy ? { remedy: row.Remedy } : {}),
  };
}

export function computeChecksFromReport(
  host: HostItem,
  rows: EngineReport['Rows'],
): CheckItemRow[] {
  return STAGES.map(spec => formatReportStage(spec, host, rows));
}

function buildFallbackStageRow(
  spec: StageSpec,
  host: HostItem,
  failedStage: StageName | null,
  afterFailure: boolean,
): CheckItemRow {
  if (!failedStage) {
    return host.lastTest?.success && spec.stage !== 'SFTP 子系统'
      ? { state: 'pass', label: spec.label, detail: passTechnicalDetail(spec, host) }
      : { state: 'wait', label: spec.label, detail: '未执行' };
  }
  if (afterFailure) {
    return { state: 'wait', label: spec.label, detail: '未执行' };
  }
  if (spec.stage === failedStage) {
    const detail =
      QUICK_FAIL_DETAIL[spec.stage] ?? host.lastTest?.firstFail?.Detail ?? '验证失败';
    return { state: 'fail', label: spec.label, detail };
  }
  if (host.lastTest || spec.stage !== 'ssh -G') {
    return { state: 'pass', label: spec.label, detail: passTechnicalDetail(spec, host) };
  }
  return { state: 'wait', label: spec.label, detail: '未执行' };
}

export function computeDetailChecks(
  host: HostItem,
  running: boolean,
  report: EngineReport | undefined,
  currentStatus: HostDisplayStatus,
): CheckItemRow[] {
  if (!running && report?.Rows) {
    return computeChecksFromReport(host, report.Rows);
  }
  if (running) {
    return STAGES.map(({ label }) => ({ state: 'wait', label, detail: '未执行' }));
  }
  const failedStage = resolveStageName(
    STAGE_BY_QUICK[currentStatus] ?? host.lastTest?.firstFail?.Stage,
  );
  let seenFailure = false;
  return STAGES.map(spec => {
    const row = buildFallbackStageRow(spec, host, failedStage, seenFailure);
    if (spec.stage === failedStage) {
      seenFailure = true;
    }
    return row;
  });
}

export function deriveFullTestOutcome(
  alias: string,
  report: EngineReport,
  currentHosts: HostItem[],
): {
  nextHosts: HostItem[];
  quickResult: QuickCheckResult | null;
  failureMessage: string | null;
} {
  const failRow = report.Rows?.find(row => row.State === 'FAIL');
  const mappedState = report.Success || failRow?.Stage === 'SFTP 子系统'
    ? 'ok'
    : failRow
      ? STATE_BY_STAGE[failRow.Stage]
      : undefined;

  const nextHosts = currentHosts.map(item =>
    item.alias === alias
      ? {
          ...item,
          lastTest: {
            time: report.Time ?? '',
            success: report.Success,
            ...(failRow ? { firstFail: failRow } : {}),
          },
        }
      : item,
  );

  const quickResult: QuickCheckResult | null = mappedState
    ? { alias, state: mappedState, why: mappedState === 'ok' ? undefined : failRow?.Detail }
    : null;

  const failureMessage = report.Success
    ? null
    : failRow
      ? `${failRow.Stage}：${failRow.Detail}`
      : '检查未通过。';

  return { nextHosts, quickResult, failureMessage };
}
