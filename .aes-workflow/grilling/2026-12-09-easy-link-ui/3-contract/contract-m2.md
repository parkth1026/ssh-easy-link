# Goal Contract: ssh-easy-link M2 —— 本地网页外壳与「我能连的电脑」

- Status: Blocked
- Target: `ssh-easy-link/`（在 M1 引擎之上加网页入口）
- Updated: 2026-12-10
- 里程碑家族：M1 `contract.md` → 本文件 M2 → `contract-m3.md` → `contract-m4.md` → `contract-m5.md`

## 原始请求

> 我需要管理 本机存在的 ssh 还有 修改本机允许的一些设置能力， 比如 修改ssh 名字之类 。 还有 连接测试等 。 所有管理能力都要包含 。你自主设计

> 你要发挥好你的 美学，按照行业最佳实践

## 目标

小白双击程序就在浏览器里看到并管理这台电脑能连的全部电脑：一眼看出哪台能连、一键连过去或复制命令、出问题就地修，所有改动先看计划再执行。

## 范围

做：
- 无参数启动时在 `127.0.0.1` 随机端口起本地服务，带一次性令牌打开默认浏览器；单实例复用；最后一个页面断开 60 秒后退出；兜底页 `S1`。
- 「我能连的电脑」区全部场景：`O1`、`O2`、`O3`、`O4`、`O5`、`O6`、`O7`、`O8`、`O9`、`O10`、`O11`、`O12`、`O13`、`O14`（见 `../2-prototype/mock.html`）。
- 外框：侧栏三区导航（另两区在 M4 填内容，M2 显示占位）、三态主题、全屏与半屏分屏两种视口。
- 后台写剪贴板（`purpose:final`）；内嵌思源宋体常用字子集（OFL）。
- 接口：`api-mock.md` 第 1、2、3、7、8 节中属于本区的部分，与 M1 CLI 共用引擎。

不做：
- 配对工作台 `P*` 与「连一台新电脑」入口的内容（M3，入口按钮先跳到占位）。
- 「别人连我」「备份与恢复」两区的内容与提权（M4）；Linux / macOS（M5）。
- 手机端布局。

## 强约束

- 确认版对照物不得修改：`../2-prototype/mock.html`、`behavior.md`、`api-mock.md`、`example-run.md`、`diagram.html`。
- 界面复刻精度 = 状态级：逐场景断言状态、关键文案、按钮及顺序、默认焦点、禁用条件与 `mock.html` 一致；不比像素，颜色与间距交付后人工复核。
- E2E 三件套（第 12 轮加「spec 先行」）：`ssh-easy-link/e2e/m2/` 下的 spec 必须先根据 `mock.html` 写好并**单独提交**，之后才写产品实现；spec 提交后不可修改（执行 Agent 改的是产品不是尺子）；连续三次通过才算过，首跑红次跑绿判 flaky，flaky 隔离并在交付报告单列；不许用 sleep、retry、skip、放宽断言、换更脆的选择器让 E2E 变绿。
- 只监听 `127.0.0.1`；所有接口校验 `X-Token`，无令牌或错令牌返回 403；令牌只出现在启动 URL 的 `#t=` 片段，页面读出后从地址栏抹掉。
- 网页「做事」接口返回与 CLI `--json` 逐字段相同的 SchemaVersion=2 Report；改动类接口一律 `apply:false` 出计划、`apply:true` 才执行。
- 剪贴板只由后台写：`final` 带 `ExcludeClipboardContentFromMonitorProcessing`；页面不能写任意文本进引导格式。
- 测试不读写开发机的真实系统剪贴板：经剪贴板适配器接口注入假剪贴板，断言写入的文本与格式标志；真实剪贴板交付后人工复核（第 12 轮裁决）。
- 页面运行时不请求任何外网资源（字体、脚本、图片全部内嵌或由本地服务提供）。
- M1 契约的全部强约束继续有效（CLI 兼容、备份、受管区块、沙箱测试、公开仓库脱敏、不自己提权）。
- 开发依赖只加 `@playwright/test`（第 10 轮裁决），只用于开发机测试，不进交付程序。

## 自主边界

不用问，直接定：
- 前端用 React + Vite + TypeScript（2026-12-10 用户批准引入 React 运行时依赖）；组件拆分、状态管理、路由方式。
- 设计令牌、字体子集的生成方式（从 `mock.html` 的令牌出发）。
- 单实例复用的实现机制、60 秒计时细节。

必须停下来问：
- 加除 `@playwright/test` 以外的任何依赖。
- 偏离 `mock.html` 的信息层级、场景状态或文案。
- 改 `api-mock.md` 的字段、状态闭集或错误码。

## 读什么

- `../2-prototype/mock.html`：界面状态对照物（场景编号 O1–O14、S1）。
- `../2-prototype/behavior.md`：G1–G8 总则与第 1–17 行。
- `../2-prototype/api-mock.md`：第 1、2、3、4（剪贴板 `final`）、7、8 节。
- `../2-prototype/diagram.html`：网页界面与引擎的边界。
- `./contract.md`：M1 契约（引擎与 CLI 的既有约束）。

## 要落盘的东西

- D-01: `ssh-easy-link/` 下的本地服务、前端页面与静态资源（含字体子集）。
- D-02: `ssh-easy-link/e2e/m2/`：`shell.spec.mjs`、`list.spec.mjs`、`detail.spec.mjs`、`dialogs.spec.mjs`、`visual.spec.mjs`；ssh-easy-link/playwright.config.mjs。
- D-03: `ssh-easy-link/tests/m2/`：`clipboard.test.mjs`、`api-parity.test.mjs`。
- D-04: 每次 E2E 运行留下的逐场景截图（包外 `artifacts/`，供人工复核）。

