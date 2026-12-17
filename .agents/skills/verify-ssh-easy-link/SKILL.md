---
name: verify-ssh-easy-link
description: "驱动并验证 ssh-easy-link（Go 单文件程序）的本地回环网页、--json CLI 与 Windows 系统边界。按真实用户路径启动隔离实例、做就绪检查、驱动 features/ 功能地图中的入口并采集脱敏证据。修改 internal/engine、internal/web、web/ 或 scripts/ 后使用。"
---

# Verify ssh-easy-link

ssh-easy-link 是一个 Go 单文件程序。同一引擎有两个入口：本地回环网页（人工双击使用）和 `--json` CLI（代理使用）。Windows x64 是能跑全部验证的平台；`tests/lab/lab.mjs` 在其他平台直接报 `Windows system OpenSSH required`。

先读[功能地图](features/README.md)选定入口，再按下方 Launch 启动。全部命令在仓库根目录执行。

排查 Windows 上 SSH 登录成功但上传失败时，先走 [SFTP 验证](features/sftp.md)。分别记录登录、握手、文件写入和恢复的结果。

## 先选证明方式

| 方式 | 用的程序 | 后端 | 能证明 | 不能证明 |
| --- | --- | --- | --- | --- |
| `.\run.cmd verify.instance` | 正式程序 | 真实引擎，空沙箱 | 启动、令牌 200/403、空列表、刷新、配对入口不提交 | 非空列表、真实远端 |
| `.\run.cmd verify.ssh` | 正式程序 | 真实引擎 + 系统 OpenSSH 客户端 + 内存 ssh2 服务端（回环） | 配对协议、退出后按别名复连、故障处理 | 真实 `sshd`、跨机网络 |
| `test:e2e`（`e2e/m2`–`m4`） | `ssh-easy-link-e2etest.exe` | 回调适配器，后端是测试里的假引擎 | 界面行为、请求报文、预置状态 | 引擎与系统调用 |
| `.\run.cmd test.fast` | `--all` 的全部正式程序 | 沙箱 + 假系统命令 + 假平台执行器 | CLI 契约、v2 备份、平台适配器分支 | Linux/macOS 真机 |
| Launch 方式 B + 浏览器 | 正式程序 | 真实引擎，沙箱 | 任意临时路径 | 真实远端 |

真机项只按 `ssh-easy-link/docs/real-machine-checklist.md` 人工验收，自动化全部记 `NOT_RUN`。

## 隔离变量

每个验证实例都必须与个人实例隔离。设置任一 `SSH_EASY_LINK_HOME` / `SSH_EASY_LINK_DATA` 即进入沙箱：`~/.ssh` 与数据目录指向沙箱，变更互斥锁也换成沙箱专属名，不会阻塞个人实例。

