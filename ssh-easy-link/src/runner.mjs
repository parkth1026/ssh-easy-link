// Subprocess runner (C# CommandRunner). Arguments are passed as a list, never through a shell.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { native, isWindows } from './platform/index.mjs';

export class TimeoutError extends Error {}
export const INTERNAL_QUICK_CHECK = '--internal-quick-check';
export const QUICK_CHECK_SECONDS = 3;

// Async on purpose: a blocking taskkill (~0.8 s) would stall every other concurrent check's timers.
function killTree(child) {
  try {
    if (isWindows) spawn('taskkill.exe', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill());
    else child.kill('SIGKILL');
  } catch { /* already gone */ }
}

/** Script helpers (tests' fake programs) run through the current runtime. */
function command(file, args) {
  return /\.(m?js)$/i.test(file) ? [process.execPath, [file, ...args]] : [file, args];
}

function collect(child, timeoutSeconds, file, { stdin = 'close', input, terminate = () => killTree(child) } = {}) {
  return new Promise((resolve, reject) => {
    const out = [], err = [];
    child.stdout?.on('data', chunk => out.push(chunk));
    child.stderr?.on('data', chunk => err.push(chunk));
    if (stdin === 'close') {
      if (input !== undefined) child.stdin?.on('error', () => {}); // child may exit before consuming the gate
      child.stdin?.end(input);
    }
    let timedOut = false, grace = null;
    const timeoutError = () => new TimeoutError(`${path.basename(file)} 超时（${timeoutSeconds}s），已终止进程树。`);
    const timer = setTimeout(() => {
      timedOut = true;
      terminate();
      grace = setTimeout(() => reject(timeoutError()), 5000); // never hang if the tree cannot be killed
    }, timeoutSeconds * 1000);
    child.on('error', error => { clearTimeout(timer); clearTimeout(grace); reject(new Error(`无法启动系统命令 ${path.basename(file)}：${error.message}`)); });
    child.on('close', code => {
      clearTimeout(timer);
      clearTimeout(grace);
      if (timedOut) return reject(timeoutError());
      resolve({ exitCode: code ?? -1, stdout: Buffer.concat(out).toString('utf8').trim(), stderr: Buffer.concat(err).toString('utf8').trim() });
    });
  });
}

export class CommandRunner {
  /** Non-interactive: stdin closed, no console window, stdout/stderr captured. */
  run(file, args, { timeout = 20, env = null } = {}) {
    const [exe, argv] = command(file, args);
    const child = spawn(exe, argv, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: env ? { ...process.env, ...env } : process.env });
    return collect(child, timeout, file);
  }

  /** A Win32 Job Object avoids the process-tree scan at the quick-check deadline. */
  async runQuickCheck(alias, file, args, { deadline, env }) {
    const remaining = () => Math.max(0, deadline - performance.now()) / 1000;
    // Bun's compiled program uses an embedded main path, not a runnable source filename.
    const embedded = /^B:[\\/]~BUN[\\/]root[\\/]/i.test(Bun.main);
    const entry = embedded ? [] : [fileURLToPath(new URL('./main.mjs', import.meta.url))];
    const child = spawn(process.execPath, [...entry, INTERNAL_QUICK_CHECK], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, ...env },
    });
    let job;
    try { job = native.attachChildJob(child.pid); }
    catch {
      // A restrictive enclosing job may prohibit nesting. The child has received no gate;
      // reap it and preserve the old runner rather than leave descendants uncontained.
      await collect(child, remaining(), file).catch(() => {});
      if (remaining() === 0) throw new TimeoutError('快速检查超时。');
      return this.run(file, args, { timeout: remaining(), env });
    }
    try {
      const timeout = remaining();
      return await collect(child, timeout, file, { input: timeout > 0 ? alias : undefined, terminate: () => {
        try { job.terminate(); } catch { killTree(child); }
      } });
    } finally {
      // Reap the job even if the launcher exits before a child with independent stdio.
      try {
        if (job.activeCount()) {
          job.terminate();
          const until = performance.now() + 1000;
          while (job.activeCount() && performance.now() < until) await new Promise(resolve => setTimeout(resolve, 5));
          if (job.activeCount()) throw new Error('子进程作业尚未完全退出。');
        }
      } finally { job.close(); }
    }
  }

  /**
   * OpenSSH asks for the password on its own console (AC-7): stdin/stderr stay attached, only stdout is captured.
   * When this process has no console (GUI exe), Windows gives ssh.exe its own console window for the prompt.
   */
  async runInteractive(file, args, { timeout = 300 } = {}) {
    const restoreConsole = isWindows ? native.saveConsoleModes() : () => {};
    try {
      const [exe, argv] = command(file, args);
      const child = spawn(exe, argv, { windowsHide: false, stdio: ['inherit', 'pipe', 'inherit'] });
      return await collect(child, timeout, file, { stdin: 'inherit' });
    } finally { restoreConsole(); }
  }
}

/** Not a generic command runner: one configured managed alias, one fixed public-key check. */
export async function runQuickCheckWorker() {
  let alias = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    alias += chunk;
    if (alias.length > 126) return 1;
  }
  if (!alias) return 1; // closed gate, no operation
  const { aliasProblem } = await import('./alias.mjs');
  const { Engine } = await import('./engine.mjs');
  const { Paths } = await import('./paths.mjs');
  const { resolveHost } = await import('./manage.mjs');
  if (aliasProblem(alias)) return 1;
  const engine = new Engine(Paths.current(), null, null);
  if (!resolveHost(engine, alias).managed) return 1;
  const [exe, argv] = command(engine.tool('ssh'), engine.quickCheckArgs(alias));
  return new Promise(resolve => {
    const child = spawn(exe, argv, { windowsHide: true, stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, ...engine.sshEnv() } });
    child.once('error', () => resolve(1));
    child.once('close', code => resolve(code ?? 1));
  });
}

export function requireSuccess(result, operation) {
  if (result.exitCode !== 0) throw new Error(`${operation}：${result.stderr} ${result.stdout}`.trim());
  return result;
}
