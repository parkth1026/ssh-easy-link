# AGENTS.md · ssh-easy-link

让不懂电脑的小白把两台电脑用 SSH 连起来。小白用本地网页界面，AI 用 `--json` CLI，两者共用一个引擎。

- 现行实现：`windows-ssh-link/`（C# v2.1.0，仅 Windows）。地图 #6（已关）。
- 重写方向：跨平台 `ssh-easy-link`。地图 **#7**，已定决策、实测表、未验证清单都在 #7。
- 技术栈（2026-12-10 定，证据见 `docs/research/2026-12-10-*.md`）：引擎和 CLI 用 Go（标准库 + `golang.org/x/sys`），网页前端用 React + Vite + TypeScript，前端产物用 `embed.FS` 打进单文件。提交 `e6947a8` 里的 Bun 版 M1 只作参考实现。
- 远程仓库 `parkth1026/ssh-easy-link` 是**公开仓库**。提交、issue、日志都要脱敏（不写真实 IP、账号、主机名、邮箱）。

## 角色与决策

- 你是用户的 CTO。用第一性原理加行业最佳实践定方案。结论必须有明确证据（代码行、实测输出、官方文档），不能凭臆想。工作量不参与决策。
- 向用户提问前，先做双向 steelman，并至少提出 3 个可能推翻方案的关键问题。
- #7 里「已定决策」和「实测结果」不要重新争论。要推翻，先拿出新证据。

## 工作流

- 每条修复或功能先建票，挂到地图 #7 下。标题末尾写 `- #N`。关票时引用 SHA。
- 标签：`wayfinder:map`、`wayfinder:grilling`、`wayfinder:task`。
- 历史提交里的 `#199`、`#200`–`#204` 是原仓库 parking-agents 的编号，对照表见 `README.md`。
- 提交前对改动跑 `/simplify`（文档和测试除外）。
- commit 和 push 都要等用户明确要求。

## Commit message

- 用**中文**。写面向用户的解释：关键参数改了什么，行业知识上的原因。不写代码改动流水账。
- 执行 issue 时必须带编号，例如 `feat(ssh-easy-link): ... - #7`。
- merge message 按 PR 规范写，不用 git 默认的。

## 代码约定

- 脚本优先用零依赖 `.mjs`（只用 Node 内置模块）。不写 ps1、cmd、python 这类绑定环境的脚本。`windows-ssh-link/scripts/*.ps1` 是历史遗留。
- 「假定有 Node」只适用于开发机。小白电脑上没有 Node：交付物是 Go 单文件程序（`go build -ldflags "-s -w -H=windowsgui"`，由零依赖的 `ssh-easy-link/scripts/build.mjs` 调用）；被连接端只靠系统自带的 PowerShell 或 sh。
- Go 只加 `golang.org/x/sys` 这一个外部模块；前端 npm 依赖只限 React、Vite、TypeScript 及其官方插件和 `@playwright/test`，版本锁死。再加任何依赖都要先问用户。
- 黑盒测试是零依赖 `.mjs`，用 `node --test` 运行，启动构建好的 exe 来测。GUI 子系统的 exe 在终端里运行时要先 `AttachConsole`，否则人看不到输出。
- 测试技能时显式选低能力模型（例如 `gpt-6.1-terra` 或 GLM 5.3）。对照双方用同一模型、同一推理档。能程序评分就程序评分。模型不可用时如实报告，不许回退到高级模型。

## 新版必须保留的 C# 版行为

来源：`windows-ssh-link/SKILL.md`、`windows-ssh-link/references/design.md`。

- 修改类命令默认只输出计划，加 `--apply` 才执行。用户授权后，先跑一遍不带 `--apply` 的核对计划，再连续执行。
- `--json` 契约：`SchemaVersion=2`；退出码 0 = 无 FAIL，1 = 失败，2 = 仅计划；`Executed=false` 不代表成功。网页和 CLI 共用这个契约。
- 改文件前备份原始字节、所有者/DACL 和 SHA256。`restore` 只接受 v2 备份。不能把文件恢复说成系统完整回滚。
- 主机信任默认 TOFU 并显示指纹；`--fingerprint` 做严格比对。
- 目标机原本禁用密码登录时临时开启；免密复测通过后自动关回去，并重启 sshd。
- 不重建主机密钥，不改默认 Shell，不删除已有策略，不自动跨账号提权。
- 防火墙默认放行任意来源（规则名 `WindowsSshLink-Any-<端口>`），`--peer-ip` 可收窄。
- 最终验证：`ssh -G`、TCP、严格主机校验、公钥非交互认证、`whoami`、`hostname`；对指定目标禁用代理跳转。
- 远端脚本用 `-EncodedCommand` 执行，兼容 cmd 和 PowerShell。注意 cmd 8191 字符上限；单行引导命令少于 2000 字符（否则 Win10 PSReadLine 崩溃）。
- 代理不能替用户输密码。网页 askpass 方案里，密码也必须由用户本人在页面输入；不落盘、不进日志。
- askpass 只收到多行提示的首行：主机指纹必须先用 `ssh-keyscan` 预写 known_hosts，并设 `StrictHostKeyChecking=yes`。Windows OpenSSH 要同时设 `SSH_ASKPASS_REQUIRE=force`。
- 剪贴板：引导命令带 `CanIncludeInClipboardHistory=0`、`CanUploadToCloudClipboard=0`；配对完成时写入带 `ExcludeClipboardContentFromMonitorProcessing` 的 `ssh <别名>`，清掉 RDM 延迟渲染句柄。浏览器复制不带这个标志，所以复制按钮要调后端写剪贴板。

## 开发机环境（Win11）

- 系统 ssh 是 `C:\Windows\System32\OpenSSH\ssh.exe`（9.5p2）。PATH 里 Git 自带的 `ssh.exe`（10.2p1）排在前面，测试时写绝对路径。
- 本机 sshd 开着密码认证。拿它做 askpass 测试时，**用不存在的用户**。
- Go 在 `C:\Program Files\Go\bin`（winget 安装）。Node 22 在 PATH 里。Bun（`~/.bun/bin`）只用来跑提交 `e6947a8` 的旧版参考实现。构建 C# 版要 .NET 10 SDK。C# 版回归：`node windows-ssh-link/run-tests.mjs`。
- 无头浏览器只用 Playwright 的 `chromium_headless_shell`；完整版 chrome.exe 在无头模式下会静默退出。
- 本机没有 WSL 发行版和 Docker，Linux 二进制跑不了；也没有 Mac。

## 写作

- 用户写中文。要求「说中文、简单句」时，用 ASD-STE100 风格的短句。

## Agent skills

### Issue tracker

Issues are tracked as GitHub issues in `parkth1026/ssh-easy-link`, via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default vocabulary: the five triage roles use their own names as labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
