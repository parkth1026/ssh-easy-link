// Command-line options with the same strictness as C# v2.1 (Contracts.cs Options.Parse): no positional arguments,
// no duplicates, no unknown names, values without newlines/NUL.
import { UsageError } from './errors.mjs';
export const LEGACY_ACTIONS = ['serve', 'link', 'check', 'setup', 'export', 'trust', 'test', 'keygen', 'agent', 'restore'];
export const MANAGE_ACTIONS = ['list', 'rename', 'edit', 'retrust', 'repair', 'remove', 'adopt'];
const ACTIONS = new Set([...LEGACY_ACTIONS, ...MANAGE_ACTIONS]);
const FLAGS = new Set(['apply', 'json', 'no-passphrase', 'check-codex', 'check', 'revoke-remote']);
const VALUES = new Set(['host', 'peer-ip', 'local-ip', 'user', 'alias', 'new-alias', 'port', 'key-path', 'public-key-file', 'target-file',
  'fingerprint', 'out-file', 'manifest', 'report-file']);
export const ALL_NAMES = [...FLAGS, ...VALUES];

export class Options {
  constructor(role, action) {
    this.role = role;
    this.action = action;
    this.values = new Map();
  }
  has(key) { return this.values.has(key); }
  get(key, fallback = '') { return this.values.has(key) ? this.values.get(key) : fallback; }
  need(key) {
    if (this.has(key) && this.get(key).length > 0) return this.get(key);
    throw new UsageError(`需要 --${key}。`, { field: key.replace(/-(\w)/g, (_, c) => c.toUpperCase()) });
  }

  static parse(args) {
    let start;
    let options;
    if (args[0] === 'backups') { options = new Options('', 'backups'); start = 1; }
    else {
      if (args.length < 2 || !['connect', 'accept'].includes(args[0])) throw new Error('用法：ssh-easy-link <connect|accept> <action>，查看 --help。');
      if (!ACTIONS.has(args[1])) throw new Error('未知 action。');
      options = new Options(args[0], args[1]);
      start = 2;
    }
    for (let i = start; i < args.length; i++) {
      if (!args[i].startsWith('--')) throw new Error('未知位置参数。');
      const key = args[i].slice(2);
      if (options.has(key)) throw new Error(`重复选项 --${key}。`);
      if (FLAGS.has(key)) options.values.set(key, 'true');
      else if (VALUES.has(key) && ++i < args.length && !args[i].startsWith('--')) {
        if (/[\r\n\0]/.test(args[i])) throw new Error('参数不能包含换行或 NUL。');
        options.values.set(key, args[i]);
      } else throw new Error(`未知选项或缺值：--${key}。`);
    }
    return options;
  }
}
