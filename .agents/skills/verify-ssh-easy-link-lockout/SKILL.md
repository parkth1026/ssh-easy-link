---
name: verify-ssh-easy-link-lockout
description: "对 ssh-easy-link 的 accept 命令做有界穷举验证：任意 accept 变更序列之后，本机至少还有一把授权钥匙，或密码登录开着（拒绝锁死）。改动 internal/engine 下 local.go 的 password-login、revoke、setup，backup.go 的 restoreFiles，或 sshdconfig.go 的解析后运行。一条命令，默认约 10 秒。"
---

# Verify ssh-easy-link lockout

**性质。** 任意 `accept` 变更执行之后（成功或失败），本机至少留一把授权钥匙，或者 `sshd_config` 允许密码登录。

**危害。** 性质被破坏时，任何电脑都无法再 SSH 进本机，只能到现场恢复。

## 运行

在仓库根目录执行：

```powershell
node .agents/skills/verify-ssh-easy-link-lockout/check.mjs            # 深度 3，约 10 秒
node .agents/skills/verify-ssh-easy-link-lockout/check.mjs --depth 5  # 深度 5，约 50 秒
```

脚本做四件事：比较 [coverage.json](./coverage.json) 的 sync commit 与 HEAD；把 [lockout_fv_test.go](./lockout_fv_test.go) 复制成 `ssh-easy-link/internal/engine/zz_lockout_fv_test.go`；运行 `go test ./internal/engine -run '^TestLockoutFV$' -count=1 -v`；删除副本。目标位置已有内容不同的副本时，脚本拒绝运行。输出里 `copy_removed=false` 时手动删除副本。不要提交副本。

| 退出码 | 含义 |
| --- | --- |
| 0 | 性质在界限内成立 |
| 1 | 找到反例。输出以 `LOCKOUT via` 或 `STATE_MISMATCH` 开头 |
| 2 | 检查工具自身失败，见“读结果” |

## 检查做了什么

- 在 Windows 沙箱里进程内调用真实的 `engine.RunCommand`。沙箱由 `SSH_EASY_LINK_LOCAL_SANDBOX`、`SSH_EASY_LINK_HOME`、`SSH_EASY_LINK_DATA` 指定。`SSH_EASY_LINK_FAKE_ADMIN=1` 让 `--apply` 不需要提权。其余测试替身全部清空。
- 起点是引擎的默认沙箱种子：`PasswordAuthentication yes`，0 把钥匙。
- 从起点广度优先枚举操作序列，最长 N 步（`--depth`，1 到 6）。操作有六种，外加恢复：
  - `ADD_A`、`ADD_B`：`accept setup --public-key-file`
  - `REVOKE_A`、`REVOKE_B`：`accept revoke --fingerprint`
  - `PW_OFF`、`PW_ON`：`accept password-login --enabled`
  - `RESTORE(…)`：`accept restore --manifest`。对最近 M 份内容不同的备份各一个操作，`--max-backups` 默认 4。
- 每个状态读两次。原始视图由检查自带的 oracle 读文件：`sshd_config` 取第一条 `PasswordAuthentication`，读到第一条 `Match` 为止，默认 yes；`administrators_authorized_keys` 数非注释的公钥行。产品视图是 `accept status --json` 的 `passwordLogin` 和 `keys`。两个视图对“有没有钥匙”或“密码开关”判断不一致时记 `STATE_MISMATCH`。
- 内容相同的状态只展开一次。状态内容是两个配置文件的字节、`local-state.json`、全部备份的内容。
- 每个前沿状态先重放再展开。同一状态下的每个操作都从同一份快照开始，兄弟操作的备份互不可见。重放后的状态与记录不一致时报 `REPLAY_MISMATCH`。

## 读结果

`RESULT=FAIL` 且有 `LOCKOUT via X`：X 这一步把机器从“能进”变成“进不去”。`start` 是操作前状态。编号行是命令和退出码。`end` 是操作后状态。每类给最短路径和该类路径数。这是产品缺陷。不要改性质、操作集或 oracle 去让它通过。

`RESULT=FAIL` 且有 `STATE_MISMATCH`：`accept status` 与文件不一致。零钥匙拦截用的就是 `accept status` 的钥匙数，所以不一致会让拦截失效或误报。按缺陷处理。

