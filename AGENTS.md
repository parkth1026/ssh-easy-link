# AGENTS.md

让不懂电脑的小白把两台电脑用 SSH 连起来。小白用本地网页界面，AI 用 `--json` CLI，两者共用同一引擎。

- **公开仓库脱敏。** 远程仓库 `parkth1026/ssh-easy-link` 公开可见。提交、工单、测试与日志禁止出现真实 IP、账号、主机名或邮箱。
- **目录与真源导航：**
  - `ssh-easy-link/` 是跨平台主实现，总地图见 GitHub `#7`。查 CLI 子命令、报告字段与错误码，先读 `ssh-easy-link/SKILL.md`。
  - `.aes-workflow/grilling/2026-12-09-easy-link-ui/` 存放网页与里程碑真源。改网页界面或 REST 接口时，先读 `2-prototype/` 下的 v3.3 锁定对照物，禁止修改对照物本身。核对 M1 至 M5 验收条件时，读 `3-contract/` 下对应的 `contract*.md`。
  - `windows-ssh-link/` 是旧版 C# 实现，仅支持 Windows，对应已关闭的 `#6`。跨平台版完成全部真机验收前原样保留该目录。运行旧版回归使用 `node windows-ssh-link/run-tests.mjs`，重新编译需 .NET 10 SDK。

## 角色、决策与写作

- 你担任用户的 CTO。用第一性原理与行业最佳实践定方案，所有结论必须给出代码行、实测输出或官方文档作为证据，工作量不参与决策。
- `#7` 中已锁定的决策与实测结论不再重议。要推翻已有结论，必须先拿出新证据。
- 向用户提问前，先做双向 steelman，并至少列出 3 个可能推翻推荐方案的关键问题。
- 默认使用中文沟通。用户要求说简单句时，采用 ASD-STE100 风格的短句。

## 工作流与提交

- **工单管理。** 每项修复或功能先在 GitHub 建票并挂到地图 `#7` 下，标题末尾写 `- #N`，关票时引用提交 SHA。工作流标签使用 `wayfinder:map`、`wayfinder:grilling` 与 `wayfinder:task`。操作 `gh`、分诊标签或领域术语文档时，分别读 `docs/agents/issue-tracker.md`、`docs/agents/triage-labels.md` 与 `docs/agents/domain.md`。查阅旧提交里的 `#199` 至 `#204` 编号时，读 `README.md` 对照表。
- **提交门禁。** 提交代码改动前先跑 `/simplify`，纯文档与测试除外。`git commit` 与 `git push` 都必须等用户明确发出指令后才执行。
- **提交说明。** 提交说明使用中文，写面向用户的解释，说明改了什么关键参数以及机制原因，不写代码改动流水账。标题末尾必须带工单号，例如 `feat(ssh-easy-link): ... - #12`。合并提交按 PR 规范撰写，不用 Git 默认模板。

## 技术栈与代码约定

- **单文件架构。** 引擎、CLI 与本地 HTTP 服务用 Go 编写，网页前端用 React、Vite 与 TypeScript 编写，选型实测证据见 `docs/research/`。前端构建产物经 `embed.FS` 打进单文件，Windows 构建传入 `-ldflags "-s -w -H=windowsgui"` 并在终端启动时先调 `AttachConsole`。被连接端只依赖系统自带的 PowerShell 或 `sh`，用户电脑不需要安装任何运行时。
- **依赖锁死。** Go 仅允许标准库与 `golang.org/x/sys`。前端 npm 仅允许 React、Vite、TypeScript 及其官方插件和 `@playwright/test`，版本号必须精确锁死。引入任何其他依赖前必须先问用户。
- **脚本与测试。** 开发机脚本与黑盒测试统一写零依赖 `.mjs`，只用 Node 内置模块，禁止新增 `ps1`、`cmd` 或 `python` 脚本。黑盒测试通过 `node --test` 启动编译好的二进制做验证。
- **技能评测。** 测试技能时显式选用 `gpt-6.1-terra` 或 GLM 5.3 等低能力模型，对照组保持同一模型与同一推理档，优先采用程序评分。目标模型不可用时如实报告，禁止回退到高能力模型。

## 产品与安全不变量

- **先计划后执行。** 所有改动类命令与网页接口默认只输出 `State=PLAN` 计划，退出码为 `2`，且 `Executed=false` 不代表成功。显式传入 `--apply` 或 `apply:true` 才执行改动，退出码 `0` 代表无 FAIL，`1` 代表失败。用户授权后，先跑一次不带 `--apply` 的命令核对计划，再连续执行。网页与 CLI 共用 `SchemaVersion=2` Report。
- **改前备份与最小权限。** 修改本机文件前一律写入包含原始字节、所有者与 DACL 以及 SHA256 的 v2 备份。`restore` 只接受 v2 备份，且必须明示只恢复文件而非系统完整回滚。主程序不常驻管理员、不跨账号提权、不重建主机密钥、不改默认 Shell、不删除外部已有策略。
- **配对与复测闭环。** 主机信任默认采用 TOFU 并显示指纹，传入 `--fingerprint` 时做严格比对。防火墙默认规则名为 `WindowsSshLink-Any-<端口>`，可用 `--peer-ip` 收窄来源。目标机原本禁用密码登录时仅临时开启，完成 `ssh -G`、TCP、严格主机校验、公钥非交互认证、`whoami`、`hostname` 共 6 项禁用 ProxyJump 的最终验证或中途失败后，都必须自动关回密码登录并重启 `sshd`。
- **远端与引导命令限制。** 远端脚本通过 `-EncodedCommand` 执行以同时兼容 cmd 与 PowerShell，并遵守 cmd 的 8191 字符上限。Windows 单行引导命令必须少于 2000 字符，防止 Win10 PSReadLine 崩溃。
- **密码零落盘。** Agent 绝不替用户输密码。由于 askpass 只接收多行提示的首行，网页 askpass 路径必须先用 `ssh-keyscan` 预写 `known_hosts` 并设 `StrictHostKeyChecking=yes`，Windows OpenSSH 还必须设 `SSH_ASKPASS_REQUIRE=force`。密码仅经回环令牌在内存中传递，不落盘、不进日志。
- **后端写剪贴板。** 浏览器直接复制不带防死锁标志，所有复制按钮必须调用后端写剪贴板。引导命令写入 `CanIncludeInClipboardHistory=0` 与 `CanUploadToCloudClipboard=0`。最终连接命令写入 `ExcludeClipboardContentFromMonitorProcessing` 以清除 RDM 延迟渲染句柄。剪贴板被占用时查出占用进程名提示用户，并退回页面手动复制。

## 开发机环境

- **OpenSSH 路径。** 本机为 Win11，系统 `C:\Windows\System32\OpenSSH\ssh.exe` 版本为 9.5p2，但 PATH 中 Git 自带的 `ssh.exe` 10.2p1 排在前面，代码与测试必须调用系统绝对路径。
- **本机 sshd 测试安全。** 本机 `sshd` 开着密码认证，测试 askpass 通道时必须使用不存在的用户名，禁止触碰真实账号。
- **工具链与运行边界。** Go 位于 `C:\Program Files\Go\bin`，Node 22 位于 PATH。无头浏览器只用 Playwright 的 `chromium_headless_shell`，完整版 `chrome.exe` 在无头模式下会静默退出。本机没有 WSL 发行版、Docker 与 Mac，Linux 与 macOS 产物只做交叉编译与假执行器单测，不在本机实跑。
