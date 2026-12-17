#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const cwd = path.resolve(here, '../../../ssh-easy-link');
const engine = path.join(cwd, 'internal/engine');
const coverage = JSON.parse(fs.readFileSync(path.join(here, 'coverage.json'), 'utf8'));
if (process.platform !== 'win32' || process.arch !== 'x64') {
  console.error('TOOL_ERROR Windows x64 required');
  process.exit(2);
}
console.log('base=' + coverage.baseCommit);
for (const [file, hash] of Object.entries(coverage.sha256)) {
  const text = fs.readFileSync(path.join(engine, file), 'utf8').replaceAll('\r\n', '\n');
  if (createHash('sha256').update(text).digest('hex') !== hash) console.warn('STALE ' + file);
}

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sel-sftp-fv-'));
try {
  const overlay = path.join(temp, 'overlay.json');
  const target = path.join(engine, 'zz_sftp_fv_test.go');
  if (fs.existsSync(target)) throw new Error('Overlay target already exists');
  const Replace = { [target]: path.join(here, 'sftp_fv_test.go') };
  const mutations = new Map([
    ['drift', ['st.Path != c.After || ', '']],
    ['directory', [' || st.Directory != c.Directory', '']],
    ['append', ['p.Raw += dir', 'p.Raw += dir + dir']],
  ]);
  if (process.argv.length > 2) {
    const edit = mutations.get(process.argv[2]);
    if (!edit) throw new Error('Expected drift, directory or append');
    const file = path.join(engine, 'sftp_repair.go');
    const source = fs.readFileSync(file, 'utf8');
    const mutant = source.replace(...edit);
    if (source === mutant) throw new Error('Mutation target changed');
    Replace[file] = path.join(temp, 'mutant.go');
    fs.writeFileSync(Replace[file], mutant);
  }
  fs.writeFileSync(overlay, JSON.stringify({ Replace }));
  const args = ['test', '-overlay', overlay, '-run', '^TestSFTPPathFV$', '-count=1', '-v', './internal/engine'];
  const result = spawnSync('go', args, { cwd, encoding: 'utf8', windowsHide: true });
  const output = (result.stdout ?? '') + (result.stderr ?? '');
  console.log(output.trim());
  if (result.status === 0 && output.includes('--- PASS: TestSFTPPathFV') && /roundtrips=[1-9]\d* drift=[1-9]\d* altered=[1-9]\d* violations=0/.test(output)) {
    process.exitCode = 0;
  } else if (result.status === 1 && output.includes('--- FAIL: TestSFTPPathFV') && output.includes('PROPERTY ')) {
    process.exitCode = 1;
  } else {
    console.error('TOOL_ERROR', result.error?.code ?? result.status);
    process.exitCode = 2;
  }
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
