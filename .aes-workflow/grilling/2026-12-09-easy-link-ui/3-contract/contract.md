# Goal Contract: ssh-easy-link M1 —— 跨平台引擎与完整 JSON CLI（Windows 先行）

- Status: Ready
- Target: 仓库根下新建 `ssh-easy-link/`（与 `windows-ssh-link/` 并列）
- Updated: 2026-12-10
- 里程碑家族：本文件 = M1；后续 `contract-m2.md`（网页外壳 + 我能连的电脑）、`contract-m3.md`（配对工作台）、`contract-m4.md`（别人连我 + 备份 + 提权）、`contract-m5.md`（Linux / macOS），各自独立交付。

## 原始请求

> G:/GIT/AI_WorkFlow/ssh-easy-link/HANDOFF.md 基于 这个 handoff 开始继续

> 还有一个点 我需要管理 本机存在的 ssh 还有 修改本机允许的一些设置能力， 比如 修改ssh 名字之类 。 还有 连接测试等 。 所有管理能力都要包含 。你自主设计

> 你要发挥好你的 美学，按照行业最佳实践

> 先修好两处不一致，再进入 Goal Contract

## 目标

把 C# 版 `windows-ssh-link` 的能力搬进一个 Go 单文件程序 `ssh-easy-link` 的引擎里，并用 `--json` CLI 完整暴露：原有用法照旧能用，发起端的全部管理动作（列出、检查、改名、修改、重新信任、重新配对、删除、接管、查看备份）AI 现在就能通过 CLI 做完。本机服务与安全设置的新命令随 M4 交付。

## Why

- C# 版只能在 Windows 跑，且只有控制台向导；小白要网页、AI 要可脚本化的全部管理能力。
- 引擎与 CLI 是网页（M2–M4）和跨平台（M5）的共同地基；先交付它，AI 立刻能用，后续里程碑只加入口不改契约。

## 范围

做：
- `ssh-easy-link/` 下 Go 引擎 + CLI 入口 + Windows 平台适配器，`cd ssh-easy-link && node scripts/build.mjs` 产出单文件 exe（内部执行 `go build -ldflags "-s -w -H=windowsgui"`）。
- C# 版 v2.1.0 的全部 CLI 子命令与选项（`connect check|keygen|agent|trust|setup|test|link`、`accept check|setup|serve|export`、`{role} restore`、`--apply`、`--json`、`--report-file`、`--key-path`、`--port`、`--peer-ip`、`--fingerprint`）。
- 新增发起端命令：`connect list [--check]`、`connect test --alias`、`connect rename|edit|retrust|repair|remove|adopt`、`backups`（形态见 `../2-prototype/api-mock.md` 第 8 节与 `../2-prototype/example-run.md`）。
- 别名规则放宽到中文；受管区块可带 `# os:` 注释；备份清单带「做了什么」描述。
- ssh-easy-link/SKILL.md：给 AI 的调用说明，写明「计划为每步一行 PLAN，只读 `Rows[0]` 会看不全」。

不做：
- 网页界面、本地 HTTP 服务、令牌、askpass 网页路径（M2/M3）；无参数双击打开网页（M2）。
- 引导命令回显地址与账号、配对工作台、剪贴板占用检测（M3）。
- 提权自启（UAC 拉起自身）——M1 的 CLI 不自己提权（M4）。
- 本机侧新命令 `accept stop|autostart|password-login|firewall|port|revoke|status`（M4；第 12 轮裁决：会改服务与防火墙，和 M4 的界面、提权一起做、一起验）。
- Linux / macOS 适配器与交叉编译（M5）。
- 修改、删除或替换 `windows-ssh-link/`，也不替换已安装的 C# 技能。

## 强约束