| 变量 | 作用 | 谁设置 |
| --- | --- | --- |
| `SSH_EASY_LINK_HOME` | 充当 `~`，其下 `.ssh` 存放 `config`、`known_hosts`、密钥 | 验证者 |
| `SSH_EASY_LINK_DATA` | 数据与备份目录；网页实例锁在 `<data>\web-instance\` | 验证者 |
| `SSH_EASY_LINK_NO_BROWSER=1` | 不拉起默认浏览器 | 验证者 |
| `SSH_EASY_LINK_TRIAL=1` | 实例目录变为 `web-instance-<sha256(exe)>`，`owner.json` 带 `pid` | `scripts/trial.mjs` |
| `SSH_EASY_LINK_TEST_RUN=check-XXXXXX` | 构建目录与证据目录切到独立轮次 | `scripts/verification.mjs`，不要手设 |
| `SSH_EASY_LINK_FAKE_*`、`SSH_EASY_LINK_SSH`、`SSH_EASY_LINK_SSH_KEYGEN`、`SSH_EASY_LINK_SSH_KEYSCAN`、`SSH_EASY_LINK_TEST_DIAL_HOST`、`SSH_EASY_LINK_LOCAL_SANDBOX`、`SSH_EASY_LINK_SANDBOX_PLATFORM`、`SSH_EASY_LINK_COMMAND_LOG`、`SSH_EASY_LINK_E2E_URL`、`SSH_EASY_LINK_E2E_SECRET` | 测试替身（假剪贴板、假终端、假提权、假 ssh、回环拨号、假平台、回调适配器） | 只有测试套件 |

最后一行的变量是测试替身。证明真实行为时不要设置。正式程序不带 `e2etest` 标签，会忽略 `SSH_EASY_LINK_E2E_URL`。

## Launch

### 前置（只装一次）

- Windows x64、Git、Node（版本满足 `ssh-easy-link/package.json` 的 `engines`）、npm、Go 1.27.4（`ssh-easy-link/go.mod`）。
- `C:\Windows\System32\OpenSSH\` 下有 `ssh.exe`、`ssh-keygen.exe`、`ssh-keyscan.exe`。
- 只在依赖缺失时安装。其他测试正在用同一份依赖时不要运行 `npm ci`。

```powershell
npm.cmd --prefix ssh-easy-link ci --ignore-scripts --no-audit --no-fund
npm.cmd --prefix ssh-easy-link exec -- playwright install chromium --only-shell
```

### 方式 A：脚本化（首选）

`.\run.cmd verify.*` 和 `.\run.cmd test.*` 都经 `ssh-easy-link/scripts/verification.mjs`。它在 `ssh-easy-link/dist/check-XXXXXX/` 独立构建，跑完所选阶段，再跑 `integrity` 复核程序摘要，最后删除构建目录。

```powershell
$output = .\run.cmd verify.instance
$code = $LASTEXITCODE
"exit=$code"
$paths = @($output | Select-String '^(PASS|FAIL) (ssh-easy-link/artifacts/verify/instance-[0-9a-f-]{36}\.json)$')
if ($paths.Count -ne 1) { throw '本轮未返回唯一报告路径' }
$path = $paths[0].Matches[0].Groups[2].Value
$path
$report = Get-Content -LiteralPath $path -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
$report.results
$report.observed
if ($code -ne 0 -or $report.status -ne 'PASS') { throw '本轮实例验证失败' }
```

就绪判据：命令结束，退出码 `0`，输出里恰有一行 `PASS ssh-easy-link/artifacts/verify/instance-<UUID>.json`。

其他动作与报告位置（相对 `ssh-easy-link/`）：

| 动作 | 执行内容 | 报告 |
| --- | --- | --- |
| `.\run.cmd verify.ssh` | 构建，串行跑 `ssh`、`journey`、`faults` 三套 lab | `artifacts/verify/<UUID>.json` |
| `npm.cmd --prefix ssh-easy-link run test:ssh`、`test:journey`、`test:faults` | 单套 lab，其余套件 `NOT_RUN` | 同上 |
| `npm.cmd --prefix ssh-easy-link run test:e2e -- --trace off [--retries 0] [--grep "<用例标题>"] [e2e/m2/list.spec.mjs …]` | 构建 `ssh-easy-link-e2etest.exe`，跑 Playwright 无头 Chromium | 失败截图写入仓库根 `artifacts/m2-playwright/<runID>/` |
| `node --test --test-concurrency=1 ssh-easy-link/tests/<套件>/<文件>.test.mjs` | 单文件 node:test | 终端输出 |
| `.\run.cmd test.fast` | Go 测试 + M1–M5，跳过 60 秒空闲退出用例 | 终端输出 |
| `.\run.cmd test.go` | `go test ./...` | 终端输出 |
| `.\run.cmd verify.release` | 依次 Go + M1–M5、Playwright、`instance`、`verify`，失败即停 | `artifacts/verify/release-<UUID>.json`、`.md` 与同名目录 |

`verify.release` 和 `tests/m1/manage.test.mjs` 另需本机 `sshd` 在回环端口 22 提供 Ed25519 主机密钥。

### 方式 B：交互式隔离实例

给 Orca 浏览器或一次性脚本用的长驻实例。在一个终端里运行下方整段。`trial.mjs --hold --no-browser` 按需重建过期的 `dist/ssh-easy-link.exe`，启动程序，等回环地址，检查首页，然后等待进程退出。

```powershell
$run = "sel-web-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
$sandbox = Join-Path $env:TEMP $run
New-Item -ItemType Directory -Force "$sandbox\home\.ssh", "$sandbox\data" | Out-Null
$env:SSH_EASY_LINK_HOME = "$sandbox\home"
$env:SSH_EASY_LINK_DATA = "$sandbox\data"
$env:NO_COLOR = '1'
node ssh-easy-link/scripts/trial.mjs --hold --no-browser
```

就绪判据：15 秒内输出一行 `{"ready":true,"pid":<pid>,"origin":"http://127.0.0.1:<端口>"}`，终端随后阻塞。输出不含令牌。令牌只在本轮数据目录：

```powershell
$owner = Get-ChildItem "$env:SSH_EASY_LINK_DATA\web-instance-*\owner.json" | Select-Object -First 1 | Get-Content -Raw | ConvertFrom-Json
$owner    # pid、port、token
```

页面地址是 `http://127.0.0.1:<port>/#t=<token>`。页面读取 `#t=` 后立即从地址栏清除。

