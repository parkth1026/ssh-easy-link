---
name: ssh-easy-link
description: 用 ssh-easy-link.exe 把两台 Windows 电脑用 OpenSSH 免密连起来，并管理发起端已保存的连接：列出、快速检查、完整测试、改名、修改地址/端口/账号、重新信任指纹、重新配对、删除、接管手写条目、查看与恢复备份。命令行 --json 与 windows-ssh-link 2.1 的报告契约相同（SchemaVersion=2）。不用于 Linux/macOS（后续版本）、跨网端口映射或纯台账查询。
---

# ssh-easy-link（CLI，3.x）

一个 Go 单文件程序 `dist/ssh-easy-link.exe`（约 5 MB，无运行时依赖）。同一个程序在两台电脑上运行：

- `connect …` 在**发起端**运行。私钥留在这台电脑。
- `accept …` 在**被连接端**运行。`--user` 是这台电脑的本地账号。

`windows-ssh-link`（C# 2.1）的全部命令和选项照旧可用，输出字段与退出码相同。数据目录也相同（`%LOCALAPPDATA%\WindowsSshLink`），两个程序的 v2 备份可以互相恢复。

## 调用约定（必须遵守）

1. 总是带 `--json`，从 stdout 读完整 JSON。exe 是 GUI 子系统（双击不弹黑窗），管道读取正常。
2. 退出码：`0` = 没有 FAIL；`1` = 失败；`2` = 只出了计划，什么都没改。
3. `Executed=false` **不代表成功**。WARN / UNKNOWN 仍要向用户说明。
4. 改动类命令默认只出计划；加 `--apply` 才执行：`serve link setup trust keygen agent restore rename edit retrust repair remove adopt`。
   用户授权后，先跑一次不带 `--apply` 的命令核对计划，再加 `--apply` 执行，不重复询问授权。
5. **计划为每步一行**：每一步是一行 `{"Stage":"变更计划","State":"PLAN","Detail":"…"}`。只读 `Rows[0]` 会看不全计划，要读全部 `State=PLAN` 的行。`Meta.needsAdmin=true` 表示执行时需要管理员终端。
6. 失败时看**第一个** `State=FAIL` 的行：`Stage`、`Detail`、`Remedy`。
   - `Stage="参数/环境错误"`：命令行写错（未知 action、未知选项、重复选项等），`Role`/`Action` 为空。
   - `Stage="操作错误"`：参数能解析，但请求不成立。新命令在 `Meta.code` 给出机器可读原因：
     `NO_SUCH_HOST`（没有这个别名）、`NOT_MANAGED`（手写条目，先 `adopt`）、`INVALID_FIELD`（字段非法或名字已被占用，`Meta.field` 指出字段）、`BUSY`（另一个实例正在修改）、`NEEDS_ADMIN`。
   - 这类请求错误在计划阶段就直接 FAIL，不出计划。
7. **密码只能由用户本人输入**。`connect link` 和 `connect repair --apply` 会让 OpenSSH 在用户自己的控制台里提示一次密码。代理不能代输，也不能把密码写进参数、文件或日志。代理在无人值守的环境里不要运行这两个命令的 `--apply`；把命令交给用户在自己的终端运行。
8. 管理员操作（`accept serve|setup|export`、`connect agent`、恢复 sshd 相关备份）要在被连接端的管理员终端运行。非管理员运行返回 FAIL「需要管理员权限」，不会弹提权框，也不会跨账号提权。

## 推荐流程：两步配对（只输一次密码）

1. 被连接端管理员终端：`ssh-easy-link accept serve --apply --json`
   安装/启动 sshd，开机自启，防火墙放行（规则名 `WindowsSshLink-Any-<端口>`，`--peer-ip` 可收窄），修复失效的 ListenAddress。原本禁用密码登录时临时开启。`Meta.NextCommand` 是发起端下一条命令。
2. 发起端用户自己的终端：`ssh-easy-link connect link --host <IP> --user <账号> [--alias <别名>] [--fingerprint SHA256:…] --apply`
   首次信任显示指纹（TOFU）；带 `--fingerprint` 时严格比对。写入远端公钥、本机 known_hosts 和别名，免密复测，把临时开启的密码登录关回去。
3. 之后直接 `ssh <别名>`。

不允许密码登录时走手工交接：`accept setup` / `accept export` → `connect trust --target-file F --fingerprint …` → `connect setup --target-file F` → `connect test --target-file F`。

## 管理已保存的连接（发起端）

