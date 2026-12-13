import path from 'node:path';
import { writeTotals } from './verification-child.mjs';
export default class {
  onBegin(config, suite) { this.suite = suite; this.root = config.rootDir; }
  onEnd(result) {
    const totals = { total: 0, passed: 0, failed: 0, skipped: 0, cases: [] };
    for (const test of this.suite.allTests()) {
      totals.total++;
      const outcome = test.outcome();
      const key = outcome === 'skipped' ? 'skipped' : outcome === 'expected' ? 'passed' : 'failed';
      totals[key]++;
      const file = path.relative(this.root, test.location.file).replaceAll('\\', '/');
      const location = !file.startsWith('../') && /^[\w./-]+\.(?:spec|test)\.[cm]?[jt]sx?$/.test(file)
        ? `${file}:${test.location.line}` : `case-${totals.total}`;
      totals.cases.push({ id: location, status: { passed: 'PASS', failed: 'FAIL', skipped: 'NOT_RUN' }[key] });
    }
    writeTotals('playwright', { ...totals, exitCode: result.status === 'passed' ? 0 : 1 });
  }
}
