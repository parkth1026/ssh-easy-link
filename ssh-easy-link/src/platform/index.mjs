// Picks the OS primitives. M1 ships the Windows adapter only; Linux/macOS arrive in M5.
const unsupported = () => { throw new Error('当前只支持 64 位 Windows；Linux / macOS 版本还在开发中。'); };

export const isWindows = process.platform === 'win32' && process.arch === 'x64';
export const native = isWindows ? await import('./win32-ffi.mjs') : new Proxy({}, { get: () => unsupported });
