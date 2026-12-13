import { measuredChild } from './verification-child.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findGoBinary } from './guardrails.mjs';

const PACKAGE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const go = findGoBinary();
const extraArgs = process.argv.slice(2);
const args = extraArgs.length > 0 ? ['test', ...extraArgs] : ['test', './...'];
if (process.env.SSH_EASY_LINK_EVIDENCE) args.splice(1, 0, '-json');
const code = await measuredChild(go, args, {
  cwd: PACKAGE,
  windowsHide: true,
}, 'go');
process.exit(code);
