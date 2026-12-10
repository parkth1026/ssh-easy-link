# Goal Contract: ssh-easy-link M4 —— 别人连我、备份与恢复、按需提权

- Status: Blocked
- Target: `ssh-easy-link/`（本机服务管理 + 提权路径 + 网页 I、B 场景）
- Updated: 2026-12-10
- 里程碑家族：M1 `contract.md` → `contract-m2.md` → `contract-m3.md` → 本文件 M4 → `contract-m5.md`

## 原始请求

> 我需要管理 本机存在的 ssh 还有 修改本机允许的一些设置能力， 比如 修改ssh 名字之类 。 还有 连接测试等 。 所有管理能力都要包含 。你自主设计

## 目标

小白在网页里管好「别人怎么连这台电脑」：开关服务、告诉对方怎么连、检查连不上的原因、管密码登录与授权钥匙；需要管理员时由系统弹框确认，取消了就什么都不改；改坏了能在备份页找回。

## 范围

做：
- 「别人连我」区全部场景：`I1`、`I2`、`I3`、`I3b`、`I4`、`I5`、`I6`、`I7`、`I8`、`I9`。
- 「备份与恢复」区：`B1`、`B2`。
- 引擎按需提权：以 UAC 拉起自身 CLI `accept … --apply --json` 并读回 Report。
- 本机侧新 CLI 命令 `accept stop|autostart|password-login|firewall|port|revoke|status`（第 12 轮从 M1 挪来）。
- 接口：`api-mock.md` 第 8 节本机部分、第 9、10 节。

不做：
- Linux pkexec / sudo 与 macOS 授权框（M5）。
- 托盘常驻、主程序常驻管理员。

## 强约束

- 确认版对照物不得修改：`../2-prototype/mock.html`、`behavior.md`、`api-mock.md`、`example-run.md`、`diagram.html`。
- 界面复刻精度 = 状态级（同 M2）。
- E2E 三件套（第 12 轮加「spec 先行」）：`ssh-easy-link/e2e/m4/` 下的 spec 必须先根据 `mock.html` 写好并**单独提交**，之后才写产品实现；spec 提交后不可修改（执行 Agent 改的是产品不是尺子）；连续三次通过才算过，flaky 隔离上报；不许用 sleep、retry、skip、放宽断言、换更脆选择器消红。
- 主程序不常驻管理员；只有用户在确认框点确定后，才为那一次操作提权；用户取消 UAC 时返回 FAIL「你取消了管理员确认，什么都没有改。」且确实没有任何改动。
- 授权钥匙为 0 时，「关闭密码登录」必须被拦截（`NO_AUTHORIZED_KEYS`，界面 `I3b`）。
- 授权钥匙文件增删后修好 ACL（管理员钥匙文件只允许 SYSTEM 与 Administrators）。
- 防火墙规则名 `WindowsSshLink-Any-{端口}`；不删除程序之外的规则与策略；不重建主机密钥、不改默认 Shell。
- 测试不改开发机真实服务、防火墙、sshd 配置：提权与系统操作用假提权适配器与沙箱文件；ACL 用沙箱文件真实往返。
- M1–M3 契约的全部强约束继续有效。

## 自主边界

不用问，直接定：
- 提权子进程与主进程之间回传 Report 的方式（临时文件或管道，不含秘密）。
- 多网卡地址的排序与「推荐」判定细节（局域网优先、虚拟网卡靠后）。
- 本机检查 4 项的内部探测方法。

必须停下来问：
- 任何会让主程序常驻管理员或跨账号提权的方案。
- 删除程序之外创建的防火墙规则、服务或策略。
- 偏离 `mock.html` 的页面排序或文案。

## 读什么

- `../2-prototype/mock.html`：I、B 场景。
- `../2-prototype/behavior.md`：G3、第 25–31 行、不变清单。
- `../2-prototype/api-mock.md`：第 8 节（本机部分与提权取消报文）、第 9、10 节。
- windows-ssh-link/src/SshLink/WindowsHost.cs、windows-ssh-link/src/SshLink/Engine.cs：服务、防火墙、授权钥匙 ACL 的现行逻辑。
- `./contract.md`、`./contract-m2.md`、`./contract-m3.md`：前序契约。

## 要落盘的东西

- D-01: `ssh-easy-link/` 下的本机管理、提权适配器、I 与 B 场景页面。
- D-02: `ssh-easy-link/e2e/m4/`：`inbound.spec.mjs`、`security.spec.mjs`、`keys.spec.mjs`、`backup.spec.mjs`。
- D-03: `ssh-easy-link/tests/m4/`：`elevation.test.mjs`、`keys-acl.test.mjs`、`accept-cli.test.mjs`。

## 验收条件