## 验收条件

- AC-001: 启动与令牌安全：无参数启动后浏览器打开带 `#t=` 的本地地址；服务只监听 127.0.0.1；无令牌或错令牌的请求返回 403 `BAD_TOKEN`；再次启动复用已有实例；最后一个页面断开 60 秒后进程退出；服务退出后页面显示 `S1`。错了会怎样：局域网里任何人都能改这台电脑的 SSH，这是安全事故。
  - Verify: [A] `cd ssh-easy-link && node --test tests/m2/shell.test.mjs && npx playwright test --config playwright.config.mjs e2e/m2/shell.spec.mjs` → 退出码 0
- AC-002: 列表页 `O12`→`O1`、`O11`：同一 Web 实例首次加载非空清单时只快检缺少结果的主机。空清单不检测。配置未变时，详情返回、切换页面、取消添加、重复导航、刷新和第二个标签页均复用结果或进行中的任务，新增快检请求和登录均为 0。手动全部测试和单台完整测试按范围执行。各主机独立显示上次检测时间和结果，更新时标注「更新中」并保留操作。只有尚无结果的主机显示「检查中」。配置、密钥或信任变化时只更新受影响的主机。受管主机四种状态与手写条目两种状态的卡片、行内操作（连接 / 复制 / 怎么修 / 重新配对 / 指纹对比）与 `mock.html` 状态级一致。错了会怎样：最常用的操作坏了，或者状态误导用户。
  - Verify: [A] `cd ssh-easy-link && npx playwright test --config playwright.config.mjs e2e/m2/list.spec.mjs` → 连续三次退出码 0
- AC-003: 详情页 `O2`、`O3`、`O4`、`O5`、`O13`：全通时检查项折叠为一行、失败或测试中自动展开；异常态顶部横幅给就地修复主按钮；「连接」打开系统终端执行 `ssh {别名}`（测试中由假适配器记录）。错了会怎样：用户找不到怎么修，卡住。
  - Verify: [A] `cd ssh-easy-link && npx playwright test --config playwright.config.mjs e2e/m2/detail.spec.mjs` → 连续三次退出码 0
- AC-004: 管理弹窗 `O6`–`O10`、`O14`：逐行显示 `State=PLAN` 计划，点确定才以 `apply:true` 执行；危险确认默认焦点在安全按钮；`O8` 未勾选「我确认对方电脑重装过系统」前「信任新身份」禁用；重名、非法字符在计划阶段原位标红并禁用按钮。错了会怎样：没确认就改了，或者危险操作按一下回车就执行。
  - Verify: [A] `cd ssh-easy-link && npx playwright test --config playwright.config.mjs e2e/m2/dialogs.spec.mjs` → 连续三次退出码 0
- AC-005: 复制走后台剪贴板：`POST /api/clipboard {purpose:"final"}` 后，假剪贴板记录到正确文本，且请求的格式标志含 `ExcludeClipboardContentFromMonitorProcessing`；网页每个改动接口的 Report 与同参数 CLI `--json` 逐字段相同。错了会怎样：RDM 剪贴板死锁复发；网页与 AI 看到的结果不一致。
  - Verify: [A] `cd ssh-easy-link && node --test tests/m2/clipboard.test.mjs tests/m2/api-parity.test.mjs` → 退出码 0
- AC-006: 视觉与视口：断网环境下页面完整渲染、零外网请求；内嵌宋体子集加载成功；自动 / 浅色 / 深色三态切换生效；1280×800 与 700×800 两种视口下所有 O 场景无横向滚动，600–959px 显示单行顶栏。错了会怎样：断网后样式错乱，半屏布局错位。
  - Verify: [A] `cd ssh-easy-link && npx playwright test --config playwright.config.mjs e2e/m2/visual.spec.mjs` → 连续三次退出码 0

## 挡着的事

- M1 尚未交付。解除条件：`contract.md`（M1）全部 AC 通过并合入 `main`。

## 残留风险

- 颜色、间距、字体观感不做自动判定（第 9 轮裁决状态级） — 错了会怎样：视觉偏离 Claude 风格要到人工复核才发现。
- RDM 剪贴板死锁只能真机验证 — 错了会怎样：远程桌面场景下剪贴板卡死。

## 交付后人工复核

- 对照 `mock.html` 逐场景看 E2E 截图的颜色、间距、字体观感 — 证据：D-04
- 经 RDM 远程桌面复制 `ssh {别名}` 后剪贴板不死锁 — 证据：D-01 构建产物
- 真实剪贴板写入后用剪贴板查看工具确认含 `ExcludeClipboardContentFromMonitorProcessing` 格式 — 证据：D-01 构建产物

## 访谈记录

见 `contract.md`（M1）「访谈记录」：本里程碑沿用第 9–11 轮裁决（拆分、状态级精度、`@playwright/test`、25 条 AC 照草案）。

## 设计取舍

本次无需取舍：网页形态、视觉与交互已在对照物阶段 v3.3 定稿，实现路径中没有改变外部契约的分叉。

## 变更记录

- 2026-12-10：技术栈从 Bun 改为 Go（标准库 + `golang.org/x/sys`），网页前端用 React + Vite + TypeScript。用户批准。证据见 `docs/research/2026-12-10-tech-stack-comparison.md` 和 `docs/research/2026-12-10-stack-measurements.md`，决策记在 #7。本文件只改了技术栈措辞和验收命令；验收条件的内容、强约束、对照物、黄金数据都不变。测试仍是零依赖 `.mjs` 黑盒测试，改用 `node --test` 运行；测试开始前会先构建 Go 程序，再测这个程序。前端允许 React 运行时依赖，构建产物用 Go `embed.FS` 打进单文件程序。
