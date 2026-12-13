---
name: verify-ssh-easy-link
description: "驱动并验证 ssh-easy-link 单文件程序（本地回环网页界面、--json CLI 与 Windows 桌面唤起边界）。在修改引擎、配对工作台、本机被连管理、备份恢复或系统调用边界后，用于按真实用户路径采集可审计证据。"
---

# Verify ssh-easy-link

先在[功能地图](features/README.md)选择用户入口。首次接手用 `.\run.cmd verify.instance` 从空列表刷新并打开配对页。要证明退出后仍能免密登录，用 `.\run.cmd verify.ssh`。两条命令均从仓库根目录运行。

## Launch

在仓库根目录用 PowerShell 执行。准备 Windows x64、Git、Node.js 22.13 或更高的 22.x 版本、npm 和 Go 1.27.4。确认 `C:\Windows\System32\OpenSSH` 下有 `ssh.exe`、`ssh-keygen.exe` 和 `ssh-keyscan.exe`。仅在缺少依赖或 Playwright 的 Chromium Headless Shell (无头浏览器) 时执行对应安装命令。不要在其他测试使用同一份依赖时运行 `npm ci`。

```powershell
npm --prefix ssh-easy-link ci --ignore-scripts --no-audit --no-fund
npm --prefix ssh-easy-link exec -- playwright install chromium --only-shell
```

运行下方整段命令。脚本构建程序，用独立用户目录、空数据目录、动态回环端口和新浏览器上下文依次执行 Doctor、Drive 和 Cleanup。无需本机 `sshd`。不要启动或复用个人实例。每轮使用独立程序目录。构建锁保护共用的内嵌网页。

