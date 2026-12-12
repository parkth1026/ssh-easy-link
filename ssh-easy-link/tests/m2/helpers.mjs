import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { EXE, PACKAGE, sandbox } from '../m1/helpers.mjs';

export { EXE, PACKAGE, sandbox };

const SOURCE_DIRS = ['cmd', 'internal', 'web'].map(d => path.join(PACKAGE, d));
const URL_PATTERN = /^http:\/\/127\.0\.0\.1:\d+\/#t=[A-Za-z0-9_-]+$/;

function newestMtime() {
  let newest = 0;
  for (const dir of SOURCE_DIRS) {
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir, { recursive: true })) {
      const rel = String(entry);
      if (rel.startsWith(`web${path.sep}dist`) || rel.endsWith('.gitkeep')) continue;
      const full = path.join(dir, rel);
      const st = fs.statSync(full);
      if (st.isFile()) newest = Math.max(newest, st.mtimeMs);
    }
  }
  return newest;
}

let verifiedBuild = false;

export function ensureBuiltExe() {
  if (verifiedBuild && fs.existsSync(EXE)) return EXE;
  const needsBuild = !fs.existsSync(EXE) || fs.statSync(EXE).mtimeMs < newestMtime();
  if (needsBuild && process.env.SSH_EASY_LINK_TEST_RUN) throw new Error('本轮验收程序缺失或已过期');
  if (needsBuild) {
    const r = spawnSync(process.execPath, [path.join(PACKAGE, 'scripts', 'build.mjs')], {
      cwd: PACKAGE,
      encoding: 'utf8',
      windowsHide: true,
    });
    if (r.status !== 0) {
      throw new Error(`构建 dist/ssh-easy-link.exe 失败（退出码 ${r.status}）：\n${r.stderr || r.stdout}`);
    }
  }
  verifiedBuild = true;
  return EXE;
}

export function waitFor(promise, ms, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

export function launchWeb(env, args = []) {
  const exe = ensureBuiltExe();
  const child = spawn(exe, args, {
    cwd: PACKAGE,
    env: { ...env, SSH_EASY_LINK_NO_BROWSER: '1' },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdoutBuf = '';
  let stderrBuf = '';
  let resolved = false;
  let resolveUrl;
  let rejectUrl;
  const url = new Promise((resolve, reject) => {
    resolveUrl = resolve;
    rejectUrl = reject;
  });

  child.stdout.on('data', chunk => {
    stdoutBuf += chunk.toString('utf8');
    const lines = stdoutBuf.split(/\r?\n/);
    for (let i = 0; i < lines.length - 1; i++) {
      const line = lines[i].trim();
      if (!resolved && URL_PATTERN.test(line)) {
        resolved = true;
        resolveUrl(line);
      }
    }
    stdoutBuf = lines.at(-1) ?? '';
  });
  child.stderr.on('data', chunk => {
    stderrBuf += chunk.toString('utf8');
  });

  const exit = new Promise((resolve, reject) => {
    child.on('error', err => {
      if (!resolved) rejectUrl(err);
      reject(err);
    });
    child.on('close', (code, signal) => {
      if (!resolved) {
        const trailing = stdoutBuf.trim();
        if (URL_PATTERN.test(trailing)) {
          resolved = true;
          resolveUrl(trailing);
        } else {
          rejectUrl(new Error(`网页进程退出（code=${code}, signal=${signal}）未输出 URL。\nstdout: ${stdoutBuf}\nstderr: ${stderrBuf}`));
        }
      }
      resolve({ code, signal, stderr: stderrBuf });
    });
  });

  return {
    child,
    url,
    exit,
    async stop() {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill();
      }
      return exit;
    },
  };
}

export async function startSandboxWeb(configText = '', extraEnv = {}) {
  const box = sandbox(configText);
  const clipboardFile = path.join(box.root, 'clipboard.jsonl');
  const terminalFile = path.join(box.root, 'terminal.log');
  const explorerFile = path.join(box.root, 'explorer.log');
  const env = {
    ...box.env,
    SSH_EASY_LINK_NO_BROWSER: '1',
    SSH_EASY_LINK_FAKE_CLIPBOARD: clipboardFile,
    SSH_EASY_LINK_FAKE_TERMINAL: terminalFile,
    SSH_EASY_LINK_FAKE_EXPLORER: explorerFile,
    ...extraEnv,
  };
  const proc = launchWeb(env);
  const launchUrl = await waitFor(proc.url, 15_000, '单文件 EXE 未在 15 秒内输出回环启动地址');
  const parsed = new URL(launchUrl);
  const token = new URLSearchParams(parsed.hash.slice(1)).get('t');

  async function request(endpoint, { method, body, headers = {}, authorized = true } = {}) {
    const actualMethod = method ?? (body === undefined ? 'GET' : 'POST');
    const reqHeaders = {
      ...(authorized ? { 'X-Token': token } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...headers,
    };
    const res = await fetch(parsed.origin + endpoint, {
      method: actualMethod,
      headers: reqHeaders,
      ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: res.status, text, json, headers: res.headers };
  }

  return {
    box,
    env,
    proc,
    url: launchUrl,
    origin: parsed.origin,
    port: Number(parsed.port),
    token,
    clipboardFile,
    terminalFile,
    explorerFile,
    request,
    async cleanup() {
      await proc.stop().catch(() => {});
      box.cleanup();
    },
  };
}
