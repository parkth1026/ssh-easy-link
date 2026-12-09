import { dlopen, FFIType, ptr } from 'bun:ffi';
const u = dlopen('user32.dll', {
  OpenClipboard: { args: [FFIType.ptr], returns: FFIType.bool }, CloseClipboard: { returns: FFIType.bool },
  EmptyClipboard: { returns: FFIType.bool }, SetClipboardData: { args: [FFIType.u32, FFIType.ptr], returns: FFIType.ptr },
  RegisterClipboardFormatW: { args: [FFIType.ptr], returns: FFIType.u32 } });
const k = dlopen('kernel32.dll', { GlobalAlloc: { args: [FFIType.u32, FFIType.u64], returns: FFIType.ptr },
  GlobalLock: { args: [FFIType.ptr], returns: FFIType.ptr }, GlobalUnlock: { args: [FFIType.ptr], returns: FFIType.bool },
  RtlMoveMemory: { args: [FFIType.ptr, FFIType.ptr, FFIType.u64], returns: FFIType.void } });
const w = s => Buffer.from(s + '\0', 'utf16le');
function hglobal(buf) { const h = k.symbols.GlobalAlloc(0x2, buf.length); const p = k.symbols.GlobalLock(h); k.symbols.RtlMoveMemory(p, ptr(buf), buf.length); k.symbols.GlobalUnlock(h); return h; }
const text = process.argv[2] ?? 'ssh win-node-1';
let ok = false; for (let i = 0; i < 10 && !(ok = u.symbols.OpenClipboard(null)); i++) Bun.sleepSync(50);
if (!ok) { console.log('OPEN_FAIL'); process.exit(2); }
u.symbols.EmptyClipboard();
u.symbols.SetClipboardData(13, hglobal(w(text)));
const fmt = n => u.symbols.RegisterClipboardFormatW(ptr(w(n)));
const zero = Buffer.alloc(4);
u.symbols.SetClipboardData(fmt('ExcludeClipboardContentFromMonitorProcessing'), hglobal(Buffer.alloc(4)));
u.symbols.SetClipboardData(fmt('CanIncludeInClipboardHistory'), hglobal(zero));
u.symbols.CloseClipboard(); console.log('FFI_OK');
