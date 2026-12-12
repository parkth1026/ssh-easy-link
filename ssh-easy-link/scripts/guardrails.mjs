import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_FILE = fileURLToPath(import.meta.url);
const PACKAGE_DIR = path.resolve(path.dirname(SCRIPT_FILE), '..');
const REPO_ROOT = path.resolve(PACKAGE_DIR, '..');

const ALLOWED_NPM_PACKAGES = new Set([
  'react',
  'react-dom',
  '@playwright/test',
  '@types/react',
  '@types/react-dom',
  '@vitejs/plugin-react',
  'typescript',
  'vite',
]);

const FORBIDDEN_SCRIPT_EXTS = new Set(['.ps1', '.cmd', '.bat', '.py', '.sh']);

const SAFE_DOC_PREFIXES = new Set([
  '127.0.0.',
  '169.254.',
  '192.0.2.',
  '198.51.100.',
  '203.0.113.',
  '198.18.',
  '198.19.',
  '192.168.1.',
  '192.168.99.',
  '192.168.122.',
  '192.168.188.',
  '10.0.',
  '10.8.',
  '172.17.',
  '172.24.',
]);

function listFilesRecursive(dir, predicate = () => true) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listFilesRecursive(full, predicate));
    } else if (entry.isFile() && predicate(full)) {
      out.push(full);
    }
  }
  return out;
}

// R1: Prevent prototype fixture IPs/personas from leaking into production Web or Go code.
export function checkPrototypeLiterals(filesByRelPath) {
  const violations = [];
  const patterns = [
    { rx: /\b192\.168\.\d{1,3}\.\d{1,3}\b/, label: '硬编码原型 IP 192.168.*' },
    { rx: /\b(DESKTOP-HOME|LAPTOP-2|xiaoming)\b/, label: '硬编码原型假主机名或账号' },
  ];
  for (const [relPath, content] of Object.entries(filesByRelPath)) {
    for (const { rx, label } of patterns) {
      const m = rx.exec(content);
      if (m) {
        violations.push({
          rule: 'R1_NO_PROTOTYPE_LITERALS_IN_PROD',
          file: relPath,
          detail: `发现${label}（${m[0]}），必须从运行时本机身份或表单状态单一真源派生。`,
        });
      }
    }
  }
  return violations;
}

// R2: Prevent Windows default browser or folder launch from routing through explorer.exe / cmd start.
export function checkBrowserLauncher(goFilesByRelPath) {
  const violations = [];
  const bridge = goFilesByRelPath['internal/engine/web_bridge.go'] ?? '';
  const winDesktop = goFilesByRelPath['internal/engine/desktop_windows.go'] ?? '';

  if (bridge && bridge.includes('func OpenDefaultBrowser')) {
    const fnBlock = bridge.slice(bridge.indexOf('func OpenDefaultBrowser'));
    if (fnBlock.includes('startDetachedExplorer') || fnBlock.includes('explorer.exe')) {
      violations.push({
        rule: 'R2_NO_EXPLORER_URL_LAUNCH',
        file: 'internal/engine/web_bridge.go',
        detail: 'OpenDefaultBrowser 禁止调用 explorer.exe（会截断 #t= 令牌中的等号），必须调 openDefaultBrowserNative。',
      });
    }
  }
  if (winDesktop && !winDesktop.includes('windows.ShellExecute(')) {
    violations.push({
      rule: 'R2_NO_EXPLORER_URL_LAUNCH',
      file: 'internal/engine/desktop_windows.go',
      detail: 'Windows 浏览器与文件夹唤起必须直接调用 windows.ShellExecute。',
    });
  }
  for (const [relPath, rawContent] of Object.entries(goFilesByRelPath)) {
    const noComments = rawContent.replace(/^\s*\/\/.*$/gm, '');
    if (noComments.includes('explorer.exe')) {
      violations.push({
        rule: 'R2_NO_EXPLORER_URL_LAUNCH',
        file: relPath,
        detail: '禁止通过 explorer.exe 命令行唤起网页或目录（会按 = 与 , 截断路径或令牌），统一在 desktop_windows.go 使用 windows.ShellExecute。',
      });
    }
  }
  return violations;
}