| 命令 | 作用 | 改什么 |
| --- | --- | --- |
| `connect list [--check]` | 列出 `~/.ssh/config` 里全部具体 Host | 只读 |
| `connect test --alias A` | 完整测试一台 | 只记录 lastTest |
| `connect rename --alias A --new-alias B` | 改名（受管连接） | config |
| `connect edit --alias A [--host IP] [--port N] [--user U] [--fingerprint F]` | 改地址/端口/账号 | config；地址或端口变了还写 known_hosts |
| `connect retrust --alias A --fingerprint F` | 对方重装系统后重新信任 | known_hosts |
| `connect repair --alias A [--key-path K]` | 免密失效时重新放一次钥匙（用户再输一次密码） | 只改对方电脑 |
| `connect remove --alias A [--revoke-remote]` | 删除连接；`--revoke-remote` 先用钥匙登录对方收回公钥 | config、known_hosts |
| `connect adopt --alias A` | 把手写的 Host 交给本程序管理 | config（只加标记行） |
| `backups` | 列出备份，新的在前 | 只读 |
| `<connect\|accept> restore --manifest M` | 恢复一次 v2 备份 | 备份里记录的文件 |

### 输出形态

- `connect list --json` 输出 `{"hosts":[{alias, ip, port, user, os, managed, lastTest}]}`。`managed:false` 是用户手写的条目；`os` 只有受管条目有（缺省 `windows`）。不列出 `*`、通配符、`!` 否定和 `Match`。`Include` 引入的文件只读列出，按手写对待。
- `--check` 再加 `"results":[{alias, mode, state, why?}]`，与 `hosts` 同序。每台 3 秒超时，并发进行，不会弹密码：
  - 受管条目 `mode:"pubkey"`：TCP + 严格 known_hosts + `BatchMode=yes` 公钥登录，禁用 ProxyJump。`state` ∈ `ok` / `unreachable` / `hostkey_changed` / `auth_failed`。
  - 手写条目 `mode:"tcp"`：只探 TCP。`state` ∈ `port_open` / `unreachable`。
- `connect test --alias A --json` 是标准报告。行依次为 `ssh -G`、`TCP`、`主机校验`、`公钥认证`、`whoami`、`hostname`。前一项失败时后面的行为 SKIP 或不出现。
- `backups --json` 输出 `{"backups":[{id, time, what, format, files, restorable, manifest}]}`。`format:1` 是旧脚本备份，`restorable:false`。恢复用 `manifest` 字段的路径。
- 其他命令都输出标准报告：`SchemaVersion, Version, Role, Action, Machine, User, Time, Executed, Success, Backup?, Rows[{Stage, State, Detail, Remedy?}], Meta`。

### 按状态选下一步

| 看到 | 下一步 |
| --- | --- |
| `unreachable` / TCP FAIL | 确认对方电脑开机、IP 没变；IP 变了用 `connect edit --host` |
| `hostkey_changed` / 主机校验 FAIL | 请用户在对方电脑核对指纹，再 `connect retrust --fingerprint` |
| `auth_failed` / 公钥认证 FAIL | `connect repair --alias A --apply`（用户输一次密码） |
| `NOT_MANAGED` | 先 `connect adopt --alias A --apply` |

## 规则与边界

- 受管区块格式与 C# 版相同：`# BEGIN WINDOWS-SSH-LINK <别名小写>` … `# END WINDOWS-SSH-LINK <别名小写>`，可含一行 `# os: windows|macos|linux`。
- 未经 `adopt` 不改手写 Host。`rename` / `adopt` 原地改写，其余字节不动；保留原有换行符（LF 或 CRLF），UTF-8 无 BOM。
- 别名：字母、数字（含中文）、`_`、`-`、`.`，1–63 个字符，不以 `-` 开头。
- 每次 `--apply` 改本机文件前先写 v2 备份（原始字节、所有者/DACL、SHA256、一句「做了什么」）。`restore` 只接受当前操作员在本机的 v2 备份，恢复前先备份当前文件。恢复只恢复文件和该次新建的防火墙规则，**不是系统完整回滚**（不卸载组件，不回退服务启动类型）。
- `repair` 只改对方电脑上的授权公钥（对方会留 `.ssh-link-bak-*` 副本），本机文件不改，所以不产生本机备份。
- 不重建主机密钥，不改默认 Shell，不删除已有策略（显式 `remove` 除外），不跨账号提权。
- `--report-file PATH` 另存一份报告，不覆盖已有文件。报告含内网信息，不要贴到公开地方。

## 尚未提供（后续版本）

本地网页界面（不带参数运行目前只打印用法）、引导命令、`accept stop|autostart|password-login|firewall|port|revoke|status`、Linux 与 macOS。

## 构建与测试（开发机）

```bash
cd ssh-easy-link
node scripts/build.mjs               # 需要 Go；→ dist/ssh-easy-link.exe（GUI 子系统）
node --test "tests/m1/*.test.mjs"    # 测试驱动已构建的 exe，全部在临时沙箱里跑，需要本机 sshd 在 127.0.0.1:22 运行
```

测试用 `SSH_EASY_LINK_HOME`（充当 `~`）和 `SSH_EASY_LINK_DATA`（数据与备份目录）指向临时目录；`SSH_EASY_LINK_SSH` 等变量可替换 OpenSSH 工具。生产环境不要设置它们。