60 秒内没有页面会话时实例自动退出。启动后 60 秒内打开页面，或每 60 秒内发一次保活：

```powershell
Invoke-RestMethod -Method Post -Headers @{ 'X-Token' = $owner.token } -ContentType 'application/json' -Body '{}' "$origin/api/instance"
```

`$origin` 取启动输出的 `origin`。不要去掉两个 `SSH_EASY_LINK_*` 变量运行 `trial.mjs`：那会碰个人实例。

### 方式 C：CLI

CLI 是短命进程，没有服务要保活。先 `.\run.cmd build`，再对每条命令带沙箱变量。stdin 关闭，密码提示会直接失败而不会挂起。

```powershell
$run = "sel-cli-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
$sandbox = Join-Path $env:TEMP $run
New-Item -ItemType Directory -Force "$sandbox\home\.ssh", "$sandbox\data" | Out-Null
$env:SSH_EASY_LINK_HOME = "$sandbox\home"
$env:SSH_EASY_LINK_DATA = "$sandbox\data"
$env:NO_COLOR = '1'
& .\ssh-easy-link\dist\ssh-easy-link.exe --version | Out-String
"exit=$LASTEXITCODE"
```

就绪判据：输出 `ssh-easy-link 0.3.0`，等于 `package.json` 的 `version`。Node 脚本可改用 `tests/m1/helpers.mjs` 的 `sandbox()` 和 `run()`。交互命令 `connect link --apply` 与 `connect repair --apply` 需要用户在自己的终端输入密码，代理不运行。

## Doctor

实例或产物看起来不对时先做这一组只读检查。任一项不符就停止驱动，按右列处理。

| 检查 | 通过判据 | 不符时 |
| --- | --- | --- |
| 方式 A 报告 `results.process`、`owner`、`instance`、`unauthorized`、`hostsBefore` | 全部 `PASS`；`observed.authorizedStatus=200`、`unauthorizedStatus=403` | 读同名步骤的失败原因，先修构建或令牌问题 |
| `owner.json` 的 `port`、`pid` 与启动输出一致 | 一致 | 实例已退出或被替换，重新 Launch |
| 带令牌 `GET /api/instance` | `200`，`ready=true`，`address=127.0.0.1`，`port` 等于监听端口 | 进程不在或端口被别的程序占用，重新 Launch |
| 不带令牌 `GET /api/instance` | `403`，错误码 `BAD_TOKEN` | 鉴权失效，按安全缺陷上报 |
| `GET /api/hosts` | `200` 且 `hosts=[]`（空沙箱基线） | 沙箱不空，换新沙箱 |
| 进程路径与摘要 | `Get-Process -Id $owner.pid` 的 `Path` 是本轮程序；记录其 SHA-256 作为 `exeSha256` | 测的不是你以为的程序 |
| CLI `--version` | `ssh-easy-link 0.3.0` | 运行 `.\run.cmd build` |
| CLI `connect check --json` | 退出码 `0`，`Success=true`；`WARN`、`INFO` 行可接受 | 按 `Rows` 里第一个 `FAIL` 的 `Remedy` 处理 |

方式 B 的手工检查：