- AC-001: 本机状态：`I1` 顶部卡片显示总开关、`ssh 账号@地址` 与多网卡地址下拉（推荐项在前）、「检查本机」；`I8` 展开服务 / 端口 / 防火墙 / 钥匙权限 4 项，失败项带就地修复按钮；`I2` 未开启时只给「打开 SSH 服务」；`I7` 本机是 Mac 时不给开关、引导去系统设置。错了会怎样：没法告诉对方怎么连这台电脑。
  - Verify: [A] `cd ssh-easy-link && npx playwright test --config playwright.config.mjs e2e/m4/inbound.spec.mjs` → 连续三次退出码 0
- AC-002: 安全设置：`I3` 关闭密码登录、`I4` 允许哪些电脑、`I9` 改端口、开机自启，全部先弹计划并带盾牌；`I3b` 零钥匙时直接拦截，不出可执行按钮。错了会怎样：用户把自己锁在门外。
  - Verify: [A] `cd ssh-easy-link && npx playwright test --config playwright.config.mjs e2e/m4/security.spec.mjs` → 连续三次退出码 0
- AC-003: 授权钥匙：`I5` 粘贴或选 `.pub` 添加、`I6` 删除，均先弹计划；执行后沙箱授权钥匙文件内容正确，ACL 只剩 SYSTEM 与 Administrators（`icacls` 读回）。错了会怎样：钥匙不生效，或删掉的钥匙还能进来。
  - Verify: [A] `cd ssh-easy-link && node --test tests/m4/keys-acl.test.mjs && npx playwright test --config playwright.config.mjs e2e/m4/keys.spec.mjs` → 退出码 0
- AC-004: 提权：主进程以普通用户运行；需管理员的操作经提权适配器拉起 `ssh-easy-link accept … --apply --json` 并原样返回其 Report；假提权适配器模拟「用户取消」时返回 FAIL「你取消了管理员确认，什么都没有改。」且沙箱文件零改动。错了会怎样：常驻管理员扩大被攻击面；取消了却被当成成功。
  - Verify: [A] `cd ssh-easy-link && node --test tests/m4/elevation.test.mjs` → 退出码 0
- AC-005: 备份页 `B1` 按时间倒序列出每次备份的「做了什么」与文件，v1 标「只能查看」；`B2` 恢复先弹计划并写明「只恢复文件，不是系统还原」，执行后文件回到备份时内容。错了会怎样：找不到回滚的地方。
  - Verify: [A] `cd ssh-easy-link && npx playwright test --config playwright.config.mjs e2e/m4/backup.spec.mjs` → 连续三次退出码 0

- AC-006: 本机侧 CLI 命令 `accept stop|autostart|password-login|firewall|port|revoke|status` 全部「先计划后执行」：不带 `--apply` 时 `Executed=false`、退出码 2、每步一行 PLAN、零改动；`accept status --json` 与 `GET /api/local` 逐字段相同；零授权钥匙时 `password-login --enabled false` 直接 FAIL（`NO_AUTHORIZED_KEYS`）；非管理员直接 `--apply` 返回 FAIL「需要管理员权限」，CLI 不自己提权。错了会怎样：AI 误改本机服务或防火墙，或把用户锁在门外。
  - Verify: [A] `cd ssh-easy-link && node --test tests/m4/accept-cli.test.mjs` → 退出码 0（假平台适配器 + 沙箱文件）

## 挡着的事

- M3 尚未交付。解除条件：`contract-m3.md` 全部 AC 通过并合入 `main`。

## 残留风险

- 真实 UAC 弹框与取消不做自动化 — 错了会怎样：真实提权链路的问题只能靠真机人工复核发现。

## 交付后人工复核

- 真机在网页上关闭一次密码登录：弹出 UAC，点「是」后生效；再做一次点「否」，确认什么都没改 — 证据：D-01 构建产物
- 真机「检查本机」4 项结果与实际服务、防火墙一致 — 证据：D-01

## 访谈记录

见 `contract.md`（M1）「访谈记录」：本里程碑沿用第 3、4 轮（用户点击的删除按 G1/G2 执行）与第 9–11 轮裁决。

## 设计取舍

本次无需取舍：提权方式（以提权方式再启动自身 CLI）已在对照物 diagram.html 与 api-mock.md 第 8 节定稿。

## 变更记录

- 2026-12-10：技术栈从 Bun 改为 Go（标准库 + `golang.org/x/sys`），网页前端用 React + Vite + TypeScript。用户批准。证据见 `docs/research/2026-12-10-tech-stack-comparison.md` 和 `docs/research/2026-12-10-stack-measurements.md`，决策记在 #7。本文件只改了技术栈措辞和验收命令；验收条件的内容、强约束、对照物、黄金数据都不变。测试仍是零依赖 `.mjs` 黑盒测试，改用 `node --test` 运行；测试开始前会先构建 Go 程序，再测这个程序。
