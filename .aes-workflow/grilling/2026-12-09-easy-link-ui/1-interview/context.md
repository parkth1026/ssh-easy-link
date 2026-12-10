# 上下文快照: 2026-12-09-easy-link-ui

**说明**：1-interview 阶段没有单独进行。本文件在 3-contract 阶段（2026-12-10）补写，只聚合已经存在的事实来源与裁决，不新增需求；逐轮问答原文在 `rounds.jsonl`。这一点同时记入契约「残留风险」。

## 原始请求

> G:/GIT/AI_WorkFlow/ssh-easy-link/HANDOFF.md 基于 这个 handoff 开始继续

> 还有一个点 我需要管理 本机存在的 ssh 还有 修改本机允许的一些设置能力， 比如 修改ssh 名字之类 。 还有 连接测试等 。 所有管理能力都要包含 。你自主设计

> 你要发挥好你的 美学，按照行业最佳实践

## 目标一句话

把 C# 版 `windows-ssh-link` 重写为跨平台 `ssh-easy-link`：小白用本地网页、AI 用 `--json` CLI，两者共用一个引擎，覆盖配对与全部本机/远端 SSH 管理能力。

## 事实来源

| 来源 | 内容 | 位置 |
| --- | --- | --- |
| HANDOFF（已搬入 AGENTS.md 与 #7） | 已定决策、开发机环境、C# 版必须保留的行为 | `AGENTS.md`；GitHub issue #7 |
| #7 可行性实测（2026-12-09） | Bun GUI 子系统单文件、交叉编译、`bun:ffi` 剪贴板标志、askpass 需 `SSH_ASKPASS_REQUIRE=force` 且只收首行提示 | issue #7 正文；`spikes/2026-12-09-cross-platform/` |
| #7 未验证清单 | Win10 SmartScreen、RDM 剪贴板死锁、Linux/macOS 实跑、拉起 `ssh.exe` 是否闪黑窗、多远程工具抢剪贴板 | issue #7 正文 |
| 中文别名实测 | Win11 上 OpenSSH 8.1/9.5/10.2 能解析中文 `Host`；拦住中文的是 C# 别名正则 | `facts/chinese-alias.md` |
| C# 版源码与测试 | 行为源头 | `windows-ssh-link/src/SshLink/`、`windows-ssh-link/tests/SshLink.Tests/Program.cs` |
| 引导命令长度 | 现行 C# 剪贴板引导命令约 1974 字符，上限 2000（测试断言） | `windows-ssh-link/src/SshLink/Bootstrap.cs:255`、`windows-ssh-link/tests/SshLink.Tests/Program.cs:140` |
| 对照物确认版 v3.3 | 界面、行为、报文、示例、架构 | `../2-prototype/` |

## 已定裁决（摘要，详见 rounds.jsonl）

- 第 1–4 轮：A+B 拼合（后被第 8 轮改为 2 阶段工作台）；全部管理能力进网页；网页 askpass 改写 AC-7（CLI 保持原 AC-7）；关标签页 60 秒后退出；Mac 第 2 步图文指引；允许中文别名默认英文；网页只用剪贴板模式。
- 第 5–8 轮：Claude 风格视觉、独立卡片、陶土主按钮、打包思源宋体子集；只做全屏与半屏分屏；列表自动快速检查；v3.3 定稿。
- 第 9–13 轮（契约）：拆 5 个里程碑；界面状态级精度；配对成功路径与真机项交付后人工复核；C# 版现场差分为兼容尺子；`@playwright/test` 开发依赖；剪贴板占用按 #7 纳入；收敛修正 4 条；M1 定稿。

## 四分类

| 类别 | 条目 |
| --- | --- |
| 用户已定 | 见上「已定裁决」 |
| Agent-owned | 模块拆分、内部数据结构、适配器接口、测试辅助与假适配器设计、新命令 Detail 措辞、前端实现方式 |
| 难逆（须问） | 运行时依赖、JSON 字段/退出码/受管区块/备份格式、改 `windows-ssh-link/`、改确认版对照物与黄金数据、提权与账号边界 |
| 未知 | Win10 真机表现、Linux/macOS 实跑、真实 UAC 与 RDM 剪贴板行为 |

## 验证基建候选池

- `bun test`（Bun 1.4.2 已装在 `~/.bun/bin`）。
- `@playwright/test` + 已有 `chromium_headless_shell`（开发依赖，第 10 轮裁决）。
- C# 版 `windows-ssh-link/bin/ssh-link.exe`（兼容性差分尺子）。
- 本机 OpenSSH sshd（只用不存在的用户）。
- PowerShell 5.1 与 pwsh 语法解析器（引导命令校验）。
- 用户本人真机复核（交付后人工复核）。
