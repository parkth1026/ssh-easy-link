import { expect, test } from './harness.mjs';
import {
  buildHostSensitiveTokens,
  checkBootstrapContract,
  checkBrowserLauncher,
  checkDependencyAndScriptLocks,
  checkFakeSeamUnmockedParity,
  checkHeterogeneousSshCompat,
  checkPrototypeLiterals,
  checkSanitization,
  checkWindowsTerminalLauncher,
  runStaticGuardrails,
} from '../../scripts/guardrails.mjs';

test('全仓当前源码零护栏违例（R1–R8 全部通过）', () => {
  const violations = runStaticGuardrails();
  expect(violations).toEqual([]);
});

test('R5 只允许在开发依赖中使用 ssh2@1.17.0', () => {
  const check = (section, version) => checkDependencyAndScriptLocks({
    goModText: '',
    packageRelFiles: [],
    packageJsonObj: { [section]: { ssh2: version } },
  });
  expect(check('devDependencies', '1.17.0')).toEqual([]);
  for (const section of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
    expect(check(section, '1.17.0')[0].rule).toBe('R5_DEPENDENCY_AND_SCRIPT_LOCK');
  }
  for (const version of ['1.17.1', '^1.17.0']) {
    expect(check('devDependencies', version)[0].rule).toBe('R5_DEPENDENCY_AND_SCRIPT_LOCK');
  }
});

test('R1–R6 故障注入自检：6 类历史真机与门禁违例均被精确拦截', () => {
  // R1：前端或引擎硬编码原型假地址 / 假身份
  const r1 = checkPrototypeLiterals({
    'web/PairRemoteCard.tsx': "const sample = '192.168.1.220';",
    'web/ShellViews.tsx': "const demo = 'DESKTOP-HOME';",
  });
  expect(r1.length).toBe(2);
  expect(r1[0].rule).toBe('R1_NO_PROTOTYPE_LITERALS_IN_PROD');

  // R2：Windows URL 或文件夹唤起回退到 explorer.exe 截断 #t= / ,
  const r2 = checkBrowserLauncher({
    'internal/engine/web_bridge.go': 'func OpenDefaultBrowser(rawURL string) error { return startDetachedExplorer(rawURL) }',
    'internal/engine/desktop_windows.go':
      'func openDefaultBrowserNative(rawURL string) error { return exec.Command("explorer.exe", rawURL).Start() }',
  });
  expect(r2.length).toBe(3);
  expect(r2.every(item => item.rule === 'R2_NO_EXPLORER_URL_LAUNCH')).toBe(true);

  // R3：引导脚本丢失内核路由选路 / 仅主机虚拟网桥过滤 / 退回手抄自证测试
  const r3 = checkBootstrapContract({
    bootstrapGo: 'Write-Host (gip).IPv4Address[0]',
    bootstrapTestMjs: 'spawnSync("powershell.exe", ["-c", "handwritten copy"])',
  });
  expect(r3.length).toBe(3);
  expect(r3[0].rule).toBe('R3_BOOTSTRAP_ROUTE_AND_BRIDGE_FILTER');

  // R4：异构 SSH 丢失 keyscan 回退或对 whoami 直接用 EqualFold
  const r4 = checkHeterogeneousSshCompat({
    'internal/engine/engine.go': 'func scan() {}',
    'internal/engine/pair.go': 'ok := strings.EqualFold(whoamiOut, user)',
  });
  expect(r4.length).toBe(2);
  expect(r4[0].rule).toBe('R4_HETEROGENEOUS_SSH_COMPAT');

  // R5：依赖漂移、浮动版本号、新增 .ps1/.py 脚本、误改 2-prototype 对照物、旧目录回流
  const r5 = checkDependencyAndScriptLocks({
    goModText: 'module ssh-easy-link\n\ngo 1.27.4\n\nrequire github.com/pkg/errors v0.9.1\n',
    packageJsonObj: {
      dependencies: { react: '^19.3.1', axios: '1.7.0' },
    },
    packageRelFiles: ['scripts/helper.ps1'],
    prototypeDirtyLines: [' M .aes-workflow/grilling/2026-12-09-easy-link-ui/2-prototype/mock.html'],
    legacyDirExists: true,
  });
  expect(r5.length).toBe(6);
  expect(r5.every(item => item.rule === 'R5_DEPENDENCY_AND_SCRIPT_LOCK')).toBe(true);

  // R6：动态环境指纹拦截真实内网网段、主机名与域后缀（测试使用合成虚拟网卡数据）
  const syntheticTokens = buildHostSensitiveTokens({
    hostname: 'CORPBOX09',
    username: 'opsadmin',
    dnsDomain: 'internal.corp.invalid',
    interfaces: {
      Ethernet: [{ family: 'IPv4', internal: false, address: '10.77.12.34' }],
    },
  });
  const r6Clean = checkSanitization(
    { 'tests/sample.mjs': 'const testIp = "192.0.2.20"; const name = "corpbox09-doc";' },
    syntheticTokens,
  );
  expect(r6Clean).toEqual([]);

  const r6Leaked = checkSanitization(
    {
      'tests/leak-ip.mjs': 'const leaked = "10.77.99.1";',
      'tests/leak-user.mjs': 'const who = "CORPBOX09+opsadmin";',
      'tests/leak-domain.mjs': 'const host = "node1.internal.corp.invalid";',
    },
    syntheticTokens,
  );
  expect(r6Leaked.length).toBe(3);
  expect(r6Leaked.every(item => item.rule === 'R6_PUBLIC_REPO_SANITIZATION')).toBe(true);

  // R7：Windows 独立终端回退到 os/exec + CREATE_NEW_CONSOLE 导致 STARTF_USESTDHANDLES 绑定 NUL
  const r7 = checkWindowsTerminalLauncher({
    'internal/engine/desktop_windows.go':
      'func startDetachedTerminal() { cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: windows.CREATE_NEW_CONSOLE} }',
  });
  expect(r7.length).toBe(2);
  expect(r7.every(item => item.rule === 'R7_WINDOWS_CONSOLE_TTY_ATTACH')).toBe(true);

  // R8：新增假适配器开关但未配对任何去桩真实系统边界测试
  const r8 = checkFakeSeamUnmockedParity({
    goProdFiles: {
      'internal/engine/desktop_windows.go': 'if os.Getenv("SSH_EASY_LINK_FAKE_WIDGET") != "" { return nil }',
    },
    testFiles: {
      'internal/engine/desktop_windows_test.go': 't.Setenv("SSH_EASY_LINK_FAKE_WIDGET", "mock.log")',
    },
  });
  expect(r8.length).toBe(1);
  expect(r8[0].rule).toBe('R8_FAKE_SEAM_UNMOCKED_PARITY');
});
