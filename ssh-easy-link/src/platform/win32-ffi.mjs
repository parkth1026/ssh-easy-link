// Thin Win32 bindings through bun:ffi. Everything here is synchronous and side-effect free unless the name says so.
// Pointers returned by Win32 are user-space addresses (< 2^53), so Number() on them is exact.
import { dlopen, FFIType as T, ptr, read, toArrayBuffer } from 'bun:ffi';

const kernel32 = dlopen('kernel32.dll', {
  lstrlenW: { args: [T.ptr], returns: T.i32 },
  LocalFree: { args: [T.ptr], returns: T.ptr },
  GetLastError: { returns: T.u32 },
  GetCurrentProcess: { returns: T.ptr },
  CloseHandle: { args: [T.ptr], returns: T.bool },
  OpenProcess: { args: [T.u32, T.bool, T.u32], returns: T.ptr },
  CreateJobObjectW: { args: [T.ptr, T.ptr], returns: T.ptr },
  SetInformationJobObject: { args: [T.ptr, T.i32, T.ptr, T.u32], returns: T.bool },
  AssignProcessToJobObject: { args: [T.ptr, T.ptr], returns: T.bool },
  TerminateJobObject: { args: [T.ptr, T.u32], returns: T.bool },
  QueryInformationJobObject: { args: [T.ptr, T.i32, T.ptr, T.u32, T.ptr], returns: T.bool },
  GetFileAttributesW: { args: [T.ptr], returns: T.u32 },
  ReplaceFileW: { args: [T.ptr, T.ptr, T.ptr, T.u32, T.ptr, T.ptr], returns: T.bool },
  CreateMutexW: { args: [T.ptr, T.bool, T.ptr], returns: T.ptr },
  WaitForSingleObject: { args: [T.ptr, T.u32], returns: T.u32 },
  ReleaseMutex: { args: [T.ptr], returns: T.bool },
  GetStdHandle: { args: [T.i32], returns: T.ptr },
  GetConsoleMode: { args: [T.ptr, T.ptr], returns: T.bool },
  SetConsoleMode: { args: [T.ptr, T.u32], returns: T.bool },
});
const advapi32 = dlopen('advapi32.dll', {
  OpenProcessToken: { args: [T.ptr, T.u32, T.ptr], returns: T.bool },
  GetTokenInformation: { args: [T.ptr, T.u32, T.ptr, T.u32, T.ptr], returns: T.bool },
  ConvertSidToStringSidW: { args: [T.ptr, T.ptr], returns: T.bool },
  ConvertStringSidToSidW: { args: [T.ptr, T.ptr], returns: T.bool },
  GetNamedSecurityInfoW: { args: [T.ptr, T.u32, T.u32, T.ptr, T.ptr, T.ptr, T.ptr, T.ptr], returns: T.u32 },
  SetNamedSecurityInfoW: { args: [T.ptr, T.u32, T.u32, T.ptr, T.ptr, T.ptr, T.ptr], returns: T.u32 },
  ConvertSecurityDescriptorToStringSecurityDescriptorW: { args: [T.ptr, T.u32, T.u32, T.ptr, T.ptr], returns: T.bool },
  ConvertStringSecurityDescriptorToSecurityDescriptorW: { args: [T.ptr, T.u32, T.ptr, T.ptr], returns: T.bool },
  GetSecurityDescriptorOwner: { args: [T.ptr, T.ptr, T.ptr], returns: T.bool },
  GetSecurityDescriptorGroup: { args: [T.ptr, T.ptr, T.ptr], returns: T.bool },
  GetSecurityDescriptorDacl: { args: [T.ptr, T.ptr, T.ptr, T.ptr], returns: T.bool },
  GetSecurityDescriptorControl: { args: [T.ptr, T.ptr, T.ptr], returns: T.bool },
  LookupAccountSidW: { args: [T.ptr, T.ptr, T.ptr, T.ptr, T.ptr, T.ptr, T.ptr], returns: T.bool },
  RegOpenKeyExW: { args: [T.u64, T.ptr, T.u32, T.u32, T.ptr], returns: T.u32 },
  RegCloseKey: { args: [T.u64], returns: T.u32 },
  RegGetValueW: { args: [T.u64, T.ptr, T.ptr, T.u32, T.ptr, T.ptr, T.ptr], returns: T.u32 },
  RegEnumKeyExW: { args: [T.u64, T.u32, T.ptr, T.ptr, T.ptr, T.ptr, T.ptr, T.ptr], returns: T.u32 },
  OpenSCManagerW: { args: [T.ptr, T.ptr, T.u32], returns: T.ptr },
  OpenServiceW: { args: [T.ptr, T.ptr, T.u32], returns: T.ptr },
  QueryServiceStatusEx: { args: [T.ptr, T.u32, T.ptr, T.u32, T.ptr], returns: T.bool },
  CloseServiceHandle: { args: [T.ptr], returns: T.bool },
});
const shell32 = dlopen('shell32.dll', { IsUserAnAdmin: { returns: T.bool } });
const netapi32 = dlopen('netapi32.dll', {
  NetUserGetInfo: { args: [T.ptr, T.ptr, T.u32, T.ptr], returns: T.u32 },
  NetUserGetLocalGroups: { args: [T.ptr, T.ptr, T.u32, T.u32, T.ptr, T.u32, T.ptr, T.ptr], returns: T.u32 },
  NetApiBufferFree: { args: [T.ptr], returns: T.u32 },
});
const iphlpapi = dlopen('iphlpapi.dll', { GetExtendedTcpTable: { args: [T.ptr, T.ptr, T.bool, T.u32, T.u32, T.u32], returns: T.u32 } });