```powershell
$origin = "http://127.0.0.1:$($owner.port)"
Invoke-RestMethod "$origin/api/instance" -Headers @{ 'X-Token' = $owner.token }
curl.exe -s -o NUL -w "%{http_code}`n" "$origin/api/instance"
(Get-Process -Id $owner.pid).Path
```

期望依次为 `ready=True` 且 `port` 一致、`403`、本轮程序路径。

## Drive

### 1. 先跑现成 harness

按功能地图文件里的命令运行。地图每条路径都写了命令和可观察结果。浏览器用例按角色和可访问名称定位，不用坐标。

### 2. 手工驱动网页

稳定句柄（界面默认中文）：

| 目标 | 句柄 |
| --- | --- |
| 导航 | `getByRole('navigation', { name: '主导航' })` 下的链接 **我能连的电脑**、**别人连我**、**备份与恢复**；当前项 `aria-current="page"`。**我能连的电脑** 的可访问名称带主机数（如 `我能连的电脑 0`），用 `name: /我能连的电脑/` 匹配 |
| 空列表 | 标题 **还没有连好的电脑**；按钮 **连一台新电脑** |
| 配对左卡 | `getByRole('region', { name: '在这台电脑填写对方信息' })`；标签 `/对方地址/`、`/对方登录账号/`；按钮 **先填对方地址与账号** |
| 配对右卡 | `getByRole('region', { name: '对方电脑操作' })`；按钮 **看命令**、**复制命令** |
| 配对表单 | 占位符 `对方电脑的开机/登录密码`；按钮 **改名**；标签 **给它起个名字**；按钮 `/开始连接/` |
| 配对结果 | 标题 `已连好「<别名>」`；文本 `✓ 免密已通`、`ssh <别名>` |
| 主机列表 | 按钮 **全部测试**；`.hcard`；`.side-host-btn`；组 **已保存的电脑**；`.checks li` |
| 主机详情 | 按钮 **查看明细**、**再测一次**、**完整测试**、**交给本程序管理**；`.banner.bad` |
| 确认框 | `getByRole('dialog')`；计划行 `.plan li`；默认焦点在 **取消** |
| 别人连我 | `combobox` **选择本机地址**；按钮 **检查本机**、**修复防火墙规则**、**打开 SSH 服务**、**添加钥匙**、**从文件选择…**；开关 **允许密码登录**、**开机自动启动**；标签 `允许的 IP（逗号分隔）`、`新端口`、`对方发来的公钥（一整行）` |
| 备份 | 按钮 **恢复**；文本 **只能查看**、**恢复前会先备份当前文件**、**需要管理员权限。** |
| 服务断开 | 标题 **无法连接本机服务**；按钮 **重新检测** |

读回状态用 `web.request(endpoint)` 或带 `X-Token` 的请求：`GET /api/hosts` → `{hosts}`；`GET /api/local`；`GET /api/backups` → `{backups}`；`GET /api/me`。POST 要发 JSON 对象，`apply:true` 才执行。预览与执行之间核对 `.plan li` 全部步骤。

### 3. 手工驱动 CLI

两段式：先不带 `--apply`，读全部 `State="PLAN"` 行和 `Meta.needsAdmin`，退出码应为 `2`。获授权后加 `--apply`，退出码 `0`，再读回文件或列表。具体命令见 [CLI](features/cli.md)。

### 4. 一次性脚本驱动真实引擎

需要预置状态或地图外的路径时，用 `tests/m2/helpers.mjs` 的 `startSandboxWeb()`。先建目录 `ssh-easy-link/artifacts/verify/manual/<run-id>/`，把下面内容存为其中的 `drive.mjs`，在仓库根目录运行 `node ssh-easy-link/artifacts/verify/manual/<run-id>/drive.mjs`。证据写进同一目录，沙箱在 `finally` 里删除。

```js
import { chromium } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startSandboxWeb } from '../../../../tests/m2/helpers.mjs';

