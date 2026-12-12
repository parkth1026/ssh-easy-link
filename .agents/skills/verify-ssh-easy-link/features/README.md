# ssh-easy-link 功能验证地图

| 功能域 | 用户入口 | 自动化验证入口 | 关键可观测终态与易错点（Gotchas） |
| --- | --- | --- | --- |
| 配对、退出后重连与故障处理 | 浏览器配对后关闭产品，再用系统 OpenSSH 按别名登录 | `npm --prefix ssh-easy-link run verify`，见 [运行条件与单项复跑](../SKILL.md#在-windows-上验证配对与退出后重连) | Windows EXE 和系统客户端实际运行。回环 ssh2 服务端模拟 Linux 响应。核对公钥认证和故障清理结果。 |
| 网页外壳、侧栏主机树与终端连接 | 双击无参启动 →「我能连的电脑」列表、左侧栏嵌套主机树、主机详情页 | `tests/m2/shell.test.mjs`、`internal/engine/desktop_windows_test.go`、`e2e/m2/*.spec.mjs` | 1) 启动 URL `#t=` 令牌必须经 `ShellExecuteW("open")` 打开并从地址栏抹除；2) 主机组内按 `Intl.Collator(numeric:true)` 自然排序；3) 点击「连接」经 `CreateProcessW`（无 `STARTF_USESTDHANDLES`）附着真实交互 TTY 并向目标端口发起 `SSH-2.0-OpenSSH` 握手。 |
| 双卡配对工作台与双壳引导命令 | 点击「连一台新电脑」→ 右卡复制引导命令、左卡填对方信息并配对 | `tests/m3/bootstrap.test.mjs`、`tests/m3/probe.test.mjs`、`tests/m3/secret.test.mjs`、`e2e/m3/*.spec.mjs` | 1) 左卡未填 IP 时右卡按本机网段展示 `<prefix>.x` 示例，严禁出现 `192.168.1.220` 假字面量；2) 主按钮仅在 `ready && credentialsReady` 时激活；3) Windows 引导脚本严格 `< 2000` 字符，提取尾部在 `powershell.exe` 实跑确认 `Find-NetRoute` 优先且过滤 `vEthernet/WSL/Docker/VMnet`；4) 异构 OpenSSH 10.x 回退 `fallbackScanHostKeysViaSSH` 且 `whoamiMatchesUser` 兼容 `HOST+user`。 |
| 本机被连管理与按需提权 | 左侧栏「别人连我」→ 服务开关、开机自启、密码登录（零钥匙拦截）、来源白名单、端口、授权钥匙 | `internal/engine/m4_test.go`、`internal/engine/m5_test.go`、`tests/m4/*.test.mjs`、`e2e/m4/*.spec.mjs` | 1) 本机多网卡将物理出站路由网卡标为 `preferred:true`，虚拟网卡排后；2) 授权钥匙为 0 时关闭密码登录直接阻断（`NO_AUTHORIZED_KEYS`）；3) 所有写操作先出带盾牌的 `State=PLAN`，确认后才按需单次提权执行。 |
| v2 备份恢复与 `--json` CLI 契约 | 左侧栏「备份与恢复」及全部 `connect` / `accept` / `backups` CLI 子命令 | `tests/m1/backup.test.mjs`、`tests/m1/cli-compat.test.mjs`、`tests/m1/link-timeout.test.mjs`、`e2e/m4/backup.spec.mjs` | 1) 每次改文件前生成含原始字节、SDDL/权限与 SHA256 的 v2 备份；2) `restore` 明示仅恢复文件而非操作系统回滚；3) CLI 交互等待密码超时（远端 `LoginGraceTime` 断连或本机超时）报告「等待输入密码超时」，不得误报为密码错误，且终端实时可见 `stderr`。 |
