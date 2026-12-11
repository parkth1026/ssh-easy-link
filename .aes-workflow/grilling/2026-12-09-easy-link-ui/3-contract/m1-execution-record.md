# M1 执行记录

契约：`contract.md`（M1）。任务票：#8 与 #14（Part of #7）。本文件只记录执行结果与用户确认的偏差，不修改契约本身。

## Verify 结果（2026-12-10，开发机 Win11，普通权限终端）

| AC | 命令（在 `ssh-easy-link/` 下） | 结果 |
| --- | --- | --- |
| AC-001 | `bun test tests/m1/cli-compat.test.mjs` | 退出码 0，14 条差分全部一致 |
| AC-002 | `bun test tests/m1/manage.test.mjs` | 退出码 0 |
| AC-003 | `bun test tests/m1/config-golden.test.mjs` | 退出码 0 |
| AC-004 | `bun test tests/m1/backup.test.mjs` | 退出码 0 |
| AC-005 | `bun test tests/m1/check.test.mjs` | 退出码 0 |
| AC-006 | `bun run build && bun test tests/m1/binary.test.mjs` | 退出码 0 |

`/simplify` 复查后重跑：`bun run build` 成功，`bun run test` 共 78 条测试全部通过。复查修掉一个真实缺陷：`ssh -G` 输出的 HostName 是小写；旧代码区分大小写比较，所以 `HostName MyBox` 这类手写条目接管时会误判失败并回退。新增的回归测试在旧比较方式下失败，修复后通过。

## 用户确认的偏差

### AC-001 的 `{F}` 来源

- 契约写法：`{F}` 由 C# 版 `accept export … --out-file` 在临时目录生成。
- 事实：C# `Export` 首行是 `host.RequireAdmin()`（`windows-ssh-link/src/SshLink/Engine.cs` 第 599 行），还要求 `--user` 是真实本地账号、`--local-ip` 是本机网卡地址。普通终端实测返回「请在这台电脑的管理员终端执行相同命令」。
- 自主边界：测试需要管理员或真实账号时必须停下来问。
- 做法：测试先用本机 IPv4 和当前账号尝试 C# export。成功（管理员终端）就用真实导出文件；被拒绝就按同一格式（`WindowsSshLinkTarget` v1，主机钥匙为临时生成）写 `{F}`，原因写入被 git 忽略的 `artifacts/m1-cli-compat/diff.json`。
- 用户决定（2026-12-10）：接受同格式生成。

## 非偏差说明

- AC-001 读取本机真实状态：契约「强约束」明确列为唯一例外（两个程序只出计划或只读）。
- 真实配对成功路径：契约「残留风险」与「交付后人工复核」所列，第 9 轮裁决不做自动化；待真机复核，见 #8 清单。

## 独立最终复验（2026-12-10）

- AC-001 至 AC-006：按锁定契约完成验收（81 PASS，0 FAIL；14 条旧版差分一致）。
- 补测同秒产生的备份，按实际创建时间倒序；旧备份能提取有效创建时间时保留同秒顺序。
- 单台快检 TCP 与 SSH 共用 3 秒截止；Windows Job Object 管理检查进程树，期限后不接收成功结果。单台真实编译 EXE 的隔离超时五次总耗时 3205–3215ms（含启动和清理），均返回 unreachable；模拟父子进程均已退出。不是完整 CLI 严格 3000ms 的墙钟承诺；受限外层作业的安全回退未在此机触发。
- 现场重新构建 EXE，隔离与工作区候选 SHA256 相同：019CBB3A3C0FD128B945741A15C5875A761621F58EEFBB3A19F634F0AE18E7BE。
- /simplify 对新增修复进行复查；未发现阻塞问题。
- 合同列出的交付后人工复核尚未实测，不计入已通过项目。

## Go 重写复验（#14，2026-12-11，开发机 Win11，普通权限终端）

| AC | 命令（在 `ssh-easy-link/` 下） | 结果 |
| --- | --- | --- |
| AC-001 | `node --test tests/m1/cli-compat.test.mjs` | 退出码 0，14 条旧版现场差分全部一致 |
| AC-002 | `node --test tests/m1/manage.test.mjs` | 退出码 0，26 条通过 |
| AC-003 | `node --test tests/m1/config-golden.test.mjs` | 退出码 0，22 条通过 |
| AC-004 | `node --test tests/m1/backup.test.mjs` | 退出码 0，5 条通过 |
| AC-005 | `node --test tests/m1/check.test.mjs` | 退出码 0，10 条通过 |
| AC-006 | `node scripts/build.mjs && node --test tests/m1/binary.test.mjs` | 退出码 0，4 条通过 |

- 黑盒测试断言与 `e6947a8` 保持一致，未做放宽；`npm test` 现执行 `node scripts/build.mjs && node --test "tests/m1/*.test.mjs"`，6 套测试文件并发运行 81 条全部通过，0 失败。
- `go vet ./...` 与 `go test -count=1 ./...` 全部通过，覆盖远端 PowerShell `-EncodedCommand` 字节黄金校验、沙箱互斥锁命名隔离校验与 `-H=windowsgui` 程序附加父终端屏幕缓冲区输出校验。
- `/simplify` 三路审查后修复了 4 类真实隐患：`AttachConsole` 后未重绑 Go 标准文件对象导致交互终端无输出、子进程超时终止作业句柄关闭竞态、备份跟踪对权限错误误记为文件不存在，以及用 `NtResumeProcess` 替换全系统线程快照。
- Codex 与 Antigravity 只读交叉审查后修复 7 项：别名比较改回与旧版一致的小写比较（`EqualFold` 会把 `s` 与 `ſ` 视为同名而删错连接）、`connect link` 登录完成后重新计算 known_hosts、无控制台时不把空 `os.Stderr` 交给 ssh、环境变量缺 `USERNAME` 时回退到进程账号、构建脚本路径转义、测试适配层恢复单测超时并对错误类型判失败、附加控制台后开启 ANSI 颜色处理。随后第二轮 `/simplify` 修正了用户名回退的分隔符并补单测。
- 等待输入密码超时被误报为「密码错误」是旧版既有问题，另开票处理。
- 构建产物 `dist/ssh-easy-link.exe` 体积为 4649472 字节，SHA256 为 `2771E5C6381EF8692936A4E2781B18A293764531A06ED71D7AEF1927D8D78062`；`node scripts/build.mjs --all` 交叉编译 `linux/amd64` 与 `darwin/arm64` 通过。
- 合同列出的交付后真机人工复核尚未实测，不计入已通过项目。
