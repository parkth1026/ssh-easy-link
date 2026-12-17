# 我能连的电脑

从空列表添加电脑，或通过列表和侧栏查看、连接、修改已保存的电脑。

## Sub-features

- `hosts-add` 从空列表进入添加页。
- `hosts-list` 检查全部电脑并区分受管与手写配置。
- `hosts-sidebar` 从侧栏切换电脑。
- `hosts-detail` 查看六项检查和失败原因。
- `hosts-terminal` 打开终端或复制连接命令。
- `hosts-manage` 改名、修改地址、核对身份、删除或接管配置。
- `hosts-shell` 启动、复用并退出本机服务。
- `hosts-layout` 切换外观并检查窄窗口。

## How to get to it (user POV)

- 双击 `ssh-easy-link.exe`。浏览器打开本地回环页面，首页就是 **我能连的电脑**。
- 空列表中央和非空列表右上角都有 **连一台新电脑**。
- 点卡片上的名字，或点侧栏 **已保存的电脑** 下的名字，进入详情。
- 宽窗口在 **外观主题** 里选 **自动**、**浅色** 或 **深色**。窄窗口点 **切换外观**。
- 终端：`connect list [--check] --json`、`connect test --alias <A> --json`。见 [CLI](./cli.md)。

## Driving it with Playwright and OpenSSH

Preconditions:

- 按 [SKILL.md](../SKILL.md) 准备 Windows、系统 OpenSSH 和 Chromium 无头浏览器。
- 空列表路径用新沙箱。其余网页用例由 `e2e/m2/fixtures.mjs` 预置 4 台受管和 2 台手写主机，地址是 `192.0.2.10` 到 `192.0.2.15`。
- 终端真实拉起用例需要目标端口在 8 秒内返回 `SSH-2.0-OpenSSH` 开头的握手。

1. **空列表** (`hosts-add`)。运行 `.\run.cmd verify.instance`。脚本点 `getByRole('button', { name: '连一台新电脑' })`。报告里 `openPair`、`form`、`noSubmit`、`hostsAfter` 为 `PASS`，`observed.pairRequests=0`，`hostsAfter=0`。
2. **列表** (`hosts-list`)。运行 `npm.cmd --prefix ssh-easy-link run test:e2e -- --trace off e2e/m2/list.spec.mjs`。进入列表即自动检查。检查期间 **全部测试** 禁用，`.hcard .pill` 显示 **检查中**。受管卡显示 **能连上**、**连不上**、**免密失效** 或 **身份变了**。手写卡只显示 **端口已通** 或 **连不上**。
3. **侧栏** (`hosts-sidebar`)。同一文件。1280 像素宽时 `.side-host-btn` 与卡片链接顺序一致：先受管后手写，数字 2 排在 10 前。点名字后一级标题随选择变化，当前按钮 `aria-current="true"`。
4. **详情** (`hosts-detail`)。运行 `npm.cmd --prefix ssh-easy-link run test:e2e -- --trace off e2e/m2/detail.spec.mjs`。点别名链接，再点 **查看明细**，`.checks li` 共六项。最后一项见 [SFTP 验证](sftp.md)。**再测一次** 期间按钮禁用，全通过后明细折叠。TCP 失败时 `.banner.bad` 提供 **改地址**，免密失效时提供 **重新配对**。手写配置点 **完整测试** 后仍只读。
5. **终端与复制** (`hosts-terminal`)。同 `list.spec.mjs` 与 `detail.spec.mjs`。点 **连接** 后 `app.terminalCalls` 记录 `ssh <别名>`。点 **复制 ssh** 或详情的 **复制** 后按钮变 **已复制**，`app.clipboardCalls` 记录同一命令。真实拉起另跑 `node --test --test-name-pattern=真实拉起系统 ssh-easy-link/tests/m2/shell.test.mjs`。
6. **管理** (`hosts-manage`)。运行 `npm.cmd --prefix ssh-easy-link run test:e2e -- --trace off e2e/m2/dialogs.spec.mjs`。改名重名原位阻止。每个确认框先列 `.plan li` 全部步骤；取消时执行请求为零，确认时只发一次。**保存并测试** 后重新测试地址。**身份变了** 打开新旧指纹对比，默认聚焦 **先不连**。**删除** 可切换收回钥匙，计划随之更新。手写配置用 **交给本程序管理**。
7. **启动与退出** (`hosts-shell`)。运行 `npm.cmd --prefix ssh-easy-link run test:e2e -- --trace off e2e/m2/shell.spec.mjs`。首次打开后地址栏的 `#t=` 清空。再次启动复用同一端口。保留一个页签 60 秒后仍能点 **全部测试**。关闭最后一个页签后进程在 60 到 65 秒内退出。服务断开时原页面显示 **无法连接本机服务** 和 **重新检测**。每条 `/api/*` 缺令牌或错令牌时返回 403，且不调用引擎。
8. **外观** (`hosts-layout`)。运行 `npm.cmd --prefix ssh-easy-link run test:e2e -- --trace off e2e/m2/visual.spec.mjs`。1280 和 700 像素宽下无横向滚动、无外部请求。自动、浅色、深色三态的 `aria-pressed` 与实际背景色一致。

## Gotchas

- 空沙箱没有主机，不能用它证明排序或管理。缺数据时记失败项和缺少的条件。
- 网页用例只记录终端和剪贴板调用，不证明系统真的打开了终端或写了剪贴板。
- 侧栏底部的 **这台电脑：** 行在每页显示本机主机名、IP 和账号。截图和 ARIA 快照只能留在 `artifacts/`，对外先脱敏。
- 界面默认中文。**语言** 组切到 **EN** 后标签变英文，本地图的中文句柄全部失效。验证时保持中文，或改用角色定位。
