# ssh-easy-link

让不懂命令行的人也能把两台电脑用 SSH 连起来；AI 通过 `--json` 命令行驱动同一套能力。

| 目录 | 内容 |
|---|---|
| `ssh-easy-link/` | 跨平台 Go 单文件实现，提供本地网页界面与 `--json` CLI。地图 #7 |
| `spikes/` | 跨平台重写早期的可行性实测与界面样图。地图 #7 |

> 注：旧版仅支持 Windows 的 C# 实现 `windows-ssh-link/`（地图 #6）已完成 CLI 契约固化并从主干退役，完整历史归档于 Git 提交记录。

## Windows 本地回归

准备 Windows x64、Git、Node.js 22.12 或更高版本、npm、Go 1.27.4 和系统 OpenSSH 客户端。在仓库根目录安装依赖和无头浏览器。

```powershell
npm --prefix ssh-easy-link ci --ignore-scripts --no-audit --no-fund
npm --prefix ssh-easy-link exec -- playwright install chromium --only-shell
```

- 检查网页能否正常使用，运行 `node ssh-easy-link/scripts/verify-instance.mjs`。它在隔离实例中从空列表打开配对页，核对未提交连接，并在退出后保留脱敏报告。
- 配对快测运行 `npm --prefix ssh-easy-link run verify`。它使用内存中的 SSH 服务端，无需启动本机 `sshd`。
- 发布前运行 `npm --prefix ssh-easy-link run verify:release`。本机 `sshd` 须在回环端口 22 提供 Ed25519 主机密钥。命令依次执行 Go 与 M1–M5 测试、Playwright 端到端测试和配对快测。任一步失败即停止。

以上命令均不验证虚拟机或真实远端主机。查看[按功能选择验收步骤](.agents/skills/verify-ssh-easy-link/features/README.md)和[配对报告与单项复跑方法](.agents/skills/verify-ssh-easy-link/SKILL.md#drive)。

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
