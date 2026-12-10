import os from 'node:os';
import { VERSION } from './version.mjs';

/** Local ISO-8601 time with offset, e.g. 2026-12-09T14:01:02+08:00 (what the C# version and the web mock show). */
export function isoLocal(date = new Date(), { milliseconds = false } = {}) {
  const pad = (n, w = 2) => String(Math.abs(n)).padStart(w, '0');
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  const ms = milliseconds ? '.' + pad(date.getMilliseconds(), 3) : '';
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${ms}` +
    `${sign}${pad(Math.trunc(offset / 60))}:${pad(offset % 60)}`;
}

export const machineName = () => process.env.COMPUTERNAME || os.hostname();
export const userName = () => process.env.USERNAME || os.userInfo().username;
export const qualifiedUser = () => (process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\${userName()}` : userName());

/** The SchemaVersion=2 report shared by every action, the CLI `--json` output and (later) the web API. */
export class Report {
  constructor() {
    this.SchemaVersion = 2;
    this.Version = VERSION;
    this.Role = '';
    this.Action = '';
    this.Machine = machineName();
    this.User = qualifiedUser();
    this.Time = isoLocal(new Date(), { milliseconds: true });
    this.Executed = false;
    this.Backup = null;
    this.Rows = [];
    this.Meta = {};
  }
  get Success() { return this.Rows.every(row => row.State !== 'FAIL'); }
  add(stage, state, detail, remedy = null) {
    const row = { Stage: stage, State: state, Detail: String(detail ?? '') };
    if (remedy != null) row.Remedy = remedy;
    this.Rows.push(row);
    return row;
  }
  plan(steps) { for (const step of steps) this.add('变更计划', 'PLAN', step); }
  firstFail() { return this.Rows.find(row => row.State === 'FAIL') ?? null; }
  exitCode() { return !this.Success ? 1 : this.Rows.some(row => row.State === 'PLAN') ? 2 : 0; }
  toJSON() {
    const out = { SchemaVersion: this.SchemaVersion, Version: this.Version, Role: this.Role, Action: this.Action, Machine: this.Machine,
      User: this.User, Time: this.Time, Executed: this.Executed, Success: this.Success };
    if (this.Backup != null) out.Backup = this.Backup;
    out.Rows = this.Rows;
    out.Meta = this.Meta;
    return out;
  }
}

export const encode = value => JSON.stringify(value, null, 2);