`RESULT=TOOL_ERROR`：不是产品结论。按输出里的字样处理：

| 字样 | 原因 | 处理 |
| --- | --- | --- |
| `build failed` | 副本引用的引擎函数或类型改名、删除 | 按覆盖记录表更新 lockout_fv_test.go 的引用 |
| `REPLAY_MISMATCH` | 同一序列重放得到不同状态。引擎的行为不再只由两个配置文件、`local-state.json` 和备份目录决定 | 找出新的状态文件，加进 `fvSnapshotOf` 和 `fvStatusAndObserve` |
| `OBSERVE_ERROR`、`SNAPSHOT_ERROR`、`RESTORE_ERROR`、`RESOLVE_ERROR` | 沙箱布局或备份格式变了 | 同上 |
| `cannot find main module`、`undefined` | Go 不在 PATH，或不在仓库根目录运行 | 在仓库根目录运行，需要 Go 1.27.4 |

排查时加 `SEL_LOCKOUT_DEBUG=1` 会打印指纹输入。输出含本机主机名、IP 和账号，只留在本地。

## 这次改动碰到受验证代码了吗

```powershell
git diff --name-only 56ec8041aabeb456dbb066a0a79696e2946216d4 -- ssh-easy-link/internal/engine
```

脚本每次运行都做这个比较（覆盖已提交与工作区未提交改动），并打印 `STALE:` 行。受覆盖的文件和函数：

| 文件 | 函数 | 在检查里的角色 |
| --- | --- | --- |
| `internal/engine/cli.go` | `RunCommand`、`execute` | 被调用的真实入口 |
| `internal/engine/engine.go` | `Engine.Execute`、`Engine.plan`、`Engine.restore`、`Engine.checkRestoreLockout`、`Engine.begin`、`Engine.guarded` | 先计划后执行；变更互斥锁；恢复入口与恢复后防锁死校验 |
| `internal/engine/local.go` | `planLocal` 与 `applyLocal` 的 `password-login` | 零钥匙关闭密码登录拦截，共两处；写 `PasswordAuthentication` |
| `internal/engine/local.go` | `localAddKey`、`planLocal` 与 `applyLocal` 的 `revoke` | `ADD_*`、`REVOKE_*`；关闭密码登录时拒绝删空最后一把钥匙 |
| `internal/engine/local.go` | `loadOrInitSandboxStateLocked`、`defaultSandboxSshdConfig` | 起点状态 |
| `internal/engine/local.go` | `windowsLocalStatus` | 产品视图 |
| `internal/engine/local.go` | `readSandboxProtectedText`、`writeLocalProtectedFile` | 检查读写带 DACL 锁的钥匙文件。只搬字节，不做判断 |
| `internal/engine/sshdconfig.go` | `parseSshdPasswordLogin`、`setSshdPasswordLogin`、`sshdAuthMethodsAllowPasswordAlone` | 产品侧解析与改写（空格或、逗号与）。oracle 与它对照 |
| `internal/engine/backup.go` | `snapshot.track`、`restoreFiles`、`listBackups` | 备份、恢复、`RESTORE_*` |
| `internal/engine/publickey.go` | `parsePublicKey`、`mergeKey`、`removeKeyByFingerprint` | 公钥解析、合并、删除 |
| `internal/engine/acl.go` | `isElevated`、`grantOwnerTrioDACL`、`lockAuthorizedKeysACL` | 沙箱管理员替身；钥匙文件 DACL |
| `internal/engine/platform.go`、`platform_windows_adapter.go` | `currentPlatformAdapter`、`windowsPlatformAdapter.ApplyAccept`、`Status`、`InboundAuthPaths`、`AfterRestore` | Windows 上 accept 命令与恢复路径解析落到 local.go |

改了其中任何函数：先跑检查，再对照上表确认每一行仍指向存在的函数。没改这些文件也跑一次，代价是 10 秒。

## sync commit 与基线

sync commit 是 `56ec8041aabeb456dbb066a0a79696e2946216d4`，记录在 [coverage.json](./coverage.json)。

