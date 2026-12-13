# 备份与恢复

查看变更前的备份，预览将恢复的文件，在网页或命令行确认恢复并核对结果。

## Sub-features

- `backups-list` 查看备份内容并区分版本。
- `backups-restore` 预览、取消和确认恢复。
- `backups-cli` 验证 CLI (命令行接口) 的计划与执行结果。
- `backups-readback` 回读文件、权限和恢复前的备份。
- `backups-timeout` 区分口令输入超时和认证失败。
- `backups-platforms` 核对跨平台产物和系统操作边界。

## How to get to it (user POV)

在 **主导航** 点 **备份与恢复**。从目标行点 **恢复**。命令行用 `backups --json` 列出备份。发起端用 `connect restore`，被连接端用 `accept restore`。只选当前操作员的可恢复记录。

## Driving it with Playwright and node:test

Preconditions:

- 在 Windows 按 [主技能](../SKILL.md) 准备工具。先运行 `node ssh-easy-link/scripts/build.mjs --if-needed`。使用测试创建的临时配置和备份。不要对个人配置执行恢复。
- `manage.test.mjs` 要求本机 sshd 在回环端口 22 提供 Ed25519 主机密钥，端口 1 关闭。只用测试中不存在的账号。单测恢复可独立运行，无需启动 sshd。

1. **列表**。运行 `npm.cmd --prefix ssh-easy-link run test:e2e -- --trace off e2e/m4/backup.spec.mjs`。检查 `.card .row` 按时间倒序显示操作和文件。v1 行只有 **只能查看**，v2 行有 **恢复**。
2. **恢复弹窗**。点用户配置行的 **恢复**。在 `getByRole('dialog')` 核对 `.plan li` 中的文件和 **恢复前会先备份当前文件**。焦点应在 **取消**。取消后 `app.restoreCalls` 为空。改选含 `sshd_config` 的测试行，应出现 **需要管理员权限。** 确认后弹窗关闭，模拟恢复只执行一次。
3. **计划与执行**。运行 `node --test ssh-easy-link/tests/m1/cli-compat.test.mjs ssh-easy-link/tests/m1/manage.test.mjs ssh-easy-link/tests/m4/accept-cli.test.mjs`。对有效的 `connect rename` 和 `accept` 变更，先用 `--json` 预览。核对退出码 2、`Executed=false`、全部 `PLAN` 行和 `Meta.needsAdmin`。比较配置、指纹文件和备份目录，确认预览未改写。授权的沙箱执行加 `--apply` 后检查退出码 0 和实际改动。缺少必需权限时应失败，CLI 不自行提权。
4. **文件回读**。运行 `node --test ssh-easy-link/tests/m1/backup.test.mjs`。测试先改名，再用 `backups --json` 取 v2 的 `manifest`。用 `connect restore --manifest` 指定该文件预览，退出码应为 2，配置字节不变。加 `--apply` 执行后退出码应为 0。原始字节和 `icacls` 回读的访问权限应复原。新备份的 `manifest.json` 应为 v2，文件摘要应匹配恢复前的字节。v1 和目录外的清单均应返回 1。
5. **口令超时**。运行 `node --test ssh-easy-link/tests/m1/link-timeout.test.mjs`。模拟远端断开和本机等待超时，应报告 **等待输入密码超时**。模拟认证拒绝应报告 **密码验证未通过**。核对终端仍可见标准错误。
6. **跨平台**。运行 `node --test ssh-easy-link/tests/m5/build.test.mjs ssh-easy-link/tests/m5/linux-adapter.test.mjs ssh-easy-link/tests/m5/macos-adapter.test.mjs`。检查 Windows x64、Linux x64 和 macOS arm64 产物内嵌网页。模拟 Linux 拒绝提权后配置、服务和备份应不变。模拟 macOS 只引导用户进入系统设置。恢复客户端备份后，被删别名应重新出现在列表。

## Gotchas

- 空沙箱没有恢复入口。网页测试提供 v1 和 v2 样本，只验证界面和请求。文件恢复以第 4 步的 Windows 沙箱回读为准。该用例不覆盖 `accept restore`。
- 恢复范围限于清单记录的文件和相关规则。服务安装状态不会随之还原。交叉编译和模拟执行器不能证明 Linux 或 macOS 真机行为。