- 确认版对照物不得修改：`../2-prototype/mock.html`、`behavior.md`、`api-mock.md`、`example-run.md`、`diagram.html`。本契约的黄金数据 `fixtures/input/m1/`、`fixtures/expected/m1/` 同样不得修改。执行 Agent 改的是产品，不是尺子。
- `windows-ssh-link/` 整个目录不改不删；它的 bin/ssh-link.exe 是 AC-001 的兼容性尺子。
- 兼容性差分（AC-001）的命令集与归一化规则锁定如下，测试必须逐条实现、不得增删：
  - 命令集（全部不带 `--apply`；`{F}` 为测试运行时用 C# 版 `accept export … --out-file` 在临时目录生成的目标文件，`{P}` 为测试运行时 `ssh-keygen` 在临时目录生成的公钥）：
    1. `connect check --json`
    2. `connect keygen --no-passphrase --json`
    3. `connect agent --json`
    4. `connect link --host 192.0.2.10 --user golden-nobody --alias golden-test --json`
    5. `connect trust --target-file {F} --fingerprint {F 内的指纹} --json`
    6. `connect setup --target-file {F} --json`
    7. `connect test --target-file {F} --json`
    8. `accept check --peer-ip 192.0.2.20 --user golden-nobody --json`
    9. `accept serve --json`
    10. `accept setup --peer-ip 192.0.2.20 --user golden-nobody --public-key-file {P} --json`
    11. `accept export --peer-ip 192.0.2.20 --user golden-nobody --local-ip 192.0.2.10 --alias golden-test --out-file {临时路径} --json`
    12. `connect restore --manifest {不存在的路径} --json`
    13. `connect bogus --json`
    14. `connect link --host 192.0.2.10 --json`
  - 两个程序在同一台机器、同一时刻、同一参数下各跑一次，只比调用方真正依赖的部分（第 12 轮裁决收窄）：退出码；`SchemaVersion`、`Role`、`Action`、`Executed`、`Success`；C# 版有 `PLAN` 行时新版至少有一行 `PLAN`；C# 版有 `FAIL` 行时，新版第一个 `FAIL` 行的 `Stage` 与 C# 版第一个 `FAIL` 行的 `Stage` 相同。
  - 不比：其余行的数量与顺序、`Meta`、`Version`、`Detail`、`Remedy`、时间戳、绝对路径、备份路径的值。
  - 差分输出只在临时目录与包外 `artifacts/` 里，不写进仓库跟踪文件（里面有本机信息）。
- 退出码 0/1/2、`SchemaVersion=2`、`Executed=false` 不代表成功；业务失败与用法错的区分与 C# 版一致。
- 修改类命令默认只出计划，`--apply` 才执行；计划每步一行 `State=PLAN`。
- 改文件前备份原始字节、所有者/DACL、SHA256；`restore` 只接受 v2；不把文件恢复说成系统回滚。
- 受管区块标记 `# BEGIN/END WINDOWS-SSH-LINK {别名小写}` 及区块正文格式与 C# 版一致；未经 `adopt` 不改手写 `Host`；`rename`、`adopt` 原地改，不搬动位置；保留文件原有换行符；UTF-8 无 BOM。
- 不重建主机密钥、不改默认 Shell、不删除已有策略（用户显式命令的删除除外）、不跨账号提权；防火墙规则名 `WindowsSshLink-Any-{端口}`；最终验证项与禁用代理跳转不变。
- CLI 的密码路径保持 C# 版 AC-7：只在 OpenSSH 自己的交互控制台输入；代理不能替用户输密码。
- 运行时依赖只有 Go 标准库和 `golang.org/x/sys`（2026-12-10 用户批准）；用户电脑不需要安装任何运行时。
- 测试全部在沙箱里跑：临时目录充当 `~/.ssh`、备份目录、sshd 配置与授权钥匙文件；不读写开发机真实 `~/.ssh`、`sshd_config`、防火墙、服务。唯一例外是 AC-001 差分时 C# 版与新版都以只出计划/只读的方式读取本机真实状态。
- 拿本机 sshd 做测试时只用不存在的用户（如 `golden-nobody`）；不创建系统账号，不需要管理员。
- 公开仓库：代码、测试、fixture、提交信息里不出现真实 IP、账号、主机名、邮箱；示例数据用 `192.168.1.x`、`192.0.2.x`、`xiaoming` 一类虚构值。
- 非管理员执行需管理员的 `accept … --apply`（`serve`、`setup`）时返回 FAIL「需要管理员权限」，不自己弹提权框。
- 测试不读写开发机的真实系统剪贴板；需要剪贴板的地方用假剪贴板适配器（第 12 轮裁决）。

## 自主边界

不用问，直接定：
- 模块怎么拆、内部数据结构、平台适配器接口形状、测试辅助与假适配器/假 ssh 程序的设计、沙箱的环境变量名。
- 新增命令的 `Detail` / `Remedy` 中文措辞（遵循 `behavior.md` 的人话风格）。
- `connect list --check` 的并发实现方式（满足 AC-005 的超时与状态闭集即可）。
- 一行多名的 `Host a b` 拆成多条列出；`Include` 指向的文件只读列出并按手写条目处理；无参数运行在 M1 打印用法并退出 0。
- `node --test` 测试的组织方式；构建脚本是零依赖的 `ssh-easy-link/scripts/build.mjs`。

