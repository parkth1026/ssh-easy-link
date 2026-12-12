# 引擎、配对协议与平台安全不变量

本文件记录修改 `ssh-easy-link/internal/engine/`、`internal/web/` 或 `web/` 配对与本机管理逻辑时必须遵守的产品与安全协议细节。

## 1. 两段式计划与 v2 备份最小权限

- **先计划后执行。** 所有 19 个改动类 CLI 子命令与网页改动接口默认只输出 `State=PLAN` 计划（CLI 退出码 `2`），`Executed=false` 不代表已生效。显式传入 `--apply` 或 `apply:true` 才执行改动（退出码 `0` 无 `FAIL`，`1` 失败）。网页与 CLI 共用 `SchemaVersion=2` `Report`。
- **改前 v2 备份。** 修改任何本机配置文件或授权钥匙前，必须写入含原始字节、所有者与 DACL（或 POSIX 模式）及 SHA256 的 v2 备份；`restore` 只接受本工具备份目录下的 v2 清单，恢复前先自动备份当前现状，并明示仅恢复记录文件与该次新建防火墙规则，不等于操作系统级完整回滚。
- **最小权限边界。** 主程序以普通用户运行，不常驻管理员或 root、不跨账号提权、不重建主机密钥、不改默认 Shell、不删除外部已有策略。需提权时仅按需单次调用 `ShellExecuteExW("runas")`（Windows）或 `pkexec`/`sudo`（Linux）执行对应 `accept ... --apply --json`。

## 2. 配对闭环、异构 OpenSSH 兼容与密码零落盘

- **配对与复测闭环。** 主机信任默认采用 TOFU 并展示指纹，传入 `--fingerprint` 时严格比对后再落盘。防火墙默认规则名为 `WindowsSshLink-Any-<端口>`，支持按来源 IPv4 收窄。目标机原本禁用密码登录时仅临时开启；完成 `ssh -G`、TCP、严格主机校验、公钥非交互认证、`whoami`、`hostname` 共 6 项禁用 `ProxyJump` 的最终验证或中途失败回滚时，都必须自动关回密码登录并重启 `sshd`。
- **异构 OpenSSH 互操作。**
  - **后量子 KEX 指纹提取回退：** Windows 11 自带 `ssh-keyscan.exe`（9.5p2）对接 OpenSSH 9.9+/10.x 服务端会在后量子密钥交换阶段崩溃。`scanHostKeys` 在 `ssh-keyscan` 失败时必须回退 `fallbackScanHostKeysViaSSH`（使用 `ssh -F none -o StrictHostKeyChecking=accept-new -o PreferredAuthentications=none` 写入隔离临时文件提取主机公钥）。
  - **跨 Shell 账号核验：** 远端脚本通过 PowerShell `-EncodedCommand` 执行以同时兼容 `cmd`、PowerShell 与 Git Bash/MSYS2 默认登录 Shell（遵守 `cmd` 8191 字符上限）。`whoami` 核验统一走 `whoamiMatchesUser`，同时兼容原生 `HOST\user`、MSYS2/Winbind `HOST+user` 与域 `user@domain`。
  - **CLI 交互超时分类：** `RunInteractive` 通过 `io.MultiWriter` 同步向终端透传并捕获 `stderr`，准确区分远端 `LoginGraceTime` 超时断连/本机等待超时（「等待输入密码超时」）与真实输错密码（`Permission denied` →「密码验证未通过」）。
- **密码零落盘。** 代理绝不代输密码。网页 `askpass` 路径先确认 TCP 连通，再预写 `known_hosts` 并配 `StrictHostKeyChecking=yes` + `SSH_ASKPASS_REQUIRE=force`，密码仅经 `127.0.0.1` 一次性内存令牌接口传递，用后立即清零，不落盘、不进日志或备份。

## 3. 双壳单行引导命令与多网卡路由选路

- **长度与字符硬约束。** Windows 引导命令必须单行、总长严格 `< 2000`（UTF-16 码元与 UTF-8 字节均小于 2000，防止 Win10 `PSReadLine` 粘贴崩溃），且不含 `$`、`%`、`` ` `` 与内嵌 `"`，确保直接粘贴进管理员 `cmd.exe`、Windows PowerShell 5.1 或 `pwsh 7` 行为完全一致。
- **内核路由优先与虚拟网桥过滤。** 多 IP / 多网卡机器（如单网卡双静态 IP 或开启 WSL2 / Hyper-V / Docker）回显地址时：
  1. 优先按发起端 IPv4 查目标机内核路由表（Windows `Find-NetRoute -RemoteIPAddress` / Linux `ip -4 route get`），靠最长前缀匹配把同子网可达源地址排在第 1 位；
  2. 其次保留带默认网关的物理或外部桥接网卡地址；
  3. 过滤 `127.*`、`169.254.*` 以及无默认网关的仅主机虚拟网桥（`vEthernet`、`WSL`、`Docker`、`VMnet`、`Loopback`、`docker*`、`br-*`、`virbr*`、`veth*`）后去重并以 ` / ` 分隔输出，严禁硬编码只取 `[0]` 或 `$1`。
- **发起端网卡排序一致。** 本机 `classifyLocalIPs` 同样结合内核出站路由探测（`192.0.2.1:9` UDP 零发包查表）将物理主路由网卡排在首位（`preferred:true`），虚拟网卡与 VPN 归入末尾。

## 4. 后端剪贴板与 Windows 原生桌面唤起

- **防泄露与防 RDM 死锁剪贴板。** 所有复制按钮均调用后端写剪贴板。`purpose:"bootstrap"` 由引擎自填引导命令并附带 `CanIncludeInClipboardHistory=0` 与 `CanUploadToCloudClipboard=0`；`purpose:"final"` 由独立短命子进程附带 `ExcludeClipboardContentFromMonitorProcessing` 写入，驱逐远程桌面延迟渲染句柄。剪贴板被占用时通过 `GetOpenClipboardWindow` 查出占用进程名提示用户并回退手动复制框。
- **Windows 原生桌面唤起（`desktop_windows.go`）。**
  - 默认浏览器打开带 `#t=` 令牌的 URL 使用 `ShellExecuteW("open")`，打开 `~/.ssh` 目录使用 `ShellExecuteW("explore")`（配合 `noLinks` 拦截符号链接与目录联接），严禁经 `explorer.exe` 命令行中转（会按 `=` 与 `,` 截断参数）。
  - 独立交互 SSH 终端使用 `CreateProcessW`（`CREATE_NEW_CONSOLE | CREATE_UNICODE_ENVIRONMENT` 且**不置** `STARTF_USESTDHANDLES`），确保子进程绑定 `CONIN$`/`CONOUT$` 及 Windows 11 默认终端 ConPTY，并对内部参数逐个加双引号保护。