// R7: Prevent combining Go os/exec with CREATE_NEW_CONSOLE (os/exec forces STARTF_USESTDHANDLES=NUL, breaking interactive SSH TTY).
export function checkWindowsTerminalLauncher(goFilesByRelPath) {
  const violations = [];
  const stripLineComments = text => text.replace(/^\s*\/\/.*$/gm, '');
  const winDesktop = stripLineComments(goFilesByRelPath['internal/engine/desktop_windows.go'] ?? '');
  if (winDesktop) {
    if (!winDesktop.includes('windows.CreateProcess(')) {
      violations.push({
        rule: 'R7_WINDOWS_CONSOLE_TTY_ATTACH',
        file: 'internal/engine/desktop_windows.go',
        detail: 'Windows 独立终端拉起必须在 desktop_windows.go 直接调用 windows.CreateProcess，禁止经 os/exec 注入 STARTF_USESTDHANDLES=NUL。',
      });
    }
    if (/\bSTARTF_USESTDHANDLES\b/.test(winDesktop)) {
      violations.push({
        rule: 'R7_WINDOWS_CONSOLE_TTY_ATTACH',
        file: 'internal/engine/desktop_windows.go',
        detail: 'CREATE_NEW_CONSOLE 终端拉起禁止设置 STARTF_USESTDHANDLES，否则新控制台不会绑定 CONIN$/CONOUT$ 交互 TTY。',
      });
    }
  }
  for (const [relPath, rawContent] of Object.entries(goFilesByRelPath)) {
    const content = stripLineComments(rawContent);
    if (content.includes('CREATE_NEW_CONSOLE') && content.includes('SysProcAttr')) {
      violations.push({
        rule: 'R7_WINDOWS_CONSOLE_TTY_ATTACH',
        file: relPath,
        detail: '禁止通过 os/exec SysProcAttr 使用 CREATE_NEW_CONSOLE（Go 标准库会强制把 nil 标准句柄重定向到 NUL）。',
      });
    }
  }
  return violations;
}

// R8: Require every production SSH_EASY_LINK_FAKE_* seam to have at least one explicit unmocked ("") OS-boundary test.
export function checkFakeSeamUnmockedParity({ goProdFiles, testFiles }) {
  const violations = [];
  const allTests = Object.values(testFiles).join('\n');
  const seamRx = /os\.Getenv\("(SSH_EASY_LINK_FAKE_[A-Z0-9_]+)"\)/g;
  const seen = new Set();

  for (const [relPath, content] of Object.entries(goProdFiles)) {
    if (relPath.endsWith('/platform_fake.go')) continue;
    let m;
    while ((m = seamRx.exec(content)) !== null) {
      const seam = m[1];
      if (seam.endsWith('_FAIL') || seen.has(seam)) continue;
      seen.add(seam);
      const goClear = `"${seam}", ""`;
      const jsClearSingle = `${seam}: ''`;
      const jsClearDouble = `${seam}: ""`;
      if (
        !allTests.includes(goClear) &&
        !allTests.includes(jsClearSingle) &&
        !allTests.includes(jsClearDouble)
      ) {
        violations.push({
          rule: 'R8_FAKE_SEAM_UNMOCKED_PARITY',
          file: relPath,
          detail: `假适配器开关 ${seam} 缺少去桩验证：必须在 internal/*_test.go（t.Setenv("${seam}", "")）或 tests/**/*.test.mjs（${seam}: ''）中配对真实系统边界测试。`,
        });
      }
    }
  }
  return violations;
}

