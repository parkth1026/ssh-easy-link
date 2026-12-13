import test from 'node:test';
import assert from 'node:assert/strict';
import { stagePlan, executeStages, markdown } from '../../scripts/verification.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { measuredChild } from '../../scripts/verification-child.mjs';
import { collectEvidence } from '../../scripts/verification-report.mjs';

test('e2e forwards all CLI arguments only to Playwright', () => {
  const plan = stagePlan('e2e', ['--list', '--grep', 'pair']);
  assert.deepEqual(plan[1].args.slice(-3), ['--list', '--grep', 'pair']);
  assert.deepEqual(plan[0].args, ['scripts/build.mjs','--e2etest']);
  const release = stagePlan('release', ['--grep','partial']);
  assert.deepEqual(release.map(s => s.name), ['build','test','e2e','instance','verify','integrity']);
  assert.ok(!release.some(s => s.args?.includes('partial')));
});

test('success runs all stages and emits matching Markdown', () => {
  const stages = stagePlan('release');
  const failure = executeStages(stages, () => 0);
  assert.equal(failure, undefined);
  assert.ok(stages.every(s => s.status === 'PASS' && s.exitCode === 0 && s.durationMs >= 0));
  const md = markdown({ status:'PASS', stages, totals:{ go:{total:2,passed:2,failed:0,skipped:0}}, products:{ windows:'abc'}, childReports:[] });
  assert.match(md, /\| integrity \| PASS \| 0 \|/);
  assert.match(md, /总数 2，通过 2/);
});

test('failure preserves exit and later stages are NOT_RUN without output leaks', () => {
  const stages = stagePlan('release');
  const failure = executeStages(stages, stage => stage.name === 'test' ? 7 : 0);
  assert.deepEqual(failure, {stage:'test'});
  assert.equal(stages[1].exitCode, 7);
  assert.ok(stages.slice(2).every(s => s.status === 'NOT_RUN' && s.exitCode === null && s.durationMs === null));
});

test('child collection writes numeric evidence without copying child output', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sel-report-'));
  const previous = process.env.SSH_EASY_LINK_EVIDENCE;
  process.env.SSH_EASY_LINK_EVIDENCE = dir;
  try {
    const code = await measuredChild(process.execPath, ['-e', 'console.log("private-canary"); console.log("# tests 3\\n# pass 1\\n# fail 1\\n# skipped 1"); process.exitCode=9'], {windowsHide:true}, 'node-solo');
    assert.equal(code,9);
    const text = fs.readFileSync(path.join(dir,'node-solo.json'),'utf8');
    assert.equal(text.includes('private-canary'),false);
    assert.deepEqual(JSON.parse(text),{total:3,passed:1,failed:1,skipped:1,exitCode:9});
    await measuredChild(process.execPath, ['-e', 'for (const Action of ["pass","fail","skip"]) console.log(JSON.stringify({Action,Test:"safe-case"}));'], {windowsHide:true}, 'go');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir,'go.json'),'utf8')), {total:3,passed:1,failed:1,skipped:1,exitCode:0});
  } finally {
    if (previous === undefined) delete process.env.SSH_EASY_LINK_EVIDENCE;
    else process.env.SSH_EASY_LINK_EVIDENCE = previous;
    fs.rmSync(dir,{recursive:true,force:true});
  }
});

test('evidence boundary rejects missing, corrupt, inconsistent and wrong executable reports', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sel-evidence-'));
  const report = { totals: {}, exeSha256: 'a'.repeat(64), childReports: [] };
  try {
    assert.throws(() => collectEvidence(report, 'test', dir, 'release-test'));
    fs.writeFileSync(path.join(dir, 'go.json'), '{');
    assert.throws(() => collectEvidence(report, 'test', dir, 'release-test'));
    fs.writeFileSync(path.join(dir, 'go.json'), JSON.stringify({total:2, passed:1, failed:0, skipped:0}));
    assert.throws(() => collectEvidence(report, 'test', dir, 'release-test'));
    fs.writeFileSync(path.join(dir, 'instance.json'), JSON.stringify({exeSha256:'b'.repeat(64), results:{cleanup:'PASS'}}));
    assert.throws(() => collectEvidence(report, 'instance', dir, 'release-test'));
    const stages = stagePlan('release');
    executeStages(stages, stage => { if (stage.name === 'test') collectEvidence(report, 'test', dir, 'release-test'); return 0; });
    assert.equal(stages[1].status, 'FAIL');
    assert.ok(stages.slice(2).every(s => s.status === 'NOT_RUN'));
  } finally { fs.rmSync(dir, {recursive:true, force:true}); }
});

test('instance evidence preserves named outcomes, safe observations and executable hash', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sel-evidence-'));
  const report = {totals:{}, exeSha256:'a'.repeat(64), childReports:[]};
  const child = {status:'PASS', exeSha256:report.exeSha256, results:{browserClosed:'PASS', cleanup:'PASS'}, observed:{authorizedStatus:200, unauthorizedStatus:403, pairRequests:0, hostsAfter:0}};
  try {
    fs.writeFileSync(path.join(dir,'instance.json'), JSON.stringify(child));
    collectEvidence(report,'instance',dir,'release-test');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir,'instance.json'),'utf8')), child);
    child.results.cleanup = 'FAIL';
    child.status = 'FAIL';
    fs.writeFileSync(path.join(dir,'instance.json'),JSON.stringify(child));
    assert.throws(() => collectEvidence(report,'instance',dir,'release-test'));
    assert.equal(report.checks.instance.cleanup,'FAIL');
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});