必须停下来问：
- 在 Go 标准库和 `golang.org/x/sys` 之外加任何运行时依赖，或给 M1 加开发依赖。
- 改 JSON 字段名、退出码语义、受管区块格式、备份格式。
- 测试需要写沙箱以外的位置、需要管理员、需要真实账号或密码。
- 改 `windows-ssh-link/` 或任何确认版对照物、黄金数据。

## 读什么

- `AGENTS.md`：本仓库的工作约定、开发机环境、C# 版必须保留的行为。
- windows-ssh-link/SKILL.md、windows-ssh-link/references/design.md：C# 版契约与设计。
- windows-ssh-link/src/SshLink/Program.cs、windows-ssh-link/src/SshLink/Engine.cs、windows-ssh-link/src/SshLink/KeysAndConfig.cs、windows-ssh-link/src/SshLink/Backup.cs、windows-ssh-link/src/SshLink/WindowsHost.cs、windows-ssh-link/src/SshLink/Contracts.cs、windows-ssh-link/src/SshLink/Infrastructure.cs：要平移的行为源头。
- windows-ssh-link/tests/SshLink.Tests/Program.cs：C# 版的隔离测试，可作为测试用例来源。
- spikes/2026-12-09-cross-platform/README.md、spikes/2026-12-09-cross-platform/packaging/app.mjs、spikes/2026-12-09-cross-platform/packaging/pe.mjs、spikes/2026-12-09-cross-platform/clipboard/ffi-clip.mjs：Bun 打包、PE 子系统、`bun:ffi` 的可行性实测。
- `../2-prototype/behavior.md`：行为对照表（含不变清单、配置与打包差异）。
- `../2-prototype/api-mock.md`：报文结构与「网页 ↔ CLI」一一对应表（第 8 节）。
- `../2-prototype/example-run.md`：CLI 调用示例与退出码。
- `../2-prototype/diagram.html`：架构视图（两个入口共用引擎、平台适配器）。
- `./fixtures/input/m1/ssh_config`、`./fixtures/input/m1/aliases.json`、`./fixtures/expected/m1/list.json`、`./fixtures/expected/m1/after-rename.ssh_config`、`./fixtures/expected/m1/after-adopt.ssh_config`：AC-003 的锁定黄金数据。

## 要落盘的东西

- D-01: `ssh-easy-link/`：引擎、CLI 入口、Windows 平台适配器的 Go 源码，构建脚本 `scripts/build.mjs`，零依赖 `.mjs` 黑盒测试。
- D-02: ssh-easy-link/SKILL.md：AI 调用说明，含全部命令、退出码、`--apply` 约定、多行 PLAN 说明。
- D-03: `ssh-easy-link/tests/m1/`：`cli-compat.test.mjs`、`manage.test.mjs`、`config-golden.test.mjs`、`backup.test.mjs`、`check.test.mjs`、`binary.test.mjs`。
- D-04: ssh-easy-link/dist/ssh-easy-link.exe：构建产物（不提交，测试时现场构建）。

## 验收条件

- AC-001: C# 版原有 CLI 用法在新程序上照旧可用：锁定命令集的 14 条命令，退出码、顶层 5 个字段、计划行有无、第一个 FAIL 行的 `Stage`，和 C# 版 windows-ssh-link/bin/ssh-link.exe 现场输出逐条一致（按强约束的比对规则）。错了会怎样：AI 调用方和 rdm-cli 悄悄失效，出怪事才发现。
  - Verify: [A] `cd ssh-easy-link && node --test tests/m1/cli-compat.test.mjs` → 退出码 0，14 条差分全部一致
- AC-002: 新增发起端管理命令 `connect rename|edit|retrust|repair|remove|adopt` 全部「先计划后执行」：不带 `--apply` 时 `Executed=false`、退出码 2、每步一行 PLAN 且不改任何文件；带 `--apply` 时按计划执行并备份。该失败的直接 FAIL 不出计划：新名字已被占用或非法（退出码 1）、对手写条目改名/修改/删除/重新配对（`NOT_MANAGED`）、别名不存在（`NO_SUCH_HOST`）。错了会怎样：AI 误改用户配置，或该报错的命令照样出了计划。
  - Verify: [A] `cd ssh-easy-link && node --test tests/m1/manage.test.mjs` → 退出码 0；覆盖上述 6 个命令的计划与执行两段，以及上述 3 种失败
