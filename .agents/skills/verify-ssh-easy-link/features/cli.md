# 命令行 --json

在终端用 `ssh-easy-link.exe <组> <动作> --json` 查询和变更。CLI 与网页共用同一引擎和 `SchemaVersion=2` 报告。

## Sub-features

- `cli-read` 只读查询：`connect list`、`connect check`、`accept status`、`backups`、`--help`、`--version`。
- `cli-plan` 改动动作默认只输出计划。
- `cli-apply` 加 `--apply` 后执行，并在改本机文件前写 v2 备份。
- `cli-errors` 参数错误、操作错误和 `Meta.code`。
- `cli-restore` `connect restore --manifest` 的预览、执行和回读。
- `cli-interactive` `connect link --apply`、`connect repair --apply` 只由用户在交互终端运行。
- `cli-platforms` `accept` 在 Linux 和 macOS 上的边界。

## How to get to it (user POV)

- 终端里运行 `dist\ssh-easy-link.exe --help` 查看全部命令，`--version` 查看版本。
- 发起端命令以 `connect` 开头。被连接端命令以 `accept` 开头。`backups` 列出备份。
- `accept status` 的输出与网页 `GET /api/local` 相同。

## Driving it with node:test and PowerShell

Preconditions:

- 按 [SKILL.md](../SKILL.md) 的 Launch 方式 C 建沙箱。每条命令带 `SSH_EASY_LINK_HOME` 和 `SSH_EASY_LINK_DATA`，stdin 关闭。
- 不要对个人 `~/.ssh` 运行任何改动命令。`SSH_EASY_LINK_LOCAL_SANDBOX`、`SSH_EASY_LINK_FAKE_*` 等替身只在测试套件里用。

1. **只读** (`cli-read`)。运行 `connect check --json`、`connect list --json`、`backups --json`。退出码都是 `0`。空沙箱的 `list` 返回 `{"hosts":[]}`，`backups` 返回 `{"backups":[]}`。`connect check` 的 `Success=true`，可带 `WARN`、`INFO` 行。
2. **手写条目** (`cli-read`)。在 `<home>\.ssh\config` 写入 `Host demo` 块，含 `HostName 192.0.2.10`、`User golden-nobody`、`Port 22`。`connect list --json` 列出 `demo`，未受管。
3. **接管计划** (`cli-plan`)。运行 `connect adopt --alias demo --json`。退出码 `2`，`Executed=false`，`Rows` 全是 `State="PLAN"`，`Meta.needsAdmin=false`。前后 `config` 的 SHA-256 相同。
4. **接管执行** (`cli-apply`)。运行 `connect adopt --alias demo --apply --json`。退出码 `0`，无 `FAIL` 行。`connect list --json` 显示 `demo` 已受管。`config` 出现 `# BEGIN WINDOWS-SSH-LINK demo` 和对应 `END` 行，其余字节不变。
5. **改名** (`cli-plan`、`cli-apply`)。`connect rename --alias demo --new-alias demo2 --json` 退出码 `2`。加 `--apply` 后退出码 `0`。`connect list --json` 只剩 `demo2`。`backups --json` 列出接管与改名两条 `format:2` 记录，`restorable:true`。
6. **错误分级** (`cli-errors`)。`connect bogus --json` 退出码 `1`，首个 `FAIL` 行的 `Stage` 是 `参数/环境错误`。`connect rename --alias nope --new-alias x --json` 退出码 `1`，`Meta.code="NO_SUCH_HOST"`，不出计划。
7. **恢复** (`cli-restore`)。运行 `node --test ssh-easy-link/tests/m1/backup.test.mjs`。`connect restore --manifest <v2 清单> --json` 退出码 `2`，配置字节不变。加 `--apply` 后退出码 `0`，原始字节与 `icacls` 回读的 DACL 复原，并新增一条恢复前备份。v1 清单和备份目录外的清单退出码 `1`。
8. **契约差分** (`cli-errors`)。运行 `node --test --test-concurrency=1 ssh-easy-link/tests/m1/cli-compat.test.mjs ssh-easy-link/tests/m1/config-golden.test.mjs ssh-easy-link/tests/m1/binary.test.mjs`。核对每条命令的退出码、顶层字段和 `PLAN` 行。`rename`、`adopt` 的结果与 golden 文件逐字节相同。管道能读到完整 JSON。
9. **被连接端** (`cli-apply`、`cli-platforms`)。运行 `node --test --test-concurrency=1 ssh-easy-link/tests/m4/accept-cli.test.mjs ssh-easy-link/tests/m5/linux-adapter.test.mjs ssh-easy-link/tests/m5/macos-adapter.test.mjs`。在沙箱执行器上核对 `NO_AUTHORIZED_KEYS`、`needsAdmin` 和命令日志。

## Gotchas

- 退出码 `2` 表示只出了计划。`Executed=false` 不等于成功，也不等于失败。
- 读全部 `PLAN` 行。不能只看 `Rows[0]`。
- 报告含 `Machine`、`User`、`Rows[].Detail`、密钥注释 `ssh-link-<主机名>` 和带真实用户名的备份路径。原始 JSON 只留在 `artifacts/`，对外只抄退出码和行状态。
- `Meta.needsAdmin=true` 的命令加 `--apply` 时必须在管理员终端运行。CLI 不自弹提权框。
- `connect keygen --no-passphrase` 在空沙箱里先出计划（退出码 `2`）。已有密钥时直接返回 `操作错误`（退出码 `1`）。
- `connect link`、`connect repair` 需要交互密码，代理不运行。需要配对证明时用 `.\run.cmd verify.ssh`。
- Windows 产物是 GUI 子系统。管道下 `--json` 输出完整。在已有控制台里会 `AttachConsole`。
