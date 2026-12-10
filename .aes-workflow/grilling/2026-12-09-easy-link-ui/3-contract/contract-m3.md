# Goal Contract: ssh-easy-link M3 —— 配对工作台（连一台新电脑）

- Status: Blocked
- Target: `ssh-easy-link/`（引擎配对能力 + 网页 P 场景）
- Updated: 2026-12-10
- 里程碑家族：M1 `contract.md` → `contract-m2.md` → 本文件 M3 → `contract-m4.md` → `contract-m5.md`

## 原始请求

> G:/GIT/AI_WorkFlow/ssh-easy-link/HANDOFF.md 基于 这个 handoff 开始继续

> 你要发挥好你的 美学，按照行业最佳实践

## 目标

小白在一屏工作台里把这台电脑和对方电脑连好：看得懂往哪个方向连、在哪台电脑操作、抄回什么；密码只在页面输一次且绝不外泄；失败时知道下一步、对方电脑不留半截改动。

## 范围

做：
- 配对工作台全部场景：`P1`、`P1l`、`P1m`、`P2`、`P3`、`P4a`、`P4b`、`P4c`、`P4d`、`P5`、`P6`（见 `../2-prototype/mock.html`）。
- 引导命令生成：Windows 双壳单行命令回显局域网 IPv4 与账号；Linux `sudo sh -c`；macOS 图文指引。
- 填地址后自动探测与轮询、askpass 网页密码路径、配对执行与取消、完成页写剪贴板。
- 剪贴板被其他程序占用时报出占用程序名并退回手动复制（#7 要求，第 10 轮裁决）。
- 接口：`api-mock.md` 第 4、5、6 节。

不做：
- 「别人连我」「备份与恢复」两区与提权（M4）；Linux / macOS 发起端适配（M5）。
- 网页里的 HTTP 短命令下载模式（只留在 CLI）。

## 强约束

- 确认版对照物不得修改：`../2-prototype/mock.html`、`behavior.md`、`api-mock.md`、`example-run.md`、`diagram.html`。
- 界面复刻精度 = 状态级（同 M2）。
- E2E 三件套（第 12 轮加「spec 先行」）：`ssh-easy-link/e2e/m3/` 下的 spec 必须先根据 `mock.html` 写好并**单独提交**，之后才写产品实现；spec 提交后不可修改（执行 Agent 改的是产品不是尺子）；连续三次通过才算过，flaky 隔离上报；不许用 sleep、retry、skip、放宽断言、换更脆选择器消红。
- 密码只出现在 `/api/pair/link` 与 `/api/hosts/{alias}/repair`（`apply:true`）请求体里；经 `127.0.0.1` + 令牌 → askpass → `ssh`，只在内存；任何响应、Report、日志、备份、临时文件都不含它。
- askpass 前必须先用 `ssh-keyscan` 写好 `known_hosts` 并设 `StrictHostKeyChecking=yes`；Windows OpenSSH 设 `SSH_ASKPASS_REQUIRE=force`。端口不通时立即返回且不触发 askpass、不发送密码。
- Windows 引导命令：单行、少于 2000 字符（任意端口 1–65535）、零 `$`、`%`、`` ` ``、内嵌 `"`，在 cmd 与 PowerShell 下脚本文本逐字节相同。
- 剪贴板：`bootstrap` 带 `CanIncludeInClipboardHistory=0`、`CanUploadToCloudClipboard=0`，文本由引擎自填；`final` 带 `ExcludeClipboardContentFromMonitorProcessing`。
- 配对时临时开的密码登录，免密复测通过后关回并重启 sshd；任何失败都回滚对方电脑上的改动。
- 测试不读写开发机的真实系统剪贴板：引导命令、最终命令与「被占用」都经剪贴板适配器接口用假剪贴板模拟（第 12 轮裁决）；真实 `GetOpenClipboardWindow` 查占用进程交付后人工复核。
- 测试只用本机 sshd + 不存在的用户 + 一个专用标记密码；代理不能替真实用户输密码；不创建系统账号。真实成功路径交付后人工复核（第 9 轮裁决）。
- M1、M2 契约的全部强约束继续有效。

## 自主边界

不用问，直接定：
- 探测与轮询的实现、askpass 辅助程序与引擎之间的内部通信方式（满足只在内存、带令牌）。
- 引导命令为腾出长度对提示文字的精简措辞（意思不变）。
- 假适配器记录每一步的方式。

必须停下来问：
- 引导命令无法在 2000 字符内同时回显地址与账号。
- 任何会让密码离开内存的方案（写文件、环境变量落盘、日志）。
- 偏离 `mock.html` 的工作台结构、A/B 徽标对应或文案。

## 读什么

- `../2-prototype/mock.html`：P 场景。
- `../2-prototype/behavior.md`：第 18–24 行与「被改写的旧约束」。
- `../2-prototype/api-mock.md`：第 4、5、6 节与「已锁定的约定」。
- windows-ssh-link/src/SshLink/Bootstrap.cs：现行引导命令与 sshd 配置改写逻辑。
- spikes/2026-12-09-cross-platform/askpass/helper.mjs、spikes/2026-12-09-cross-platform/clipboard/ffi-clip.mjs：askpass 与剪贴板标志的可行性实测。
- `./contract.md`、`./contract-m2.md`：M1、M2 契约。

## 要落盘的东西

- D-01: `ssh-easy-link/` 下的配对引擎、askpass 辅助、P 场景页面。
- D-02: `ssh-easy-link/e2e/m3/`：`probe.spec.mjs`、`failure.spec.mjs`、`success.spec.mjs`、`clipboard-busy.spec.mjs`。
- D-03: `ssh-easy-link/tests/m3/`：`bootstrap.test.mjs`、`probe.test.mjs`、`secret.test.mjs`、`clipboard-busy.test.mjs`。