```powershell
$report = $path = $null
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

## Doctor

异常时先检查本轮报告的 `results`。脚本在打开浏览器前对同一实例做只读检查。

1. `process` 和 `owner` 核对进程存活、可执行文件路径与 SHA-256 摘要。`owner.json` 的端口和令牌必须与本轮内存值一致。
2. `instance` 和 `unauthorized` 检查 `GET /api/instance`。带 `X-Token` 返回 200、`ready=true` 和本轮地址、端口。缺少令牌返回 403 和 `BAD_TOKEN`。
3. `hostsBefore` 检查 `GET /api/hosts` 返回 200 且 `hosts=[]`。任一步失败就停止驱动。

## Drive

### 从空列表打开配对卡片

Playwright 按角色和名称定位控件。脚本执行以下步骤。

1. 确认标题 **还没有连好的电脑** 可见。点击 **连一台新电脑**，确认同名标题出现。
2. 在 **在这台电脑填写对方信息** 卡片中，确认 **对方地址** 和 **对方登录账号** 为空且可编辑。确认 **先填对方地址与账号** 按钮禁用。
3. 确认浏览器未请求 `/api/pair/link`。再读 `GET /api/hosts`，确认记录仍为零。

按[功能地图](features/README.md)逐项验证其他入口，包括[主机列表](features/hosts.md)、[别人连我](features/inbound.md)、[配对](features/pairing.md)和[备份恢复](features/backups.md)。

### 配对快测

只用虚构账号。浏览器配对只用内存中的一次性合成标记。禁止使用真实账号或密码，禁止代输密码、截图或开启 Playwright trace (跟踪记录)。

运行 `.\run.cmd verify.ssh`。脚本构建 Windows 程序并串行执行三项快测。无需本机 `sshd`。

| 单项复跑 | 通过条件 |
| --- | --- |
| `npm --prefix ssh-easy-link run test:ssh` | 系统 OpenSSH 客户端与内存中的 ssh2 服务端完成配对 |
| `npm --prefix ssh-easy-link run test:journey` | 浏览器完成配对，退出程序后系统客户端能按别名重连 |
| `npm --prefix ssh-easy-link run test:faults` | 注入故障后，失败状态和清理结果符合预期 |

按本轮输出的 `artifacts/verify/<UUID>.json` 在 `ssh-easy-link/` 下读取报告。检查 `results` 中的构建和所选套件。失败或漏跑所选套件时退出码非零。单项复跑时其余套件为 `NOT_RUN`。服务端在回环地址模拟 Linux 响应。快测不覆盖桌面唤起、M1 至 M5 或真实远端系统。

### Windows 发布回归

确认本机 `sshd` 在回环端口 22 提供 Ed25519 主机密钥。运行 `.\run.cmd verify.release`。依次执行 `npm test`（Go、M1 至 M5，含 60 秒空闲退出）、`npm run test:e2e`（Playwright）、正式程序的启动与刷新和 `npm run verify`。任一步失败即停止。以整条命令的退出码判定结果。在 `ssh-easy-link/artifacts/verify/` 按命令输出的 UUID 查看本轮 `release-<UUID>.md`、`.json` 和同名子目录。先看失败阶段、退出码和检查项，再查子报告。后续阶段显示 `NOT_RUN`。工作区有改动时，Git tree 只标识已提交的版本。虚拟机和跨机连接需另行验证。

在 PowerShell 里显式调用 `npm.cmd`。部分版本的 `npm.ps1` 会丢失参数分隔符 `--`。只复跑单项时，用 `npm.cmd --prefix ssh-easy-link run test:e2e -- --trace off --retries 0 --grep "AC-001 I7" e2e/m4/inbound.spec.mjs`。参数只传给 Playwright。发布验收始终执行完整计划。

## Evidence

- 实例验证要求退出码为 `0`，报告 `status` 和全部 `results` 均为 `PASS`。按 `feature=hosts-add` 和 `exeSha256` 识别入口和构建。检查 `observed` 中的两次鉴权状态分别为 200 和 403，`hostsBefore`、`pairRequests`、`hostsAfter` 均为 0。记录本轮路径、退出码和失败步骤。报告缺失时禁止按时间选旧文件。未执行项标为 `NOT_RUN`。
- 按功能入口记录操作、可见结果和写入后读回的状态。区分测试替身、隔离实例与真机。禁止用测试替身证明跨机通过。
- 只在 `ssh-easy-link/artifacts/verify/` 保留脱敏证据。禁止输出带令牌的网址、原始响应、密码、真实 IP、主机名、账号、域后缀或邮箱。日志和截图不得含敏感信息。

## Cleanup

检查 `browserClosed` 和 `cleanup`。脚本关闭浏览器，确认子进程退出、临时目录消失，再写入报告。Launch 中的命令在清理后读回报告。若中断，只处理能确认属于本轮的进程和临时目录。禁止按进程名批量终止。保留报告。

## Helpers

- [实例检查脚本](../../../ssh-easy-link/scripts/verify-instance.mjs)复用 [withLab](../../../ssh-easy-link/tests/lab/lab.mjs)。它在本机额外创建内存 SSH 测试端，隔离配置、密钥、剪贴板、终端和浏览器唤起。打开卡片不会自动完成配对。真实远端还要核验引导、权限和服务策略。
- 排查构建失败时运行 `node ssh-easy-link/scripts/build.mjs --if-needed`。需要回归 M1 至 M5 时，按发布回归的条件准备本机 `sshd`，再运行 `npm --prefix ssh-easy-link run test:fast`。这条命令跳过 60 秒等待。
- 只有用户明确要求打开个人试用网页时才运行 `node ssh-easy-link/scripts/trial.mjs --hold`。它可能替换旧的试用进程。隔离验收不使用这个入口。
- 验证 [CLI (命令行接口)](../../../ssh-easy-link/SKILL.md) 时，在隔离环境用 `--json` 预览改动。省略 `--apply`，确认退出码 `2`、`Executed=false`，核对 `Rows` 中全部 `State="PLAN"` 行和 `Meta.needsAdmin`。获授权后加 `--apply`，确认退出码 `0`，读回改动及适用的 v2 备份。
- Windows 只用 `C:\Windows\System32\OpenSSH\ssh.exe`。测试本机 `sshd` 口令或 `askpass` 通道只用不存在的账号，如 `sel_nonexistent_probe_user`。
- 测试 `POST /api/hosts/<alias>/terminal` 时设置 `SSH_EASY_LINK_TERMINAL_HIDE=1`。对未隐藏的 `CREATE_NEW_CONSOLE` 启动器禁止使用 `Start-Process -Wait`，以免阻塞父作业。无头验证只用 `chromium_headless_shell`。
- 验证系统唤起时，显式将对应 `SSH_EASY_LINK_FAKE_*` 设为空字符串，至少执行一次真实调用。验证引导命令时，提取实际输出，交给目标解释器 `powershell.exe` 或 `sh` 执行。
