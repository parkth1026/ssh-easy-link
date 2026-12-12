# AGENTS.md

让不懂电脑的小白把两台电脑用 SSH 连起来。小白用本地网页界面，AI 用 `--json` CLI，两者共用同一引擎。

- **公开仓库脱敏。** 远程仓库 `parkth1026/ssh-easy-link` 公开可见。提交、工单、测试与日志禁止出现真实 IP、账号、主机名、域后缀或邮箱。
- **密码零落盘。** Agent 绝不替用户输密码。测本机 `sshd` 口令或 `askpass` 通道时只用不存在的用户名（如 `sel_nonexistent_probe_user`），严禁触碰真实账号。

## 目录与按需导航指针

- **唯一主实现：** `ssh-easy-link/`（总地图见 GitHub `#7`；旧版 C# 目录 `windows-ssh-link/` 已随 `#18` 退役）。
  - 查 CLI 子命令、报告字段与错误码，读 `ssh-easy-link/SKILL.md`。
  - 启动服务、驱动真机/沙箱验证或排查桌面进程挂起，读 `.agents/skills/verify-ssh-easy-link/SKILL.md`。
  - 改配对协议、引导命令、异构 OpenSSH 兼容、`askpass`、剪贴板、备份或桌面唤起（`internal/engine/`、`internal/web/`），读 `docs/agents/engine-invariants.md`。
  - **Go 引擎非直观文件速查：** 终端 `AttachConsole` 在 `cmd/ssh-easy-link/console_windows.go`；浏览器/文件夹/独立终端唤起在 `internal/engine/desktop_windows.go` 与 `desktop_other.go`；剪贴板在 `clipboard_*.go`；客户端与服务端配置解析分别在 `sshconfig.go` 与 `sshdconfig.go`；工具寻址与 TCP 探活在 `network.go`，Windows 服务/防火墙/账号在 `winhost.go` 与 `native_windows.go`。
- **网页对照物与里程碑契约：** `.aes-workflow/grilling/2026-12-09-easy-link-ui/`。改网页界面或 REST 接口前先读 `2-prototype/` 下的 v3.3 锁定对照物（严禁修改对照物本身）；核对 M1–M5 验收条件读 `3-contract/contract*.md`。
- **代码审查与工单操作：** 审查 diff 语义质量读 `CODING_STANDARDS.md`。操作 `gh`、分诊标签或领域术语分别读 `docs/agents/issue-tracker.md`、`docs/agents/triage-labels.md` 与 `docs/agents/domain.md`；查历史 `#199`–`#204` 编号读 `README.md`。

## 角色、工作流与提交门禁

- **CTO 决策准则。** 用第一性原理与行业最佳实践定方案，所有结论必须给出代码行、实测输出或官方文档作为证据，工作量不参与决策。`#7` 已锁定的决策无新证据不重议。向用户提问前先做双向 steelman，并至少列出 3 个可能推翻推荐方案的关键问题。
- **工单与提交规范。** 每项修复或功能先在 GitHub 建票并挂到 `#7` 下（标签 `wayfinder:task`），提交说明用中文写面向用户的关键参数与机制解释（不写代码流水账），标题末尾带 `- #N`，关票时引用提交 SHA。**`git commit` 与 `git push` 都必须等用户明确发出指令后才执行。**
- **可执行护栏表（`ssh-easy-link/scripts/guardrails.mjs`，已嵌入 `build.mjs` 自动激活的 `.githooks/pre-commit`）：**

| 规则 ID | 强制不变量 | 执行层 |
| --- | --- | --- |
| `R1_NO_PROTOTYPE_LITERALS_IN_PROD` | 生产前端与 Go 代码禁止硬编码 `192.168.*` 或原型假主机名/账号 | 编译期 + 提交期 |
| `R2_NO_EXPLORER_URL_LAUNCH` | Windows 网页与目录唤起统一调 `ShellExecuteW`，禁止 `explorer.exe` 截断 `=` / `,` | 编译期 + 提交期 |
| `R3_BOOTSTRAP_ROUTE_AND_BRIDGE_FILTER` | 双平台引导脚本内核路由优先、过滤仅主机虚拟网桥，且测试提取真实输出实跑 | 编译期 + 提交期 |
| `R4_HETEROGENEOUS_SSH_COMPAT` | 保留 `fallbackScanHostKeysViaSSH` 后量子 KEX 回退与 `whoamiMatchesUser` 归一化 | 编译期 + 提交期 |
| `R5_DEPENDENCY_AND_SCRIPT_LOCK` | Go 仅限标准库 + `x/sys`、npm 精确锁版、零非 `.mjs` 脚本、锁定 v3.3 对照物与旧目录禁回流 | 编译期 + 提交期 |
| `R6_PUBLIC_REPO_SANITIZATION` | 基于本机运行时主机名/域/内网网段动态扫描全仓与暂存区 diff，零硬编码秘密防泄漏 | 编译期 + 提交期 |
| `R7_WINDOWS_CONSOLE_TTY_ATTACH` | Windows 独立终端直调 `CreateProcessW` 且禁置 `STARTF_USESTDHANDLES`，保障交互 TTY | 编译期 + 提交期 |
| `R8_FAKE_SEAM_UNMOCKED_PARITY` | 每个生产 `SSH_EASY_LINK_FAKE_*` 开关必须配对至少一条显式置空（`""`）的真实系统边界测试 | 编译期 + 提交期 |

## 技术栈与开发机正向约定

- **单文件与锁死依赖。** Go（标准库 + `golang.org/x/sys`）+ React/Vite/TypeScript（`embed.FS` 内嵌，Windows `-ldflags "-s -w -H=windowsgui"`），被连接端仅依赖系统自带 PowerShell 或 `sh`。引入任何新依赖前必须先问用户。技能评测显式选用 `gpt-6.1-terra` 或 GLM 5.3 等低能力模型同档对照，不可用时如实报告，禁止回退高能力模型。
- **本机工具链与命令（Win11）。** 系统 OpenSSH 为 `C:\Windows\System32\OpenSSH\ssh.exe`（9.5p2，必须用系统绝对路径避开 PATH 前置的 Git `ssh.exe` 10.2p1）；Go 位于 `C:\Program Files\Go\bin`，Node 22 在 PATH；无头浏览器只用 Playwright `chromium_headless_shell`。本机无 WSL/Docker/Mac，Linux 与 macOS 产物做交叉编译与假执行器单测。
  - 日常快测：`npm --prefix ssh-easy-link run test:fast`（串联 `test-go.mjs` + 跳过 60 秒等待的 M1–M5 黑盒套件）；提交代码前附加 `node ssh-easy-link/scripts/guardrails.mjs --pre-commit`。
  - 配对快测用 `npm --prefix ssh-easy-link run verify`，无需本机 `sshd`。Windows 发布回归用 `npm --prefix ssh-easy-link run verify:release`，需本机 `sshd` 在回环端口 22 提供 Ed25519 主机密钥。两者均不验证虚拟机。
  - 真机试用热刷新：`node ssh-easy-link/scripts/trial.mjs`（后台守护任务加 `--hold`，自动增量构建并仅替换同路径和同数据目录的空闲试用进程）。
  - `pwsh` 执行内联 Node 统一用 `@' ... '@ | node` 管道；全仓检索统一用 `git grep`。
本仓库标准操作：`./run` 发现，`./run <id> -n` 预览，`./run <id>` 执行，`--json` 机器可读。
（Windows：cmd 与 PowerShell 均可用 `.\run.cmd`，cmd 允许搜索当前目录时也可用 `run`；POSIX 用 `./run`。）