- AC-003: 读写 ssh 配置与黄金数据完全一致：`connect list --json` 列出全部具体 Host（不含 `*`、通配符、`!` 否定、`Match`），受管区块 `managed:true` 并读出 `# os:`（缺省按 windows）；`rename` 与 `adopt` 原地改写，结果与期望文件逐字节相同；别名规则对 `aliases.json` 的每一项判定正确。错了会怎样：用户自己写的 ssh 配置被改坏，这是最难恢复的。
  - Verify: [B] `./fixtures/input/m1/ssh_config` 经 `connect list --json` → 匹配 `./fixtures/expected/m1/list.json` 的 `hosts`；经 `connect rename --alias win-192-168-1-220 --new-alias 办公室电脑 --apply` → 与 `./fixtures/expected/m1/after-rename.ssh_config` 逐字节相同；原输入经 `connect adopt --alias build-server --apply` → 与 `./fixtures/expected/m1/after-adopt.ssh_config` 逐字节相同；`./fixtures/input/m1/aliases.json` 的 valid 全接受、invalid 全拒绝；[A] `cd ssh-easy-link && node --test tests/m1/config-golden.test.mjs` → 退出码 0
- AC-004: 每次 `--apply` 改文件前都写 v2 备份（原始字节 + 所有者/DACL + SHA256 + 一句「做了什么」）；`backups --json` 按时间倒序列出，v1 标 `restorable:false`；`restore` 只接受 v2，恢复后文件字节与 DACL 回到改前，且恢复前先备份当前文件。错了会怎样：改坏了回不去。
  - Verify: [A] `cd ssh-easy-link && node --test tests/m1/backup.test.mjs` → 退出码 0；在真实 Windows 文件系统上对沙箱文件做字节与 DACL（`icacls` 读回）往返比对
- AC-005: 快速检查与完整测试给出真实状态且不卡住、不弹密码：`connect list --check --json` 对受管主机并发做 TCP + 严格 `known_hosts` + `BatchMode=yes` 且禁用 ProxyJump 的免密验证，`state` 只取 `ok`/`unreachable`/`hostkey_changed`/`auth_failed`；对手写条目只探 TCP，`state` 只取 `port_open`/`unreachable`；每台 3 秒超时（对照物确认值）。`connect test --alias A --json` 给出 5 项检查（`ssh -G`、TCP、主机校验、公钥认证、`whoami`/`hostname`）。错了会怎样：列表状态误导用户，或者卡住、弹出密码框。
  - Verify: [A] `cd ssh-easy-link && node --test tests/m1/check.test.mjs` → 退出码 0；用本机 sshd 造 `unreachable`（127.0.0.1:1）、`auth_failed`（不存在的用户）、`hostkey_changed`（沙箱 known_hosts 写错的主机钥匙），`ok` 用假 ssh 程序；断言无任何交互提示，且每台检查的 ssh 调用都带 3 秒连接超时与 `BatchMode=yes`
- AC-006: 单文件 exe 可被 AI 直接驱动且不弹黑窗：`cd ssh-easy-link && node scripts/build.mjs` 产出 ssh-easy-link/dist/ssh-easy-link.exe，PE 可选头 Subsystem = 2（GUI）；带子命令运行时 stdout 能被管道完整读到合法 JSON、退出码正确；`--version` 输出 3.x。错了会怎样：AI 读不到输出，或者用户双击弹出黑窗。
  - Verify: [A] `cd ssh-easy-link && node scripts/build.mjs && node --test tests/m1/binary.test.mjs` → 退出码 0

## 挡着的事

- None.

## 残留风险

- 需求访谈阶段（1-interview）没有单独走：需求事实来自 HANDOFF、#7、C# 源码与对照物阶段 8 轮问答 — 错了会怎样：有未被对照物撞出的隐含需求，交付后才暴露。
- Windows 引导命令（1976 字符）与中文别名需在 Win10 真机实测 PSReadLine 与旧控制台 GBK 代码页 — 错了会怎样：Win10 上引导命令崩溃或中文别名无法解析（中文别名部分在 M1 交付后人工复核，引导命令在 M3）。
- Go GUI 子系统单文件在 Win10 SmartScreen 与 RDM 剪贴板防死锁需真机补测 — 错了会怎样：小白双击被拦或剪贴板死锁复发（SmartScreen 在 M1 交付后人工复核，剪贴板在 M2/M3）。
- 真实配对成功路径不做自动化（第 9 轮裁决：假适配器 + 本机 sshd 只测失败路径） — 错了会怎样：`connect link --apply` 的真实放钥匙链路只能靠真机人工复核发现问题。
- GUI 子系统主进程拉起 `ssh.exe` 是否闪黑窗未实测 — 错了会怎样：每次测试或连接闪一下黑窗，小白以为出错。