const K = kernel32.symbols, A = advapi32.symbols;
export const HKLM = 0xFFFFFFFF80000002n;

/** NUL-terminated UTF-16 buffer for LPCWSTR arguments. */
export function wide(text) {
  const out = new Uint16Array(text.length + 1);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i);
  return out;
}
export function readWide(address) {
  if (!address) return null;
  const length = K.lstrlenW(address);
  return Buffer.from(toArrayBuffer(address, 0, length * 2)).toString('utf16le');
}
const outPtr = () => new BigUint64Array(1);
const deref = cell => Number(cell[0]);
function win32Error(what, code = K.GetLastError()) {
  const error = new Error(`${what}失败（Win32 错误 ${code}）。`);
  error.code = code;
  return error;
}

/** Own a gated child and every descendant. The caller must not release the gate until this succeeds. */
export function attachChildJob(pid) {
  const handle = K.CreateJobObjectW(null, null);
  if (!handle) throw win32Error('创建进程作业');
  try {
    // x64 JOBOBJECT_EXTENDED_LIMIT_INFORMATION, BasicLimitInformation.LimitFlags.
    const limits = Buffer.alloc(144);
    limits.writeUInt32LE(0x2000, 16); // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    if (!K.SetInformationJobObject(handle, 9, limits, limits.length)) throw win32Error('设置进程作业限制');
    const child = K.OpenProcess(0x0101, false, pid); // PROCESS_SET_QUOTA | PROCESS_TERMINATE
    if (!child) throw win32Error('打开子进程');
    try {
      if (!K.AssignProcessToJobObject(handle, child)) throw win32Error('关联子进程作业');
    } finally { K.CloseHandle(child); }
  } catch (error) {
    K.CloseHandle(handle);
    throw error;
  }
  return {
    terminate() {
      if (!K.TerminateJobObject(handle, 1)) throw win32Error('终止进程作业');
    },
    activeCount() {
      const info = Buffer.alloc(48); // JOBOBJECT_BASIC_ACCOUNTING_INFORMATION
      if (!K.QueryInformationJobObject(handle, 1, info, info.length, null)) throw win32Error('查询进程作业');
      return info.readUInt32LE(40); // ActiveProcesses
    },
    close() { K.CloseHandle(handle); },
  };
}

function sidToString(psid) {
  const out = outPtr();
  if (!A.ConvertSidToStringSidW(psid, out)) throw win32Error('转换 SID');
  try { return readWide(deref(out)); } finally { K.LocalFree(deref(out)); }
}

/** Canonical S-1-… form for a SID string or SDDL alias (BA, SY, LA …); returns the input when Windows does not know it. */
export function canonicalSid(text) {
  const out = outPtr();
  if (!A.ConvertStringSidToSidW(wide(text), out)) return text;
  try { return sidToString(deref(out)); } finally { K.LocalFree(deref(out)); }
}

let me = null;
export function currentUserSid() {
  if (me) return me;
  const token = outPtr();
  if (!A.OpenProcessToken(K.GetCurrentProcess(), 0x0008, token)) throw win32Error('打开进程令牌');
  try {
    const buffer = new Uint8Array(512), needed = new Uint32Array(1);
    if (!A.GetTokenInformation(deref(token), 1, buffer, buffer.length, needed)) throw win32Error('读取令牌用户');
    return (me = sidToString(read.ptr(ptr(buffer), 0)));
  } finally { K.CloseHandle(deref(token)); }
}

export const isElevated = () => Boolean(shell32.symbols.IsUserAnAdmin());

export function fileAttributes(path) {
  const value = K.GetFileAttributesW(wide(path));
  return value === 0xFFFFFFFF ? null : value;
}

/** ReplaceFileW keeps the replaced file's DACL and attributes, which a plain rename would lose. */
export function replaceFile(target, replacement) {
  if (!K.ReplaceFileW(wide(target), wide(replacement), null, 0, null, null)) throw win32Error('替换文件');
}

