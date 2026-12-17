# 备份与恢复

查看变更前的备份，预览将恢复的文件，在网页或命令行确认恢复并核对结果。

## Sub-features

- `backups-list` 查看备份内容并区分版本。
- `backups-restore` 预览、取消和确认恢复。
- `backups-readback` 读回文件、权限和恢复前的备份。
- `backups-timeout` 区分口令输入超时和认证失败。
- `backups-platforms` 核对跨平台产物和系统操作边界。

## How to get to it (user POV)

- 在 **主导航** 点 **备份与恢复**。从目标行点 **恢复**。
- 命令行：`backups --json` 列出备份。发起端用 `connect restore --manifest <manifest.json>`，被连接端用 `accept restore`。见 [CLI](./cli.md)。
- 只有当前操作员的 v2 记录可恢复。

## Driving it with Playwright and node:test

Preconditions:

- 按 [SKILL.md](../SKILL.md) 准备 Windows 工具链。先运行 `node ssh-easy-link/scripts/build.mjs --if-needed`。
- 只用测试创建的临时配置和备份。不要对个人配置执行恢复。
- 单测恢复可独立运行，不需要 `sshd`。`manage.test.mjs` 需要本机 `sshd` 在回环端口 22 提供 Ed25519 主机密钥，且端口 1 关闭。

1. **列表** (`backups-list`)。运行 `npm.cmd --prefix ssh-easy-link run test:e2e -- --trace off e2e/m4/backup.spec.mjs`。`.card .row` 按时间倒序显示操作和文件。v1 行只有 **只能查看**，v2 行有 **恢复**。
2. **恢复弹窗** (`backups-restore`)。点用户配置行的 **恢复**。在 `getByRole('dialog')` 核对 `.plan li` 中的文件和 **恢复前会先备份当前文件**。焦点在 **取消**。取消后 `app.restoreCalls` 为空。改选含 `sshd_config` 的测试行，出现 **需要管理员权限。**。确认后弹窗关闭，模拟恢复只执行一次。
3. **文件回读** (`backups-readback`)。运行 `node --test ssh-easy-link/tests/m1/backup.test.mjs`。测试先改名，再用 `backups --json` 取 v2 的 `manifest`。`connect restore --manifest` 指定该文件预览，退出码 `2`，配置字节不变。加 `--apply` 后退出码 `0`。原始字节和 `icacls` 回读的访问权限复原。新备份的 `manifest.json` 是 v2，文件摘要匹配恢复前的字节。v1 清单和目录外的清单都返回 `1`。
4. **口令超时** (`backups-timeout`)。运行 `node --test ssh-easy-link/tests/m1/link-timeout.test.mjs`。模拟远端断开和本机等待超时，报告 **等待输入密码超时**。模拟认证拒绝，报告 **密码验证未通过**。标准错误仍透传到终端。
5. **跨平台** (`backups-platforms`)。运行 `node --test --test-concurrency=1 ssh-easy-link/tests/m5/build.test.mjs ssh-easy-link/tests/m5/linux-adapter.test.mjs ssh-easy-link/tests/m5/macos-adapter.test.mjs`。`build.mjs --all` 的四个产物（`ssh-easy-link.exe`、`ssh-easy-link-linux-x64`、`ssh-easy-link-linux-arm64`、`ssh-easy-link-darwin-arm64`）都内嵌网页。模拟 Linux 拒绝提权后，配置、服务和备份不变。模拟 macOS 只引导用户进入系统设置。恢复客户端备份后，被删别名重新出现在列表。

## Gotchas

- 空沙箱没有恢复入口。网页测试提供 v1 和 v2 样本，只验证界面和请求。文件恢复以第 3 步的 Windows 沙箱回读为准，该用例不覆盖 `accept restore`。
- 文件备份恢复清单记录的文件和相关规则。服务安装状态不会还原。系统 Path 备份只能在管理员终端恢复，见 [SFTP 验证](sftp.md)。
- 交叉编译和模拟执行器证明不了 Linux 或 macOS 真机行为。
- `run.toml`、`README` 和 `ssh-easy-link/SKILL.md` 仍写三个平台产物。`linux-arm64` 已在 `scripts/build.mjs` 和 `tests/m5/build.test.mjs` 里。以脚本为准。