// R3: Enforce route-first + virtual-bridge-filtered bootstrap and real extracted-script test execution.
export function checkBootstrapContract({ bootstrapGo, bootstrapTestMjs }) {
  const violations = [];
  if (!bootstrapGo.includes('Find-NetRoute') || !bootstrapGo.includes('vEthernet|WSL|Docker|VMnet')) {
    violations.push({
      rule: 'R3_BOOTSTRAP_ROUTE_AND_BRIDGE_FILTER',
      file: 'internal/engine/bootstrap.go',
      detail: 'Windows 引导脚本必须包含 Find-NetRoute 内核路由选路并过滤 vEthernet/WSL/Docker/VMnet 仅主机网桥。',
    });
  }
  if (!bootstrapGo.includes('ip -4 route get') || !bootstrapGo.includes('docker*|br-*|virbr*|veth*')) {
    violations.push({
      rule: 'R3_BOOTSTRAP_ROUTE_AND_BRIDGE_FILTER',
      file: 'internal/engine/bootstrap.go',
      detail: 'Linux 引导脚本必须包含 ip -4 route get 内核路由选路并过滤 docker/br-/virbr/veth 仅主机网桥。',
    });
  }
  if (
    !bootstrapTestMjs.includes('evalExtractedWindowsAddressTail') ||
    !bootstrapTestMjs.includes('evalExtractedLinuxAddressTail')
  ) {
    violations.push({
      rule: 'R3_BOOTSTRAP_ROUTE_AND_BRIDGE_FILTER',
      file: 'tests/m3/bootstrap.test.mjs',
      detail: '引导命令测试必须从 /api/pair/bootstrap 响应提取真实脚本片段执行，禁止手抄自证副本。',
    });
  }
  return violations;
}