// OWNER | GROUP | DACL
const SECURITY_INFO = 1 | 2 | 4;
export function getSddl(path) {
  const sd = outPtr();
  const code = A.GetNamedSecurityInfoW(wide(path), 1, SECURITY_INFO, null, null, null, null, sd);
  if (code !== 0) throw win32Error('读取文件权限', code);
  try {
    const text = outPtr();
    if (!A.ConvertSecurityDescriptorToStringSecurityDescriptorW(deref(sd), 1, SECURITY_INFO, text, null)) throw win32Error('转换文件权限');
    try { return readWide(deref(text)); } finally { K.LocalFree(deref(text)); }
  } finally { K.LocalFree(deref(sd)); }
}

export function validSddl(sddl) {
  const sd = outPtr();
  if (!A.ConvertStringSecurityDescriptorToSecurityDescriptorW(wide(sddl), 1, sd, null)) return false;
  K.LocalFree(deref(sd));
  return true;
}

/**
 * Apply owner/group/DACL from an SDDL string. Owner and group are only written when asked (callers pass them only
 * when they differ, so no restore privilege is needed). Protection follows the SDDL's own `P` flag, like .NET does.
 */
export function setSddl(path, sddl, { owner = false, group = false } = {}) {
  const sd = outPtr();
  if (!A.ConvertStringSecurityDescriptorToSecurityDescriptorW(wide(sddl), 1, sd, null)) throw win32Error('解析权限描述');
  try {
    const flag = new Int32Array(1);
    const ownerSid = outPtr(), groupSid = outPtr(), dacl = outPtr(), present = new Int32Array(1);
    A.GetSecurityDescriptorOwner(deref(sd), ownerSid, flag);
    A.GetSecurityDescriptorGroup(deref(sd), groupSid, flag);
    A.GetSecurityDescriptorDacl(deref(sd), present, dacl, flag);
    const control = new Uint16Array(1), revision = new Uint32Array(1);
    A.GetSecurityDescriptorControl(deref(sd), control, revision);
    const isProtected = (control[0] & 0x1000) !== 0;
    let info = 4 | (isProtected ? 0x80000000 : 0x20000000);
    if (owner && deref(ownerSid)) info |= 1;
    if (group && deref(groupSid)) info |= 2;
    const code = A.SetNamedSecurityInfoW(wide(path), 1, info >>> 0,
      info & 1 ? deref(ownerSid) : null, info & 2 ? deref(groupSid) : null, deref(dacl) || null, null);
    if (code !== 0) throw win32Error('写入文件权限', code);
  } finally { K.LocalFree(deref(sd)); }
}

export function lookupAccountName(sid) {
  const psid = outPtr();
  if (!A.ConvertStringSidToSidW(wide(sid), psid)) throw win32Error('解析 SID');
  try {
    const name = new Uint16Array(256), domain = new Uint16Array(256);
    const nameLength = new Uint32Array([256]), domainLength = new Uint32Array([256]), use = new Uint32Array(1);
    if (!A.LookupAccountSidW(null, deref(psid), name, nameLength, domain, domainLength, use)) throw win32Error('查找账号');
    return Buffer.from(name.buffer, 0, nameLength[0] * 2).toString('utf16le');
  } finally { K.LocalFree(deref(psid)); }
}

/** Named global mutex shared with the C# version (`Global\WindowsSshWizardMutation`). Returns a release function or null when busy. */
export function tryAcquireMutex(name) {
  const handle = K.CreateMutexW(null, false, wide(name));
  if (!handle) throw win32Error('创建互斥锁');
  const wait = K.WaitForSingleObject(handle, 0);
  if (wait !== 0 && wait !== 0x80) { K.CloseHandle(handle); return null; }
  return () => { K.ReleaseMutex(handle); K.CloseHandle(handle); };
}