该提交上的有界穷举基线（`RESULT=PASS`，三个深度下 `STATE_MISMATCH` 均为 0）：

| 深度 | 状态 | 转移 | 反例类别 | 耗时 |
| --- | --- | --- | --- | --- |
| 3 | 34 | 99 | 0 | 约 7 秒 |
| 4 | 59 | 288 | 0 | 约 25 秒 |
| 5 | 82 | 536 | 0 | 约 48 秒 |

检查保持检出能力（两项注入破坏反证）：
1. 把 `planLocal` 和 `applyLocal` 两处 `password-login` 零钥匙拦截同时去掉，深度 2 报出 1 步反例 `PW_OFF`。
2. 把 `Engine.checkRestoreLockout` 短路为放行，深度 3 报出 3 步反例 `RESTORE(administrators_authorized_keys=absent)`（退出码 `1`）。

把 sync commit 往前移之前，在新提交上做三件事：跑检查；核对上一张表每一行；确认下方 5 类历史反例仍为 0。三件都做完再改 `coverage.json`，然后再跑一次，确认输出 `coverage: 受覆盖文件自 sync commit 起未改动`。

## 历史检出并已修复的反例

在 `bbbac40df9b24f028425142ea5ba1cbad0139285` 基线上检出下列 5 类反例，现已由对应守卫拦截（返回退出码 `1`、`Success=false`、`Meta.reason="NO_AUTHORIZED_KEYS"`）：

| 类 | 最短路径 | 现行守卫位置 |
| --- | --- | --- |
| `REVOKE_A`、`REVOKE_B`，3 步 | 加钥匙 → 关密码登录 → 删掉最后一把钥匙 | `planLocal` 与 `applyLocal` 的 `revoke`（Unix 为 `planUnixKeyRevoke` 与 `applyRevokeKey`） |
| `RESTORE(administrators_authorized_keys=absent)`，3 步 | 加钥匙 → 关密码登录 → 恢复“加钥匙之前”的备份 | `Engine.plan` 与 `Engine.restore` 调用 `Engine.checkRestoreLockout` |
| `RESTORE(administrators_authorized_keys=keys=0)`，5 步 | 加钥匙 → 删钥匙 → 再加钥匙 → 关密码登录 → 恢复“再加钥匙之前”的备份 | 同上 |
| `RESTORE(sshd_config=pw=no)`，5 步 | 加钥匙 → 关密码登录 → 删钥匙 → 开密码登录 → 恢复“开密码登录之前”的备份 | 同上 |

## 范围与假设

- 顺序枚举覆盖并发。所有变更命令在 `Engine.Execute` 的互斥锁下整体执行，两个 `accept` 变更不会交错。
- 进程内调用 `RunCommand` 等价于 CLI 进程。`internal/engine/m4_test.go` 同样这样做。
- 网页的 `WebLocalPasswordLogin`、`WebLocalRemoveKey`、`WebRestoreBackup` 调用同一引擎与防锁死预检，没有在 BFS 中单独枚举。
- 本穷举脚本只运行 Windows 适配器；Linux 和 macOS 的 `unixPlatformBase` 撤销与恢复防锁死守卫由 `internal/engine/m5_test.go` 的 `TestM5UnixRevokeAndRestoreLockoutGuards` 验证。
- 发起端跨机删除远端钥匙（`connect remove --revoke-remote`）不在本机 `accept` 检查范围。
- 起点只有引擎默认种子。带 `Match`、`Include`、`AuthenticationMethods` 的非默认初始 `sshd_config`（`AuthenticationMethods` 组合解析由 `m4_test.go` 单测覆盖），普通用户的 `~/.ssh/authorized_keys`，手工编辑文件，命令中途崩溃，都不在枚举范围。
- 性质只看两个文件的内容。DACL 是否正确、`sshd` 是否真的重启，不在此性质内。
- 深度 N 和备份数 M 是界限。通过只说明 N 步、M 份备份以内没有反例。

## 工具选择

Go 没有能在源码上运行的 SMT 验证器或模型检查器。这条性质问的是操作按某种顺序发生会不会出事。TLA+ 能回答，但要手写一份设计模型，模型会和代码脱节。真实引擎能在进程内以毫秒级运行，所以直接穷举真实代码。
