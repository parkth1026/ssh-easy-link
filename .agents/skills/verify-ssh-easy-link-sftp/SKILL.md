---
name: verify-ssh-easy-link-sftp
description: "对 Windows SFTP 的系统 Path 修复与恢复做有界穷举。修改 accept repair-sftp、accept restore、MachinePath 或 v2 备份校验后使用。"
---

# 验证 SFTP 备份和恢复

只允许恢复本次修复前的原值。当前 Path、服务目录或备份原值变化时，应拒绝写入。错误恢复可能删除系统环境变量或改变其他程序的搜索路径。

## 运行

在仓库根目录用 Windows x64、Node.js 24.19.0 和 Go 1.27.4 运行。

```powershell
node .agents/skills/verify-ssh-easy-link-sftp/check.mjs
```

[检查器](check.mjs) 用 Go 的 `-overlay` 将[穷举测试](sftp_fv_test.go)加入真实引擎的测试构建。它用临时目录模拟 Windows 注册表和管理员权限。每个动作都调用 `RunCommand`，再读取沙箱文件。无需提升权限、安装服务或连接远端。运行结束后检查器清理临时目录。

- 退出码 `0` 表示所有枚举组合都通过。确认输出含 `violations=0`。
- 退出码 `1` 且出现 `PROPERTY` 表示发现反例。记录第一条、计数和本次输入版本。保留失败状态。
- 其他错误或缺少测试结果表示没有完成验证。先检查工具版本、构建错误、沙箱路径和文件权限。
- `STALE` 表示源码摘要发生变化。先按覆盖记录核对实现，再解释结果。

## 验证范围

1. 初始 Path 取 11 种值。包括不存在，以及 `REG_SZ`、`REG_EXPAND_SZ` 各自的空串、单目录、末尾一个或两个分号、多目录含中文。服务目录取系统版或 Program Files 版。固定 `forcecommand none` 和 `subsystem sftp sftp-server.exe`。
2. 对每个组合验证预览保持原值、执行追加一次、重试不再报告新备份、备份记录前后值、恢复和逆恢复。比较存在状态、类型和原文。
3. 对每份备份，分别把当前值换成 19 个候选值中不同于记录结果的 18 个值，再单独切换服务目录。每次恢复都应拒绝且保留当前值。
4. 复原当前状态。每次只把备份的 `MachinePath.Before` 换成其余 10 个初始值之一。要求恢复拒绝且不写入。此项检验对原值变动的检测能力。它超出单纯的格式校验。

这是有限输入域上的穷举。各动作串行执行。没有枚举并发、崩溃、多字段联合修改、系统权限、真实注册表事务或网络传输。握手和网页另见[用户路径](../verify-ssh-easy-link/features/sftp.md)。

## 判断反例

先比较 `original`、`substituted`、退出码和 `resulting`。例如将原值 `C:\tools;` 改成 `C:\tools`。两值追加同一目录后结果相同。如果恢复返回成功且写入替换值，说明检查接受了不同的原值。正常备份的往返结果要另看。

用未改动的正式程序和同一沙箱输入复查。若命令退出码或读回值不同，先核对序列化、平台和模拟数据。确认需求有意变化后再更新期望值，保留反例的回归检查。

## 验证检查器

分别运行以下命令。每次只在编译期间改动一处源码。前三次必须分别报 `PROPERTY append`、`PROPERTY drift`、`PROPERTY directory drift`。仅退出码相同不能证明命中了改动。最后一次应回到原始结果。

```powershell
node .agents/skills/verify-ssh-easy-link-sftp/check.mjs append
node .agents/skills/verify-ssh-easy-link-sftp/check.mjs drift
node .agents/skills/verify-ssh-easy-link-sftp/check.mjs directory
node .agents/skills/verify-ssh-easy-link-sftp/check.mjs
```

## 覆盖记录

[coverage.json](coverage.json) 的 `baseCommit` 是本次核对的提交。SHA-256 用来发现工作区相对该提交的源码漂移。摘要按 UTF-8 读取，先将 CRLF 转为 LF。以下路径相对 `ssh-easy-link/internal/engine/`。

| 文件 | 覆盖函数 |
| --- | --- |
| `cli.go` | `RunCommand` |
| `engine.go` | `Execute`、`plan`、`dispatch`、`loadRestore`、`restore` |
| `backup.go` | `newSnapshot`、`save`、`readManifest`、`validateManifest` |
| `sftp_repair.go` | `appended`、`valid`、`machinePathBinding`、`contains`、`repairSFTP`、`restoreMachinePath`、`changePath` 的沙箱路径 |

只在核对新提交的函数、输入边界和读回结果，并重跑检查器及三个故障样本后，才更新基线与摘要。可用 `$maintain-formal-verification-skill` 复核覆盖范围。