## 验收条件

- AC-001: 引导命令：Windows 命令对端口 1、22、2222、65535 均少于 2000 字符、单行、不含禁用字符，PowerShell 5.1 与 pwsh 的语法解析器零错误，脚本含回显局域网 IPv4 与账号的语句；Linux 脚本通过 `sh -n`；macOS 返回 `kind:"manual"`。错了会怎样：Win10 PSReadLine 崩溃，或对方电脑看不到要抄回的地址。
  - Verify: [A] `cd ssh-easy-link && node --test tests/m3/bootstrap.test.mjs` → 退出码 0
- AC-002: 自动探测：填完地址 0.5 秒内探测；未就绪每 1.5 秒轮询，`reason` 只取 `PORT_CLOSED`/`NOT_SSH`/`PASSWORD_DISABLED`；本机地址与非法地址返回 `INVALID_FIELD`；`detectedOs` 与所选不同时自动纠正；就绪后对方卡片自动收起为顶部绿条（`P2`），未就绪时中间桥显示流动箭头（`P3`）。错了会怎样：配对卡在等待，或填错地址没有提示。
  - Verify: [A] `cd ssh-easy-link && node --test tests/m3/probe.test.mjs && npx playwright test --config playwright.config.mjs e2e/m3/probe.spec.mjs` → 退出码 0
- AC-003: 密码安全边界：用标记密码对本机 sshd 的不存在用户发起配对，结果为 `Meta.retry:"password"`；端口不通时结果为 `PORT_CLOSED` 且 askpass 辅助从未被调用；全程之后扫描响应体、Report、日志、备份目录、临时目录，标记密码出现次数为 0。错了会怎样：密码泄露，这是最严重的失败。
  - Verify: [A] `cd ssh-easy-link && node --test tests/m3/secret.test.mjs` → 退出码 0
- AC-004: 失败与回滚：`P4a`（本机 IP / 重名 / 非法字符 / 非法端口原位标红）、`P4b`（明示「密码未发送」）、`P4c`（保留地址账号、清空密码并聚焦）、`P4d`（提示已回滚并可复制问题详情）；`P5` 可取消；配对进行中再提交返回 409 `BUSY`。错了会怎样：失败后不知道怎么办，对方电脑停在改了一半。
  - Verify: [A] `cd ssh-easy-link && npx playwright test --config playwright.config.mjs e2e/m3/failure.spec.mjs` → 连续三次退出码 0
- AC-005: 成功路径（假适配器）：`P5` 显示 4 项实时进度，`P6` 显示 4 项通过与 `ssh {别名}`；假剪贴板记录到带防 RDM 标志的 `ssh {别名}`；假适配器记录到「临时打开的密码登录已关回 + sshd 已重启」。错了会怎样：看起来配好了，但对方电脑密码登录一直开着。
  - Verify: [A] `cd ssh-easy-link && npx playwright test --config playwright.config.mjs e2e/m3/success.spec.mjs` → 连续三次退出码 0
- AC-006: 剪贴板被占用：假剪贴板模拟「被进程 X 占用」时，复制返回 `ok:false` 且消息含该进程名，页面显示可全选的命令框；真实占用进程的查找走 `GetOpenClipboardWindow`（人工复核）。错了会怎样：用户不知道该关掉哪个程序。
  - Verify: [A] `cd ssh-easy-link && node --test tests/m3/clipboard-busy.test.mjs && npx playwright test --config playwright.config.mjs e2e/m3/clipboard-busy.spec.mjs` → 退出码 0

## 挡着的事

- M2 尚未交付。解除条件：`contract-m2.md` 全部 AC 通过并合入 `main`。

## 残留风险

- 真实配对成功路径不做自动化（第 9 轮裁决） — 错了会怎样：真实放钥匙链路的问题只能靠真机人工复核发现。
- Windows 引导命令在 Win10 真机的 PSReadLine 与 GBK 控制台表现未实测 — 错了会怎样：Win10 上粘贴后崩溃。

## 交付后人工复核

- 两台真机用网页完成一次配对，`ssh {别名}` 免密成功，对方临时密码登录已关回 — 证据：D-01 构建产物与 P6 截图
- Win10 管理员 cmd 与 PowerShell 各粘贴一次引导命令，不崩溃、回显地址与账号 — 证据：D-01
- UU 远程与 RDM 同开时点复制，提示占用程序名 — 证据：D-01

## 访谈记录

见 `contract.md`（M1）「访谈记录」：本里程碑沿用第 8 轮（2 阶段拓扑工作台）与第 9–11 轮裁决（假适配器 + 人工复核成功路径、剪贴板占用按 #7 纳入）。

## 设计取舍

本次无需取舍：工作台结构、密码路径与引导命令形态已在对照物 v3.3 与第 3、8 轮裁决中定稿。

## 变更记录

- 2026-12-10：技术栈从 Bun 改为 Go（标准库 + `golang.org/x/sys`），网页前端用 React + Vite + TypeScript。用户批准。证据见 `docs/research/2026-12-10-tech-stack-comparison.md` 和 `docs/research/2026-12-10-stack-measurements.md`，决策记在 #7。本文件只改了技术栈措辞和验收命令；验收条件的内容、强约束、对照物、黄金数据都不变。测试仍是零依赖 `.mjs` 黑盒测试，改用 `node --test` 运行；测试开始前会先构建 Go 程序，再测这个程序。
