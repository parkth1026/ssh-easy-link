# 查看和管理电脑

从空列表开始添加电脑，或通过列表和侧栏检查、连接、修改已保存的电脑。

## Sub-features

- `hosts-add` 从空列表进入添加页。
- `hosts-list` 检查全部电脑并区分受管与手写配置。
- `hosts-sidebar` 从侧栏切换电脑。
- `hosts-detail` 查看五项检查和失败原因。
- `hosts-terminal` 打开终端或复制连接命令。
- `hosts-manage` 改名、修改地址、核对身份、删除或接管配置。
- `hosts-shell` 启动、复用并退出本机服务。
- `hosts-layout` 切换外观并检查窄窗口。

## How to get to it (user POV)

打开 **我能连的电脑**。空列表中央和非空列表右上角都有 **连一台新电脑** 入口。点卡片上的名字或侧栏 **已保存的电脑** 下的名字进入详情。

宽窗口在 **外观主题** 里选 **自动**、**浅色** 或 **深色**。窄窗口点 **切换外观**。

## Driving it with Playwright and OpenSSH

Preconditions:

- 按 [主技能](../SKILL.md) 准备 Windows、系统 OpenSSH 和 Playwright。空列表用新沙箱。其余网页用例由 `e2e/m2/fixtures.mjs` 提供模拟主机和检查结果。
- 在仓库根目录运行 `npm.cmd --prefix ssh-easy-link run test:e2e -- --trace off e2e/m2/list e2e/m2/detail e2e/m2/dialogs`。

1. **空列表**。运行 `.\run.cmd verify.instance`。脚本从 **还没有连好的电脑** 点 `getByRole('button', { name: '连一台新电脑' })`。同名标题出现，地址和账号为空且可编辑，**先填对方地址与账号** 禁用。核对报告中 `openPair`、`form`、`noSubmit` 和 `hostsAfter`。进入[配对页](pairing.md)后应无提交，主机列表仍为空。
2. **列表**。点 **全部测试**。检查期间按钮禁用，`.hcard .pill` 显示 **检查中**。结束后按钮恢复。受管卡显示 **能连上**、**连不上**、**免密失效** 或 **身份变了**。手写配置只显示 **端口已通** 或 **连不上**。
3. **侧栏**。在 1280 像素宽的窗口比较 `.side-host-btn` 和卡片链接。两处都先列受管电脑，同组数字 2 排在 10 前。依次点两个名字。一级标题随选择变化，当前按钮有 `aria-current="true"`。
4. **详情**。点卡片的别名链接，再点 **查看明细**。`.checks li` 应有五项。点 **再测一次** 后按钮暂时禁用，全通过后明细折叠。连接失败时 `.banner.bad` 提供 **改地址**，免密失效时提供 **重新配对**。手写配置点 **完整测试** 后仍只读。
5. **终端与复制**。分别点列表和详情的 **连接**，再点侧栏的 **终端连接** 加别名。核对 `app.terminalCalls` 中的命令与所选别名一致。点列表的 **复制 ssh** 加别名或详情 `.code` 内的 **复制**。核对 **已复制** 和 `app.clipboardCalls` 中的命令。
6. **管理**。点 **名字** 或 **对方地址与端口** 行的 **修改**。重名应阻止提交。核对弹窗 `.plan li` 的全部步骤，点 **保存并测试** 后应重新测试地址。从 **身份变了** 或 **重新确认身份** 打开新旧指纹对比，默认聚焦 **先不连**。点 **删除** 后切换收回钥匙选项，计划应更新。手写配置用 **交给本程序管理**。取消时执行请求为零，确认时只发一次。
7. 启动与退出单跑 `npm.cmd --prefix ssh-easy-link run test:e2e -- --trace off e2e/m2/shell`。首次打开后地址栏片段清空，再次启动复用同一端口。保留一个页签 60 秒后仍能点 **全部测试**。关闭最后一个页签后，进程应在满 60 秒且不足 65 秒时退出。服务断开时原页面显示 **无法连接本机服务**，并提供 **重新检测** 按钮。

8. **外观**。运行 `npm.cmd --prefix ssh-easy-link run test:e2e -- --trace off e2e/m2/visual`。在 1280 和 700 像素宽的窗口检查页面没有横向滚动和外部请求。宽窗口核对当前主题的 `aria-pressed` 和实际背景色。窄窗口核对按钮名称随主题变化。

## Gotchas

- 空沙箱没有主机，不能用它证明排序或管理。缺少预期数据时记录失败项和缺少的条件。
- 网页测试只记录终端和剪贴板调用。另跑 `node ssh-easy-link/scripts/build.mjs --if-needed`，再跑 `node --test --test-name-pattern=真实拉起系统 ssh-easy-link/tests/m2/shell.test.mjs`。该用例清空 `SSH_EASY_LINK_FAKE_TERMINAL` 并设 `SSH_EASY_LINK_TERMINAL_HIDE=1`。目标端口须在 8 秒内收到 `SSH-2.0-OpenSSH` 开头的握手。交互输入和登录仍未验证。