## 交付后人工复核

- Win10 真机双击 `ssh-easy-link.exe`：SmartScreen 与杀软的反应 — 证据：D-04
- 两台真机用 `ssh-easy-link connect link --host … --user … --apply` 完成一次真实配对，之后 `ssh {别名}` 免密登录成功，对方临时开的密码登录已关回 — 证据：D-04 与该次 `--json` 报告
- Win10 旧控制台（代码页 936）下 `ssh 办公室电脑` 能解析中文别名 — 证据：D-04 写入的 `~/.ssh/config`
- 运行 `connect test`、`connect list --check` 时不闪黑窗 — 证据：D-04

## 访谈记录

### 对照物阶段（第 1–8 轮，聚合）

| 问题 | 候选（带当时给的百分比） | 推荐 | 用户选了 |
| --- | --- | --- | --- |
| 界面方案 | A 安装器式 / B 两台电脑并排 / C 聊天助手 / A+B 拼合 | A+B | A+B（第 8 轮改为 2 阶段拓扑工作台，推翻四步线性） |
| 网页范围 | 只做配对+列表 / 全部管理能力 | 只做配对+列表 | **全部管理能力**：「所有管理能力都要包含。你自主设计」 |
| 网页输密码是否改写 AC-7 | 接受，CLI 保持原 AC-7 75% / 不接受 25% | 接受 | 接受 |
| 关掉标签页后后台 | 60 秒退出 70% / 托盘常驻 30% | 60 秒 | 60 秒 |
| 审美方向 | 暖纸 40% / 明亮便当盒 25% / 贴纸卡片 15% / 夜航玻璃 20% | 暖纸 | **Claude 风格**（不在候选里） |
| 列表形态 / 主按钮 / 标题字体 | 独立卡片 60% / 合并一组 40%；陶土 / 墨黑；打包宋体 / 系统字体 | 独立卡片、陶土、打包宋体 | 全部按推荐 |
| 列表打开时自动检查 | 轻量只探端口 / 保持手动 | 只探端口 | 第 7 轮选只探端口；第 8 轮改为受管主机做快速免密验证 |
| v3.3 定稿 | — | — | 「OK 方案先这么定了」 |

### 契约阶段第 1 轮（第 9 轮）

| 问题 | 候选（带当时给的百分比） | 推荐 | 用户选了 |
| --- | --- | --- | --- |
| 契约怎么拆 | A 纵向 5 里程碑 60% / B 按层 3 份 30% / C 一份大契约 10% | A | A |
| 界面对 mock 判到多严 | A 状态级 55% / B 双轨 30% / C 结构 10% / D 像素 5% | A | A |
| 真实配对成功路径怎么验 | A 假适配器 + 人工复核 50% / B 用户提供测试 VM 35% / C 本机临时账号 15% | A | A |
| 真机项放哪 | A 交付后人工复核 70% / B 交付前阻塞 30% | A | A |

### 契约阶段第 2 轮（第 10–11 轮）

| 问题 | 候选（带当时给的百分比） | 推荐 | 用户选了 |
| --- | --- | --- | --- |
| M1 兼容性尺子 | A 用 C# 版现场生成黄金逐字段比对 60% / B 按 SKILL.md 写断言 30% / C 逐字节 10% | A | A |
| 网页 E2E 跑法 | A 开发依赖 `@playwright/test` 65% / B 零依赖调全局 playwright-core 35% | A | A |
| 剪贴板被占用 | A 按 #7 报出占用程序 + 手动复制 70% / B 只按对照物 30% | A | A |
| 25 条 AC 与「错了会怎样」 | 全部照草案 / 改几条 | 全部照草案 | 全部照草案（第一次因我误用英文，用户要求中文重问） |

### 契约阶段第 3 轮（第 12 轮）：反思过度验收与收敛风险

用户要求先反思「整体计划是否有过度验收与设计、是否有收敛不了的情况」。审查找出 4 处，用户全部采纳：