const out = path.dirname(fileURLToPath(import.meta.url));   // 证据与本脚本同目录
const evidence = { feature: 'hosts-add', results: {}, observed: {} };
const web = await startSandboxWeb('');            // 空沙箱 + 正式程序 + 真实引擎
try {
  const instance = await web.request('/api/instance');
  evidence.results.doctor = instance.status === 200 && instance.json.ready === true && instance.json.port === web.port;
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.goto(web.url);
    await page.getByRole('heading', { name: '还没有连好的电脑' }).waitFor();
    await page.getByRole('button', { name: '连一台新电脑' }).click();
    await page.getByRole('heading', { name: '连一台新电脑' }).waitFor();
    await page.screenshot({ path: path.join(out, 'hosts-add.png') });   // 截图含本机身份，只留在 artifacts/
    fs.writeFileSync(path.join(out, 'hosts-add.aria.txt'), await page.locator('body').ariaSnapshot());
  } finally {
    await browser.close();
  }
  const hosts = await web.request('/api/hosts');
  evidence.observed.hostsAfter = hosts.json.hosts.length;
} finally {
  await web.cleanup();                            // 只停自己启动的进程，删除沙箱
  fs.writeFileSync(path.join(out, 'hosts-add.json'), JSON.stringify(evidence, null, 2) + '\n');
}
console.log(JSON.stringify(evidence), out);
```

第一个参数是 `~/.ssh/config` 的初始内容。预置主机时传入 `tests/m1/helpers.mjs` 的 `managedBlock(alias, { ip, user })`。

## Evidence

- 脚本证据只保留在 `ssh-easy-link/artifacts/verify/`（已被 Git 忽略）。手工证据放 `ssh-easy-link/artifacts/verify/manual/<run-id>/`。
- 方式 A 的证明：退出码 `0`，报告 `status` 与全部 `results` 为 `PASS`。按 `feature` 与 `exeSha256` 标识入口和构建。方式 B 的证明：操作、可见结果、写入后读回的状态，三者都要有。
- 只按命令本轮打印的路径读报告。报告缺失时不要按时间挑旧文件。
- 未执行的入口记 `NOT_RUN`，并写出尝试的命令和未满足的前置条件。数据缺失导致流程失败时记 `FAIL`，原因写进该功能的 Gotchas。不要放宽用例让它通过。
- 脱敏：禁止把带令牌的地址、原始响应、密码、真实 IP、主机名、账号、域后缀、邮箱写进证据。有两处必然带真实身份。一是侧栏底部的 **这台电脑：** 行，每页都有，含主机名、IP 和账号。二是 CLI JSON 的 `Machine`、`User`、`Rows[].Detail`、密钥注释 `ssh-link-<主机名>` 和备份路径。截图和 ARIA 快照因此只能在 `artifacts/` 里留存。对外只抄退出码、行状态和计数。
- `.\run.cmd gate.precommit` 会扫描暂存区新增行里的本机身份。提交本目录或证据摘要前先跑它。
- 两段式命令的“只出计划”要用文件对比证明：预览前后配置、`known_hosts`、备份目录的字节与权限不变（`tests/m4/elevation.test.mjs`、`tests/m1/cli-compat.test.mjs` 是范例）。
- 区分替身、沙箱实例和真机。e2e 的假引擎、M1–M5 的假平台执行器、lab 的回环 ssh2 服务端都证明不了跨机通过。系统唤起（浏览器、终端、资源管理器、提权）必须有一次清空对应 `SSH_EASY_LINK_FAKE_*` 的真实调用。

## Cleanup

- 方式 A：脚本自己清理。报告里 `browserClosed` 和 `cleanup` 为 `PASS` 表示浏览器已关、子进程已退出、临时目录已删；`verification.mjs` 随后删除 `dist/check-XXXXXX/`。中断时只处理能确认属于本轮的进程和目录。
- 方式 B：关闭全部页面，等 65 秒让实例空闲退出。实例退出时自己删除 `owner.json`，`trial.mjs` 随之返回。也可在启动它的终端按 Ctrl+C，`trial.mjs` 会结束子进程，这时 `owner.json` 可能残留。之后确认 `Get-Process -Id $owner.pid` 报不存在，再删除 `$sandbox`。
- 方式 C：每条命令自行退出。结束后删除 `$sandbox`。
- 禁止按进程名批量终止。只停自己启动的 PID。清理实例和临时状态，不删证据。

## Helpers

- [实例检查脚本](../../../ssh-easy-link/scripts/verify-instance.mjs) 是 Doctor 与 `hosts-add` 的参考实现，复用 [withLab](../../../ssh-easy-link/tests/lab/lab.mjs)。
- [tests/m2/helpers.mjs](../../../ssh-easy-link/tests/m2/helpers.mjs) 导出 `startSandboxWeb(configText, extraEnv)`，返回 `{ box, env, proc, url, origin, port, token, request, cleanup }`。`proc.stop()` 只结束自己启动的子进程。
- [tests/m1/helpers.mjs](../../../ssh-easy-link/tests/m1/helpers.mjs) 导出 `sandbox()`、`run()`、`runAsync()`、`planRows()`、`firstFail()`、`makeKey()`、`fingerprintOf()`、`managedBlock()`、`icacls()`、`SSH`、`SSH_KEYGEN`、`SSH_KEYSCAN`。`run()` 会在程序比 Go 源码旧时拒绝运行。
- 排查构建：`node ssh-easy-link/scripts/build.mjs --if-needed`。预览动作命令：`.\run.cmd -n <动作>`。
- `.\run.cmd prod.web` 是个人试用入口，使用真实 `~/.ssh` 和数据目录。只在用户明确要求打开个人试用网页时运行，隔离验收不用它。
- 在 PowerShell 里显式调用 `npm.cmd`。部分版本的 `npm.ps1` 会丢失参数分隔符 `--`。
- 只用 `C:\Windows\System32\OpenSSH\ssh.exe`。探测本机 `sshd` 口令或 `askpass` 通道只用不存在的账号，如 `sel_nonexistent_probe_user`。
- 测试 `POST /api/hosts/<alias>/terminal` 时设置 `SSH_EASY_LINK_TERMINAL_HIDE=1`。对未隐藏的 `CREATE_NEW_CONSOLE` 启动器不要用 `Start-Process -Wait`，以免阻塞父作业。无头验证只用 `chromium_headless_shell`。
- 引导命令类验证：从生产接口取出实际字符串，交给目标解释器 `powershell.exe` 或 `sh` 执行。不要在测试里手抄脚本副本。
- CLI 契约全文见 [ssh-easy-link/SKILL.md](../../../ssh-easy-link/SKILL.md)，引擎不变量见 [docs/agents/engine-invariants.md](../../../docs/agents/engine-invariants.md)。