function openKey(subkey) {
  const out = outPtr();
  const code = A.RegOpenKeyExW(HKLM, wide(subkey), 0, 0x20019, out);
  return code === 0 ? out[0] : null;
}
export function registryKeyExists(subkey) {
  const key = openKey(subkey);
  if (key === null) return false;
  A.RegCloseKey(key);
  return true;
}
/** REG_SZ / REG_EXPAND_SZ (expanded by Windows) under HKLM, or null when missing. */
export function registryString(subkey, value) {
  const size = new Uint32Array(1);
  let code = A.RegGetValueW(HKLM, wide(subkey), wide(value), 0x2, null, null, size);
  if (code !== 0) return null;
  let data;
  for (let attempt = 0; attempt < 4; attempt++) {
    data = new Uint8Array(size[0] + 2);
    size[0] = data.length;
    code = A.RegGetValueW(HKLM, wide(subkey), wide(value), 0x2, null, data, size);
    if (code !== 234) break; // ERROR_MORE_DATA: expansion grew the string; size now holds the need.
  }
  if (code !== 0) return null;
  // REG_EXPAND_SZ is expanded in place; the reported size can be the unexpanded one, so stop at the first NUL.
  const text = Buffer.from(data.buffer, 0, Math.min(size[0], data.length)).toString('utf16le');
  const end = text.indexOf('\0');
  return end < 0 ? text : text.slice(0, end);
}
export function registryDword(subkey, value) {
  const data = new Uint32Array(1), size = new Uint32Array([4]);
  return A.RegGetValueW(HKLM, wide(subkey), wide(value), 0x10, null, data, size) === 0 ? data[0] : null;
}
export function registrySubkeys(subkey) {
  const key = openKey(subkey);
  if (key === null) return [];
  const names = [];
  try {
    for (let i = 0; ; i++) {
      const name = new Uint16Array(256), length = new Uint32Array([256]);
      if (A.RegEnumKeyExW(key, i, name, length, null, null, null, null) !== 0) break;
      names.push(Buffer.from(name.buffer, 0, length[0] * 2).toString('utf16le'));
    }
  } finally { A.RegCloseKey(key); }
  return names;
}

/** SERVICE_STATUS_PROCESS for a service; null when it is not installed. */
export function serviceStatus(name) {
  const manager = advapi32.symbols.OpenSCManagerW(null, null, 0x0001);
  if (!manager) throw win32Error('打开服务管理器');
  try {
    const service = A.OpenServiceW(manager, wide(name), 0x0004);
    if (!service) { const code = K.GetLastError(); if (code === 1060) return null; throw win32Error('打开服务', code); }
    try {
      const buffer = new Uint32Array(9), needed = new Uint32Array(1);
      if (!A.QueryServiceStatusEx(service, 0, buffer, 36, needed)) throw win32Error('查询服务状态');
      return { state: buffer[1], pid: buffer[7] };
    } finally { A.CloseServiceHandle(service); }
  } finally { A.CloseServiceHandle(manager); }
}

/** IPv4 TCP listeners with owning PIDs (MIB_TCPROW_OWNER_PID). */
export function tcpListeners() {
  const size = new Uint32Array(1);
  let code = iphlpapi.symbols.GetExtendedTcpTable(null, size, false, 2, 3, 0);
  if (code !== 122 && code !== 0) throw win32Error('读取 TCP 监听表', code);
  const table = new Uint8Array(size[0] + 4096);
  size[0] = table.length;
  code = iphlpapi.symbols.GetExtendedTcpTable(table, size, false, 2, 3, 0);
  if (code !== 0) throw win32Error('读取 TCP 监听表', code);
  const view = new DataView(table.buffer), count = view.getUint32(0, true), rows = [];
  for (let i = 0; i < count; i++) {
    const at = 4 + i * 24;
    const addr = view.getUint32(at + 4, true), raw = view.getUint32(at + 8, true);
    rows.push({ firstOctet: addr & 255, port: ((raw & 255) << 8) | ((raw >> 8) & 255), pid: view.getUint32(at + 20, true) });
  }
  return rows;
}

/** NetUserGetInfo level 23 + NetUserGetLocalGroups level 0. */
export function localUser(name) {
  const buffer = outPtr();
  const code = netapi32.symbols.NetUserGetInfo(null, wide(name), 23, buffer);
  if (code !== 0) throw win32Error('读取本地账号', code);
  let info;
  try {
    const base = deref(buffer);
    info = { name: readWide(read.ptr(base, 0)), flags: read.u32(base, 24), sid: sidToString(read.ptr(base, 32)) };
  } finally { netapi32.symbols.NetApiBufferFree(deref(buffer)); }
  const groups = outPtr(), got = new Uint32Array(1), total = new Uint32Array(1);
  const groupCode = netapi32.symbols.NetUserGetLocalGroups(null, wide(info.name), 0, 0, groups, 0xFFFFFFFF, got, total);
  if (groupCode !== 0) throw win32Error('读取本地组', groupCode);
  try {
    info.groups = [];
    for (let i = 0; i < got[0]; i++) info.groups.push(readWide(read.ptr(deref(groups), i * 8)));
  } finally { netapi32.symbols.NetApiBufferFree(deref(groups)); }
  return info;
}

/** Saves console modes of stdin/stdout and returns a restore function (OpenSSH password prompts can leave echo off). */
export function saveConsoleModes() {
  const saved = [];
  for (const id of [-10, -11]) {
    const handle = K.GetStdHandle(id), mode = new Uint32Array(1);
    if (handle && K.GetConsoleMode(handle, mode)) saved.push([handle, mode[0]]);
  }
  return () => { for (const [handle, mode] of saved) K.SetConsoleMode(handle, mode); };
}
