# Goal Contract: ssh-easy-link M5 —— Linux 与 macOS

- Status: Blocked
- Target: `ssh-easy-link/`（平台适配器 + 三平台构建）
- Updated: 2026-12-10
- 里程碑家族：M1 `contract.md` → `contract-m2.md` → `contract-m3.md` → `contract-m4.md` → 本文件 M5

## 原始请求

> G:/GIT/AI_WorkFlow/ssh-easy-link/HANDOFF.md 基于 这个 handoff 开始继续

## 目标

同一个 `ssh-easy-link` 在 Linux 与 macOS 上也能当发起端与被连接端使用：Linux 由程序管 sshd，macOS 引导用户在系统设置里自己打开，三平台各有一个单文件程序。

## 范围

做：
- 交叉编译 `linux-x64`、`darwin-arm64` 单文件程序。
- Linux 平台适配器：systemctl 管 sshd、pkexec（无图形时 sudo）提权、ufw / firewalld 放行端口、授权钥匙权限。
- macOS 平台适配器：读远程登录状态、打开「系统设置 → 共享」、不直接改系统；发起端能力与 Windows 一致。

不做：
- 在开发机上实跑 Linux / macOS 程序（本机无 WSL、Docker、Mac）。
- macOS 被连接端的自动开启（苹果不允许）。

## 强约束

- 确认版对照物不得修改：`../2-prototype/mock.html`、`behavior.md`、`api-mock.md`、`example-run.md`、`diagram.html`。
- 平台适配器之外的引擎、CLI、网页代码不得出现平台分支；三平台共用同一份 `--json` 契约与 Report 形态。
- macOS 上不调用任何需要完全磁盘访问或会改动系统远程登录设置的命令；只读状态并引导用户。
- Linux 提权只为单次操作；不常驻 root；不改用户默认 Shell，不重建主机密钥。
- 适配器测试用假命令执行器记录调用，不在开发机上执行真实 systemctl、pkexec、launchctl。
- M1–M4 契约的全部强约束继续有效。

## 自主边界

不用问，直接定：
- 适配器内部结构、命令执行器接口、发行版差异的探测顺序。
- Linux 防火墙在 ufw 与 firewalld 都不存在时的提示措辞。

必须停下来问：
- 需要为 Linux / macOS 增加运行时依赖或安装器。
- 任何会在 macOS 上直接改系统设置的方案。
- 支持 `darwin-x64` 或 `linux-arm64` 等额外目标。

## 读什么

- `../2-prototype/behavior.md`：G3、第 20、30 行（Linux 引导与 Mac 被连接端）。
- `../2-prototype/api-mock.md`：第 4 节（`os=macos` 返回 `manual`）、第 9 节（macOS 本机状态）。
- `../2-prototype/diagram.html`：平台适配器的边界。
- spikes/2026-12-09-cross-platform/README.md：交叉编译可行性实测。
- `./contract.md`、`./contract-m2.md`、`./contract-m3.md`、`./contract-m4.md`：前序契约。

## 要落盘的东西

- D-01: `ssh-easy-link/` 下的 Linux、macOS 平台适配器。
- D-02: `ssh-easy-link/dist/ssh-easy-link-linux-x64`、`ssh-easy-link/dist/ssh-easy-link-darwin-arm64`（构建产物，不提交）。
- D-03: `ssh-easy-link/tests/m5/`：`build.test.mjs`、`linux-adapter.test.mjs`、`macos-adapter.test.mjs`。

## 验收条件

- AC-001: 三平台构建：`cd ssh-easy-link && node scripts/build.mjs --all` 产出 Windows、`linux-x64`、`darwin-arm64` 三个单文件程序，文件头分别为 PE（GUI 子系统）、ELF x86-64、Mach-O arm64。错了会怎样：其他平台没有可交付的程序。
  - Verify: [A] `cd ssh-easy-link && node scripts/build.mjs --all && node --test tests/m5/build.test.mjs` → 退出码 0
- AC-002: Linux 适配：开关服务、开机自启、改端口、放行防火墙、授权钥匙增删、提权，各自向假执行器发出正确命令序列（systemctl / pkexec 或 sudo / ufw 或 firewalld / chmod 600），提权被拒时返回 FAIL 且零改动。错了会怎样：Linux 上用不了或改错系统。
  - Verify: [A] `cd ssh-easy-link && node --test tests/m5/linux-adapter.test.mjs` → 退出码 0
- AC-003: macOS 适配：本机状态返回 `managedBy:"system-settings"`；所有改服务类操作返回引导而不执行命令；假执行器记录中没有任何写系统设置的调用；发起端功能与 Windows 共用测试全部通过。错了会怎样：程序去改 Mac 上受保护的系统设置。
  - Verify: [A] `cd ssh-easy-link && node --test tests/m5/macos-adapter.test.mjs` → 退出码 0

## 挡着的事

- M4 尚未交付。解除条件：`contract-m4.md` 全部 AC 通过并合入 `main`。

## 残留风险

- Linux / macOS 程序从未实跑（开发机无 WSL、Docker、Mac） — 错了会怎样：适配器在真实系统上的命令差异只能靠真机人工复核发现。

## 交付后人工复核

- 一台 Linux 真机：双击或运行程序打开网页，开启 SSH 服务并被另一台电脑配对成功 — 证据：D-02
- 一台 Mac 真机：运行程序，按引导在系统设置打开远程登录后页面自动刷新为已开启；作为发起端配对一台 Windows — 证据：D-02

## 访谈记录

见 `contract.md`（M1）「访谈记录」：本里程碑沿用第 2 轮（Mac 第 2 步为图文指引开关）与第 9–11 轮裁决（真机项交付后人工复核）。

## 设计取舍

本次无需取舍：「macOS 只引导不改系统」已在第 2 轮与对照物 I7 定稿。

## 变更记录

- 2026-12-10：技术栈从 Bun 改为 Go（标准库 + `golang.org/x/sys`），网页前端用 React + Vite + TypeScript。用户批准。证据见 `docs/research/2026-12-10-tech-stack-comparison.md` 和 `docs/research/2026-12-10-stack-measurements.md`，决策记在 #7。本文件只改了技术栈措辞和验收命令；验收条件的内容、强约束、对照物、黄金数据都不变。测试仍是零依赖 `.mjs` 黑盒测试，改用 `node --test` 运行；测试开始前会先构建 Go 程序，再测这个程序。