| 问题 | 改法 | 用户选了 |
| --- | --- | --- |
| 差分逐行比 `(Stage, State)` 序列：新版用等价方式检查也会永远红，且「不一致就停下来问」会频繁叫停 | 只比退出码、顶层 5 字段、计划行有无、第一个 FAIL 的 `Stage` | 采纳 |
| M1 交付会改服务与防火墙、却只能用假适配器测的 7 个本机侧命令 | 挪到 M4，与界面、提权一起做一起验 | 采纳 |
| 我自加、没问过的「全部检查 ≤ 5 秒」门槛，慢机器上时好时坏 | 删除，只留对照物确认的每台 3 秒超时 | 采纳 |
| 剪贴板测试读写开发机真实剪贴板，UU/RDM 同开时必红；E2E spec 由执行 Agent 自写自判 | 默认假剪贴板，真实剪贴板改人工复核；spec 先单独提交再写实现 | 采纳 |

### 没占提问的条目

| 定了什么 | 档 | 为什么这么定 | 用户 |
| --- | --- | --- | --- |
| 代码放仓库根 `ssh-easy-link/` | 默认 | 与 `windows-ssh-link/` 并列，互不影响 | 未反对 |
| 运行时零依赖 `.mjs` + Bun 内置；测试用 `cd ssh-easy-link && bun test` | 默认 | AGENTS.md 代码约定 | 未反对 |
| 测试全在沙箱，不碰开发机真实配置 | 默认 | 开发机是用户的工作电脑 | 未反对 |
| 本机 sshd 只用不存在的用户 | 默认 | AGENTS.md 硬约束 | 未反对 |
| M2–M4 写入 E2E 三件套防护 | 默认 | 契约规范要求 | 未反对 |
| 只 finalize M1，M2–M5 先落草稿状态 Blocked | 默认 | 避免 M1 实现期间后续契约过时 | 未反对 |
| C# 版保留、不替换已安装技能 | 确认 | 切换时机跨仓库边界 | 确认保留 |
| 黄金尺子改为「现场跑 C# 版差分」而不存快照 | 默认 | 存快照会把开发机真实信息写进公开仓库；C# 版本身已锁定不改，现场跑等价于锁定的黄金 | 执行时告知 |

## 设计取舍

### D-1 一份契约还是拆里程碑

| 方案 | 怎么做 | 代价 | 为什么没选 |
| --- | --- | --- | --- |
| A（选定）纵向 5 个里程碑 | 每个里程碑一份契约、独立交付 | 5 份契约，后面依赖前面的引擎接口 | 无 |
| B 按层 3 份 | 引擎+CLI → 网页 → 跨平台 | 单份仍超 6 条 AC，网页要等引擎全部完成 | 单份过大，交付周期长 |
| C 一份大契约 | 全部一起 | 约 25 条 AC，判定被稀释 | 违反单契约不超 6 条的规则 |

选定 A。理由：每个里程碑交付后都能用，M1 先让 AI 用起来。落进契约的形态：本文件「范围」写明 M2–M5 的内容不在 M1 做。

### D-2 兼容性尺子怎么存

| 方案 | 怎么做 | 代价 | 为什么没选 |
| --- | --- | --- | --- |
| A 现在跑 C# 版，把输出存成黄金快照 | 快照进仓库 | 输出含本机用户名、路径、主机钥匙，要脱敏；脱敏后又不再是真实输出 | 公开仓库风险 |
| B（选定）测试时现场跑 C# 版差分 | 两个程序同环境同参数各跑一次，按锁定规则比 | 每次测试多跑 14 条 C# 命令；依赖开发机有 C# exe | 无 |

选定 B。理由：windows-ssh-link/bin/ssh-link.exe 本身受强约束锁定不改，它就是不可修改的尺子；现场差分不留任何本机信息。落进契约的形态：`强约束` 锁定命令集与归一化规则。

## 变更记录

- 2026-12-10：技术栈从 Bun 改为 Go（标准库 + `golang.org/x/sys`），网页前端用 React + Vite + TypeScript。用户批准。证据见 `docs/research/2026-12-10-tech-stack-comparison.md` 和 `docs/research/2026-12-10-stack-measurements.md`，决策记在 #7。本文件只改了技术栈措辞和验收命令；验收条件的内容、强约束、对照物、黄金数据都不变。测试仍是零依赖 `.mjs` 黑盒测试，改用 `node --test` 运行；测试开始前会先构建 Go 程序，再测这个程序。
