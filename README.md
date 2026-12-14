# ssh-easy-link

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/Platform-Windows%20%7C%20Linux%20%7C%20macOS-lightgrey.svg)](#支持平台与能力边界)
[![Single Binary](https://img.shields.io/badge/Runtime-Single%20Binary%20(Go)-00ADD8.svg)](#安装方法)

让不懂命令行的人也能把两台电脑用 SSH 免密连起来；AI 与自动化脚本通过 `--json` CLI 驱动同一套引擎。

`ssh-easy-link` 是一个无外部运行时依赖的跨平台 Go 单文件程序，内嵌本地网页界面与结构化命令行接口。两台电脑只需运行同一个程序：

- **发起端（`connect`）**：生成并保管私钥，管理 `~/.ssh/config` 与 `known_hosts`，一键配对、探活、测试、改名、修改、重信指纹、修复、接管手写配置与恢复备份。
- **被连接端（`accept`）**：一键启用或管理本机 `sshd` 服务、开机自启、密码登录开关、防火墙来源限制、监听端口与授权公钥。

## 界面预览

| 我能连的电脑（主列表与一键连接） | 连一台新电脑（双端引导配对） |
| --- | --- |
| ![主列表界面](docs/assets/ui-hosts.png) | ![配对工作台](docs/assets/ui-pair.png) |

---

## 核心特性

- **单文件零依赖**：前端静态资源内嵌在约 9 MB 的 Go 可执行文件中，无需安装 Node.js、Python 或 .NET。
- **本地网页界面**：无参数启动后仅监听 `127.0.0.1` 随机端口并自动打开浏览器，配对、管理、备份恢复全程可视化。
- **AI 友好的 `--json` CLI**：统一 `SchemaVersion=2` 结构化输出，全部 19 个变更类动作默认采用**两段式计划执行**（先预览计划返回退出码 `2`，确认后加 `--apply` 执行）。
- **默认安全**：密码零落盘、按需单次提权（不常驻管理员/root）、剪贴板防历史记录与云同步、零授权钥匙时拒绝关闭密码登录以防锁死。
- **可恢复的 v2 备份**：每次执行配置改动前自动备份原文件字节、权限/DACL 与校验和，支持一键恢复。

---

## 支持平台与能力边界

| 平台 | 单文件产物 | 发起端（`connect`） | 被连接端（`accept`） | 数据与备份目录 |
| --- | --- | --- | --- | --- |
| Windows x64 | `ssh-easy-link.exe` | 完整支持（GUI 双击无黑窗，终端完整输出） | 完整支持（管理 `sshd`、防火墙与 DACL，按需 UAC 提权） | `%LOCALAPPDATA%\WindowsSshLink` |
| Linux x64 / arm64 | `ssh-easy-link-linux-x64`、`ssh-easy-link-linux-arm64` | 完整支持 | 完整支持（管理 `systemd`、`ufw`/`firewalld` 与权限，按需 `pkexec`/`sudo` 提权） | `$XDG_DATA_HOME/ssh-easy-link`（默认 `~/.local/share/ssh-easy-link`） |
| macOS arm64 | `ssh-easy-link-darwin-arm64` | 完整支持 | 只读状态检测 + 系统设置引导（不修改 macOS 远程登录设置） | `~/Library/Application Support/ssh-easy-link` |

**系统前提**：发起端与被连接端需安装系统自带 OpenSSH（Windows 10/11、主流 Linux 发行版与 macOS 均已内置或支持一键启用）。

---

## 安装方法

### 方式一：下载预编译单文件（推荐）

前往 [GitHub Releases](https://github.com/parkth1026/ssh-easy-link/releases/latest) 下载对应平台的单文件程序：

- **Windows x64**：下载 `ssh-easy-link.exe`，直接双击打开本地网页；或在终端执行 `.\ssh-easy-link.exe --help`。
- **Linux x64 / arm64**：
  ```bash
  chmod +x ssh-easy-link-linux-x64   # ARM64 使用 ssh-easy-link-linux-arm64
  ./ssh-easy-link-linux-x64
  ```
- **macOS arm64**：
  ```bash
  chmod +x ssh-easy-link-darwin-arm64
  ./ssh-easy-link-darwin-arm64
  ```

> 如需在任意目录直接调用，可将可执行文件重命名为 `ssh-easy-link`（Windows 为 `ssh-easy-link.exe`）并放入系统 `PATH` 目录。每次发布均附带 `SHA256SUMS.txt` 与 GitHub 构建溯源证明，可用于校验文件完整性。

### 方式二：作为 AI Agent 技能安装

仓库通过 `dist.skill` 维护精简的技能分发树（含 `LICENSE`、`SKILL.md`、真机检查清单与三平台单文件程序）。可直接阅读 [ssh-easy-link/SKILL.md](ssh-easy-link/SKILL.md) 接入支持 Agent Skills 规范的客户端，或基于版本标签打包本地技能树：

```bash
./run dist.skill
```

### 方式三：从源码构建

构建环境要求：**Git**、**Go 1.27.4**、**Node.js 22.13+**（含 npm）。

```powershell
# Windows (PowerShell / CMD)
git clone https://github.com/parkth1026/ssh-easy-link.git
cd ssh-easy-link
.\run.cmd setup
.\run.cmd build.all
```

```bash
# Linux / macOS
git clone https://github.com/parkth1026/ssh-easy-link.git
cd ssh-easy-link
./run setup
./run build.all
```

构建产物输出在 `ssh-easy-link/dist/` 目录下。仅构建 Windows 单文件可运行 `.\run.cmd build`。

---

## 快速开始

### 1. 网页界面（适合日常使用）

1. 双击程序（或在终端无参数运行），自动在浏览器打开 `http://127.0.0.1:<随机端口>/#t=<一次性令牌>`。
2. 在「配对新电脑」页复制引导命令到被连接端运行，再回到本机输入对方地址与一次密码，程序会自动完成公钥部署、主机指纹信任、6 项免密复测，并关回被连接端临时开启的密码登录。
3. 配对完成后，在主列表即可一键连接、测试连通性、改名、修改地址/端口或查看备份。

**网页行为说明**：
- **刷新与鉴权**：页面读取 `#t=` 令牌后会立即从地址栏清除；按 F5 刷新会重新加载主机列表并清空未保存表单，不会重复执行连接或配对操作。若看到「页面授权已失效」，重新双击程序使用新打开的标签页即可（手动复制地址栏网址到新标签页不会携带授权）。
- **断连重试与空闲退出**：看到「无法连接本机服务」时页面会按 1 秒、2 秒、4 秒自动重试；关闭全部标签页满 60 秒且无运行中任务时，后台服务自动退出。
- **单实例复用**：同一数据目录下再次启动程序，会直接打开已有实例页面而不重复起进程。

**选择本机终端（Windows）**：
1. 点击页面左下角「本机终端」（窄窗口下点击顶部外观按钮旁的终端图标）。
2. 保留「自动选择」或指定程序并保存，对当前用户的全部连接生效。
3. 自动选择按 **PowerShell 7 → Windows PowerShell → Git Bash → CMD** 顺序探测；指定程序不可用时自动按此顺序回退并提示。该设置仅影响本机启动 SSH 的终端，可在「备份与恢复」中还原。

### 2. `--json` CLI（适合 AI 与自动化脚本）

所有只读命令可直接执行；所有变更命令先不带 `--apply` 查看计划（退出码 `2`），确认后追加 `--apply` 执行：

```bash
# 列出本机 SSH 配置并并发探活（绝不弹密码）
ssh-easy-link connect list --check --json

# 预览配对计划（退出码 2，不改任何文件）
ssh-easy-link connect link --host 192.0.2.10 --user alice --alias work-pc --json

# 确认计划后执行配对（在交互终端输入一次密码）
ssh-easy-link connect link --host 192.0.2.10 --user alice --alias work-pc --apply --json

# 对已配对主机执行 6 项免密连通验证
ssh-easy-link connect test --alias work-pc --json

# 查看被连接端本机 sshd、防火墙与授权钥匙状态
ssh-easy-link accept status --json

# 查看可恢复的 v2 备份列表
ssh-easy-link backups --json
```

完整 CLI 子命令、退出码、错误码与故障分流表见 [ssh-easy-link/SKILL.md](ssh-easy-link/SKILL.md)。

---

## 安全与备份机制

- **密码零落盘**：CLI 变更仅在用户交互终端向 OpenSSH 原生提示输入密码；网页配对通过本机回环一次性内存令牌驱动 `SSH_ASKPASS`（强制校验主机指纹），用后清零，不落盘、不进日志、不进命令行参数。
- **剪贴板防护**：复制操作由后端执行，引导命令标记禁止进入剪贴板历史与云同步；连接命令由短命子进程写入并排除远程桌面延迟渲染监听，避免跨端剪贴板死锁。
- **配置边界**：不覆盖手写 `~/.ssh/config` 条目（须显式执行 `adopt` 才纳入受管区块），保留原文件换行符与 UTF-8 无 BOM 编码。
- **备份与恢复**：`restore` 仅恢复备份记录的配置文件与该次新建的防火墙规则，不卸载系统组件、不重建主机密钥、不改默认 Shell。

---

## 开发与本地验证

仓库提供统一的 `./run`（POSIX）与 `.\run.cmd`（Windows）任务入口，运行 `./run` 可列出全部动作，加 `-n` 仅预览命令。

| 目录 | 说明 |
| --- | --- |
| `ssh-easy-link/` | 跨平台 Go 引擎、内嵌 React/Vite 前端、`--json` CLI 与测试套件 |
| `scripts/` | 统一任务入口（`run.mjs`）、交付门禁与 `dist.skill` 打包脚本 |
| `docs/` | 工程不变量、领域术语与开发协作文档 |
| `spikes/` | 早期跨平台可行性实测记录 |

**常用验证命令**（Windows 以 `.\run.cmd` 为例）：

```powershell
# 1. 安装依赖与无头浏览器（首次检出）
.\run.cmd setup
npm --prefix ssh-easy-link exec -- playwright install chromium --only-shell

# 2. 日常快测（Go 单元测试 + M1–M5 黑盒测试，跳过 60 秒空闲退出）
.\run.cmd test.fast

# 3. 验证网页实例启动、刷新与配对入口
.\run.cmd verify.instance

# 4. 验证 SSH 协议、配对与故障恢复（内存 SSH 服务端，无需本机 sshd）
.\run.cmd verify.ssh

# 5. 提交前工程护栏与交付入口检查
.\run.cmd gate.precommit
.\run.cmd gate.delivery

# 6. 完整 Windows 发布验收（需本机 sshd 在 127.0.0.1:22 提供 Ed25519 主机密钥）
.\run.cmd verify.release
```

验收报告写入 `ssh-easy-link/artifacts/verify/`。更多验收与真机复核说明见 [按功能选择验收步骤](.agents/skills/verify-ssh-easy-link/features/README.md)、[驱动与复跑指南](.agents/skills/verify-ssh-easy-link/SKILL.md#drive) 以及 [跨平台真机检查清单](ssh-easy-link/docs/real-machine-checklist.md)。

> 以上自动化命令均不验证虚拟机或真实远端主机。旧版仅支持 Windows 的 C# 实现 `windows-ssh-link/` 已从主干退役，历史提交保留在 Git 记录中。

<details>
<summary>历史 Issue 编号对照（原仓库迁移记录）</summary>

历史提交中的旧编号来自原仓库 `parking-agents`，GitHub 会自动重定向至本仓库对应编号：

| 原仓库 | 本仓库 |
| --- | --- |
| #199（地图） | #6 |
| #200 | #1 |
| #201 | #2 |
| #202 | #3 |
| #203 | #4 |
| #204 | #5 |

</details>

---

## 相关文档与许可证

- 变更记录：[CHANGELOG.md](CHANGELOG.md)
- 贡献指南：[CONTRIBUTING.md](CONTRIBUTING.md)
- 安全策略与漏洞上报：[SECURITY.md](SECURITY.md)
- 开源协议：[MIT License](LICENSE)