// R4: Enforce heterogeneous OpenSSH KEX fallback and MSYS2/domain whoami normalization.
export function checkHeterogeneousSshCompat(goFilesByRelPath) {
  const violations = [];
  const engineGo = goFilesByRelPath['internal/engine/engine.go'] ?? '';
  if (!engineGo.includes('fallbackScanHostKeysViaSSH') || !engineGo.includes('whoamiMatchesUser')) {
    violations.push({
      rule: 'R4_HETEROGENEOUS_SSH_COMPAT',
      file: 'internal/engine/engine.go',
      detail: '必须保留 ssh-keyscan 失败时的 fallbackScanHostKeysViaSSH 回退与 whoamiMatchesUser 统一账号核验。',
    });
  }
  for (const [relPath, content] of Object.entries(goFilesByRelPath)) {
    if (
      /strings\.EqualFold\([^)\n]*whoami/i.test(content) ||
      /whoami[^;\n]*strings\.EqualFold\(/i.test(content)
    ) {
      violations.push({
        rule: 'R4_HETEROGENEOUS_SSH_COMPAT',
        file: relPath,
        detail: '禁止对 whoami 输出直接做 strings.EqualFold，必须统一调用 whoamiMatchesUser 兼容 HOST\\user、HOST+user 与域账号。',
      });
    }
  }
  return violations;
}

// R5: Enforce locked Go/npm dependencies, forbidden script extensions, and untouched v3.3 prototype files.
export function checkDependencyAndScriptLocks({
  goModText,
  packageJsonObj,
  packageRelFiles,
  prototypeDirtyLines = [],
  legacyDirExists = false,
}) {
  const violations = [];
  if (legacyDirExists) {
    violations.push({
      rule: 'R5_DEPENDENCY_AND_SCRIPT_LOCK',
      file: 'windows-ssh-link',
      detail: '旧版 C# 目录 windows-ssh-link 已退役（#18），禁止重新引入主干。',
    });
  }

  for (const line of goModText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (
      !trimmed ||
      trimmed.startsWith('module ') ||
      trimmed.startsWith('go ') ||
      trimmed === 'require (' ||
      trimmed === ')' ||
      trimmed.startsWith('//')
    ) {
      continue;
    }
    const modPath = trimmed.replace(/^require\s+/, '').split(/\s+/)[0];
    if (modPath !== 'golang.org/x/sys') {
      violations.push({
        rule: 'R5_DEPENDENCY_AND_SCRIPT_LOCK',
        file: 'go.mod',
        detail: `Go 仅允许标准库与 golang.org/x/sys，检测到未授权依赖：${modPath}`,
      });
    }
  }

  for (const section of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    const deps = packageJsonObj[section] ?? {};
    for (const [pkg, ver] of Object.entries(deps)) {
      const labDependency = section === 'devDependencies' && pkg === 'ssh2' && ver === '1.17.0';
      if (!labDependency && !ALLOWED_NPM_PACKAGES.has(pkg)) {
        violations.push({
          rule: 'R5_DEPENDENCY_AND_SCRIPT_LOCK',
          file: 'package.json',
          detail: `检测到未授权 npm 依赖：${pkg}`,
        });
      }
      if (/[\^~*><]|latest|workspace:/i.test(String(ver))) {
        violations.push({
          rule: 'R5_DEPENDENCY_AND_SCRIPT_LOCK',
          file: 'package.json',
          detail: `npm 依赖版本必须精确锁死，禁止浮动范围：${pkg}@${ver}`,
        });
      }
    }
  }

  for (const rel of packageRelFiles) {
    const ext = path.extname(rel).toLowerCase();
    if (FORBIDDEN_SCRIPT_EXTS.has(ext)) {
      violations.push({
        rule: 'R5_DEPENDENCY_AND_SCRIPT_LOCK',
        file: rel,
        detail: `禁止新增 ${ext} 脚本，开发机脚本与测试统一使用零依赖 .mjs。`,
      });
    }
  }

  for (const dirty of prototypeDirtyLines) {
    if (dirty.trim()) {
      violations.push({
        rule: 'R5_DEPENDENCY_AND_SCRIPT_LOCK',
        file: dirty.trim(),
        detail: '禁止修改 .aes-workflow/.../2-prototype/ 下的 v3.3 锁定对照物。',
      });
    }
  }

  return violations;
}

export function buildHostSensitiveTokens({
  hostname = os.hostname(),
  username = os.userInfo().username,
  dnsDomain = process.env.USERDNSDOMAIN || '',
  interfaces = os.networkInterfaces(),
} = {}) {
  const tokens = [];
  if (dnsDomain && dnsDomain.trim().length >= 4) {
    const dom = dnsDomain.trim();
    tokens.push({
      label: '本机域后缀',
      test: text => text.toLowerCase().includes(dom.toLowerCase()),
    });
  }
  if (hostname && hostname.length >= 4 && username) {
    const escapedHost = hostname.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const escapedUser = username.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pairRx = new RegExp(`${escapedHost}[\\\\+]${escapedUser}`, 'i');
    tokens.push({
      label: '本机 HOST\\user 账号标识',
      test: text => pairRx.test(text),
    });
    const upperHostRx = new RegExp(`(?<![A-Za-z0-9-])${escapedHost.toUpperCase()}(?![A-Za-z0-9-])`);
    tokens.push({
      label: '本机大写主机名',
      test: text => upperHostRx.test(text),
    });
  }

  const ipPrefixes = new Set();
  const exactIps = new Set();
  for (const list of Object.values(interfaces || {})) {
    for (const item of list || []) {
      if (item.family !== 'IPv4' || item.internal) continue;
      const addr = item.address;
      if ([...SAFE_DOC_PREFIXES].some(pref => addr.startsWith(pref))) continue;
      exactIps.add(addr);
      const p = addr.split('.');
      if (p.length === 4) {
        ipPrefixes.add(`${p[0]}.${p[1]}.${p[2]}.`);
        if (p[0] === '10' && p[1] !== '0' && p[1] !== '8') {
          ipPrefixes.add(`10.${p[1]}.`);
        }
      }
    }
  }
  for (const ip of exactIps) {
    tokens.push({ label: '本机真实 IPv4', test: text => text.includes(ip) });
  }
  for (const pref of ipPrefixes) {
    tokens.push({ label: '本机真实内网网段前缀', test: text => text.includes(pref) });
  }
  return tokens;
}

// R6: Zero-knowledge dynamic host sanitization scan (script contains zero hardcoded secrets).
export function checkSanitization(filesByRelPath, hostTokens = buildHostSensitiveTokens()) {
  const violations = [];
  for (const [relPath, content] of Object.entries(filesByRelPath)) {
    for (const tok of hostTokens) {
      if (tok.test(content)) {
        violations.push({
          rule: 'R6_PUBLIC_REPO_SANITIZATION',
          file: relPath,
          detail: `检测到${tok.label}泄漏，公开仓库严禁写入真实机器地址、主机名或域信息。`,
        });
        break;
      }
    }
  }
  return violations;
}

function collectActiveRepoSnapshot() {
  const prodFiles = {};
  for (const f of listFilesRecursive(path.join(PACKAGE_DIR, 'web'), p => /\.(ts|tsx)$/.test(p))) {
    prodFiles[path.relative(PACKAGE_DIR, f).replace(/\\/g, '/')] = fs.readFileSync(f, 'utf8');
  }
  const goProdFiles = {};
  for (const f of listFilesRecursive(path.join(PACKAGE_DIR, 'internal'), p => p.endsWith('.go') && !p.endsWith('_test.go'))) {
    const rel = path.relative(PACKAGE_DIR, f).replace(/\\/g, '/');
    const txt = fs.readFileSync(f, 'utf8');
    prodFiles[rel] = txt;
    goProdFiles[rel] = txt;
  }

  const testFiles = {};
  for (const f of listFilesRecursive(path.join(PACKAGE_DIR, 'internal'), p => p.endsWith('_test.go'))) {
    testFiles[path.relative(PACKAGE_DIR, f).replace(/\\/g, '/')] = fs.readFileSync(f, 'utf8');
  }
  for (const f of listFilesRecursive(path.join(PACKAGE_DIR, 'tests'), p => p.endsWith('.test.mjs'))) {
    testFiles[path.relative(PACKAGE_DIR, f).replace(/\\/g, '/')] = fs.readFileSync(f, 'utf8');
  }

  const bootstrapGo = goProdFiles['internal/engine/bootstrap.go'] ?? '';
  const bootstrapTestMjs = fs.readFileSync(path.join(PACKAGE_DIR, 'tests', 'm3', 'bootstrap.test.mjs'), 'utf8');
  const goModText = fs.readFileSync(path.join(PACKAGE_DIR, 'go.mod'), 'utf8');
  const packageJsonObj = JSON.parse(fs.readFileSync(path.join(PACKAGE_DIR, 'package.json'), 'utf8'));
  const packageRelFiles = listFilesRecursive(PACKAGE_DIR).map(f => path.relative(PACKAGE_DIR, f).replace(/\\/g, '/'));

  let prototypeDirtyLines = [];
  const gitProto = spawnSync(
    'git',
    ['status', '--porcelain', '--', '.aes-workflow/grilling/2026-12-09-easy-link-ui/2-prototype'],
    { cwd: REPO_ROOT, encoding: 'utf8', windowsHide: true },
  );
  if (gitProto.status === 0 && gitProto.stdout.trim()) {
    prototypeDirtyLines = gitProto.stdout.trim().split(/\r?\n/);
  }

  const sanitizationTargets = {};
  for (const sub of ['ssh-easy-link', 'docs', '.githooks', '.agents', 'scripts']) {
    for (const f of listFilesRecursive(path.join(REPO_ROOT, sub))) {
      const buf = fs.readFileSync(f);
      if (buf.includes(0)) continue;
      sanitizationTargets[path.relative(REPO_ROOT, f).replace(/\\/g, '/')] = buf.toString('utf8');
    }
  }
  for (const topFile of [
    'AGENTS.md', 'CLAUDE.md', 'GEMINI.md', 'README.md', 'CODING_STANDARDS.md',
    'run', 'run.cmd', 'run.toml', 'run.schema.json',
  ]) {
    const full = path.join(REPO_ROOT, topFile);
    if (fs.existsSync(full)) {
      sanitizationTargets[topFile] = fs.readFileSync(full, 'utf8');
    }
  }

  return {
    prodFiles,
    goProdFiles,
    testFiles,
    bootstrapGo,
    bootstrapTestMjs,
    goModText,
    packageJsonObj,
    packageRelFiles,
    prototypeDirtyLines,
    sanitizationTargets,
  };
}

export function runStaticGuardrails({ includeStagedDiff = false } = {}) {
  const snap = collectActiveRepoSnapshot();
  const hostTokens = buildHostSensitiveTokens();

  if (includeStagedDiff) {
    const staged = spawnSync('git', ['diff', '--cached', '-U0'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      windowsHide: true,
    });
    if (staged.status === 0 && staged.stdout) {
      const addedLines = staged.stdout
        .split(/\r?\n/)
        .filter(line => line.startsWith('+') && !line.startsWith('+++'))
        .join('\n');
      snap.sanitizationTargets['<git-staged-diff>'] = addedLines;
    }
  }

  return [
    ...checkPrototypeLiterals(snap.prodFiles),
    ...checkBrowserLauncher(snap.goProdFiles),
    ...checkWindowsTerminalLauncher(snap.goProdFiles),
    ...checkFakeSeamUnmockedParity({
      goProdFiles: snap.goProdFiles,
      testFiles: snap.testFiles,
    }),
    ...checkBootstrapContract({
      bootstrapGo: snap.bootstrapGo,
      bootstrapTestMjs: snap.bootstrapTestMjs,
    }),
    ...checkHeterogeneousSshCompat(snap.goProdFiles),
    ...checkDependencyAndScriptLocks({
      goModText: snap.goModText,
      packageJsonObj: snap.packageJsonObj,
      packageRelFiles: snap.packageRelFiles,
      prototypeDirtyLines: snap.prototypeDirtyLines,
      legacyDirExists: fs.existsSync(path.join(REPO_ROOT, 'windows-ssh-link')),
    }),
    ...checkSanitization(snap.sanitizationTargets, hostTokens),
  ];
}

export function findGoBinary() {
  const onPath = spawnSync('go', ['version'], { encoding: 'utf8', windowsHide: true });
  if (onPath.status === 0) return 'go';
  const installed = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Go', 'bin', 'go.exe');
  if (fs.existsSync(installed)) return installed;
  throw new Error('找不到 Go 工具链：请安装 Go（winget install GoLang.Go）。');
}

function runCompilerChecks() {
  const tscCli = path.join(PACKAGE_DIR, 'node_modules', 'typescript', 'bin', 'tsc');
  if (fs.existsSync(tscCli)) {
    const tsc = spawnSync(process.execPath, [tscCli, '--noEmit'], {
      cwd: PACKAGE_DIR,
      stdio: 'inherit',
      windowsHide: true,
    });
    if (tsc.status !== 0) {
      throw new Error(`TypeScript 类型检查失败（退出码 ${tsc.status}）。`);
    }
  }
  const go = findGoBinary();
  const vet = spawnSync(go, ['vet', './...'], {
    cwd: PACKAGE_DIR,
    stdio: 'inherit',
    windowsHide: true,
  });
  if (vet.status !== 0) {
    throw new Error(`go vet 检查失败（退出码 ${vet.status}）。`);
  }
}

export function assertStaticGuardrails(options = {}) {
  const violations = runStaticGuardrails(options);
  if (violations.length > 0) {
    const lines = violations.map(v => `  [${v.rule}] ${v.file}: ${v.detail}`);
    throw new Error(`项目工程护栏拦截（共 ${violations.length} 项违例）：\n${lines.join('\n')}`);
  }
}

if (path.resolve(process.argv[1] || '') === path.resolve(SCRIPT_FILE)) {
  const isPreCommit = process.argv.includes('--pre-commit');
  const isFullCheck = isPreCommit || process.argv.includes('--check');
  try {
    assertStaticGuardrails({ includeStagedDiff: isPreCommit });
    if (isPreCommit) {
      const gate = spawnSync(process.execPath, ['scripts/run/delivery.mjs'], { cwd: REPO_ROOT, stdio: 'inherit', windowsHide: true });
      if (gate.status !== 0) throw new Error('暂存区交付入口检查失败。');
    }
    if (isFullCheck) {
      runCompilerChecks();
    }
    console.log(isPreCommit ? '预提交护栏通过（静态不变量 + 动态脱敏 + tsc + go vet）。' : '项目静态护栏检查通过。');
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
