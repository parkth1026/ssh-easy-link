# ssh-easy-link

让不懂命令行的人也能把两台电脑用 SSH 连起来；AI 通过 `--json` 命令行驱动同一套能力。

| 目录 | 内容 |
|---|---|
| `ssh-easy-link/` | 跨平台 Go 单文件实现，提供本地网页界面与 `--json` CLI。地图 #7 |
| `spikes/` | 跨平台重写早期的可行性实测与界面样图。地图 #7 |

> 注：旧版仅支持 Windows 的 C# 实现 `windows-ssh-link/`（地图 #6）已完成 CLI 契约固化并从主干退役，完整历史归档于 Git 提交记录。

## Windows 本地回归

准备 Windows x64、Git、Node.js 22.13 或更高的 22.x 版本、npm、Go 1.27.4 和系统 OpenSSH 客户端。在仓库根目录安装依赖和无头浏览器。

```powershell
npm --prefix ssh-easy-link ci --ignore-scripts --no-audit --no-fund
npm --prefix ssh-easy-link exec -- playwright install chromium --only-shell
```

- 检查网页能否正常使用，运行 `.\run.cmd verify.instance`。它在隔离实例中从空列表刷新并打开配对页，核对未提交连接，并在退出后保留脱敏报告。
- 配对快测运行 `.\run.cmd verify.ssh`。它使用内存中的 SSH 服务端，无需启动本机 `sshd`。
- 在 Windows PowerShell 里单独复跑浏览器用例时，用 `npm.cmd` 保留 Playwright 参数。例如 `npm.cmd --prefix ssh-easy-link run test:e2e -- --trace off --grep "AC-001 I7" e2e/m4/inbound.spec.mjs`。
- 发布前运行 `.\run.cmd verify.release`。本机 `sshd` 须在回环端口 22 提供 Ed25519 主机密钥。命令依次执行 Go 与 M1–M5 测试、Playwright 端到端测试、正式程序的启动与刷新和配对快测。发布验收始终跑完整计划。任一步失败即停止，后续阶段标为 `NOT_RUN`。
- 在 `ssh-easy-link/artifacts/verify/` 查看同一轮的 `release-<UUID>.md`、`.json` 和同名子目录。报告记录 Git 版本、工作区是否有改动、程序摘要、各阶段状态和用例计数。
- 提交前运行 `.\run.cmd gate.delivery`，确认 Git 暂存区包含启动和验收所需的入口及依赖。每轮验收使用独立的程序目录。报告写入 `ssh-easy-link/artifacts/verify/`。
- 试用时运行 `.\run.cmd prod.web`。仅替换同程序路径、同数据目录的空闲试用实例。启动日志不含登录令牌。

以上命令均不验证虚拟机或真实远端主机。查看[按功能选择验收步骤](.agents/skills/verify-ssh-easy-link/features/README.md)和[配对报告与单项复跑方法](.agents/skills/verify-ssh-easy-link/SKILL.md#drive)。

## 刷新与重新打开

双击程序打开网页。按 F5 刷新后，页面会重新加载电脑列表。未保存的表单内容会清空。程序不会自动重复执行连接、配对或恢复操作。

- 看到「无法连接本机服务」时，网页会在 1 秒、2 秒、4 秒的间隔后重试。也可以点击「重新检测」。
- 看到「页面授权已失效」时，重新双击程序，使用新打开的标签页。复制地址栏中的网址到新标签页不会带上授权。浏览器禁止标签页存储时，刷新也需要重新打开程序。
- 关闭最后一个标签页后，程序会在空闲满 60 秒时退出。

## 选择本机终端（Windows）

1. 在网页左下角打开「本机终端」。窗口较窄时，点击顶部外观按钮旁的终端图标。
2. 保留「自动选择」，或指定一个程序后点击「保存」。本机当前用户的所有连接共用这项设置。
3. 点击「连接」。网页会提示本机启动的程序。使用 PowerShell 7 时，提示中会显示本机版本号。登录后，命令由远端的默认环境执行。断开连接后会回到本机。

自动选择依次检查本机的 PowerShell 7、Windows PowerShell、Git Bash 和 CMD。指定程序不可用时，程序按相同顺序重新选择，并在网页提示结果。

这项设置只影响 Windows 本机从网页启动 SSH 的方式。程序不探测远端软件，不改远端默认设置，也不改每台电脑的 SSH 配置。可在「备份与恢复」里恢复修改前的选择。

## Issue 编号对照

历史提交里的编号来自原仓库 parking-agents，GitHub 会把旧链接自动跳转到这里。

| 原仓库 | 本仓库 |
|---|---|
| #199（地图） | #6 |
| #200 | #1 |
| #201 | #2 |
| #202 | #3 |
| #203 | #4 |
| #204 | #5 |
