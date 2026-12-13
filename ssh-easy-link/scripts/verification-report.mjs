import fs from 'node:fs';
import path from 'node:path';

export function validTotals(value) {
  return value && ['total', 'passed', 'failed', 'skipped'].every(k => Number.isSafeInteger(value[k]) && value[k] >= 0)
    && value.total > 0 && value.total === value.passed + value.failed + value.skipped;
}

export function collectEvidence(report, stage, dir, prefix) {
  const read = name => JSON.parse(fs.readFileSync(path.join(dir, name + '.json'), 'utf8'));
  const names = { test: ['go', 'node-solo', 'node-parallel'], e2e: ['playwright'] }[stage];
  if (names) {
    for (const name of names) {
      const totals = read(name);
      if (!validTotals(totals)) throw new Error('Invalid totals');
      report.totals[name] = totals;
      report.childReports.push(prefix + '/' + name + '.json');
      if (totals.failed || (totals.exitCode ?? 0) !== 0) throw new Error('Failed totals');
    }
    return;
  }
  if (!['instance', 'verify'].includes(stage)) return;
  const child = read(stage);
  if (!child.results || typeof child.results !== 'object') throw new Error('Missing results');
  if (!report.exeSha256 || child.exeSha256 !== report.exeSha256) throw new Error('Wrong executable');
  const groups = stage === 'instance'
    ? { instance: Object.entries(child.results).map(([id, status]) => ({ id, status })) }
    : Object.fromEntries(['ssh', 'journey', 'faults'].map(k => [k, child.results[k]?.cases]));
  let failed = stage === 'instance' && child.status !== 'PASS';
  for (const [name, cases] of Object.entries(groups)) {
    if (!Array.isArray(cases) || !cases.length || cases.some(c => !['PASS', 'FAIL', 'NOT_RUN'].includes(c.status))) throw new Error('Invalid cases');
    report.totals[name] = { total: cases.length, passed: cases.filter(c => c.status === 'PASS').length,
      failed: cases.filter(c => c.status === 'FAIL').length, skipped: cases.filter(c => c.status === 'NOT_RUN').length };
    if (cases.some(c => c.status !== 'PASS') || (stage === 'verify' && child.results[name].status !== 'PASS')) failed = true;
  }
  const safe = { exeSha256: child.exeSha256, results: child.results };
  if (stage === 'instance') {
    const allowed = ['build', 'launch', 'process', 'owner', 'instance', 'unauthorized', 'hostsBefore', 'browser', 'emptyList', 'reload', 'openPair', 'form', 'browserClosed', 'noSubmit', 'hostsAfter', 'cleanup'];
    if (Object.keys(child.results).some(key => !allowed.includes(key))) throw new Error('Unknown check');
    safe.status = child.status;
    if (child.feature === 'hosts-add') safe.feature = child.feature;
    safe.observed = Object.fromEntries(['authorizedStatus', 'unauthorizedStatus', 'pairRequests', 'hostsBefore', 'hostsAfter']
      .filter(key => Number.isSafeInteger(child.observed?.[key])).map(key => [key, child.observed[key]]));
  }
  if (stage === 'verify') {
    if (child.results.build?.status !== 'PASS') throw new Error('Missing build');
    safe.results = Object.fromEntries(['build', 'ssh', 'journey', 'faults'].map(key => {
      const value = child.results[key];
      return [key, {
        status: value.status, ...(value.exitCode !== undefined ? { exitCode: value.exitCode } : {}),
        ...(value.cases ? { cases: value.cases.map((c, i) => ({ id: key + '-' + (i + 1), status: c.status,
          ...(/^(?:ssh|journey|faults|lab|peer|helpers)\.test\.mjs:\d+$/.test(c.location ?? '') ? { location: c.location } : {}) })) } : {}),
      }];
    }));
  }
  fs.writeFileSync(path.join(dir, stage + '.json'), JSON.stringify(safe, null, 2) + '\n');
  report.childReports.push(prefix + '/' + stage + '.json');
  report.checks ??= {};
  report.checks[stage] = safe.results;
  if (failed) throw new Error('Failed checks');
}
