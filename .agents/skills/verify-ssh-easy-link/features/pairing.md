# 连一台新电脑

跟随网页提示把两台电脑连起来。关闭程序后用别名登录。授权丢失时重新配对。

## Sub-features

- `pairing-cards` 在双卡核对两台电脑的信息。
- `pairing-probe` 检测对方是否就绪。
- `pairing-bootstrap` 按对方系统选择引导方式。
- `pairing-browser` 在浏览器完成配对。
- `pairing-reconnect` 退出产品后用系统客户端复连。
- `pairing-repair` 恢复失效的免密登录。
- `pairing-faults` 区分输入错误、取消、断线和回滚。

## How to get to it (user POV)

- 在 **我能连的电脑** 点 **连一台新电脑**。左卡填写对方信息，右卡显示对方要做的操作。
- 已有连接显示 **免密失效** 时，从卡片或详情点 **重新配对**。
- 终端：`connect link`、`connect repair` 需要用户交互输入密码，代理不运行。

## Driving it with Playwright and OpenSSH

Preconditions:

- 按 [SKILL.md](../SKILL.md) 准备 Windows 和系统 OpenSSH。
- 网页场景用 `e2e/m3/fixtures.mjs` 的模拟数据：`npm.cmd --prefix ssh-easy-link run test:e2e -- --trace off e2e/m3`。
- 真实协议用 `.\run.cmd verify.ssh`。该套件在回环地址用内存 ssh2 服务端模拟 Linux 对端，账号 `sel_nonexistent_probe_user`，口令为随机内存值。不需要本机 `sshd`。
- 禁止代输密码。禁止对配对路径截图或录制 trace。

1. **双卡** (`pairing-cards`)。用 `getByRole('region', { name: '在这台电脑填写对方信息' })` 定位左卡。右卡区域名是 **对方电脑操作**。左卡为空时右卡显示网段示例。填入测试地址和账号后，右卡 `.see` 同步显示两项供核对。
2. **探测** (`pairing-probe`)。在 `getByLabel(/对方地址/)` 填测试地址和端口。填完后 950 毫秒内发出首次探测。未就绪约每 1.5 秒重试。就绪后系统选项自动纠正，右卡折叠。账号或密码不全时 **开始连接** 不可用。
3. **引导** (`pairing-bootstrap`)。必要时点 **看命令**。在 **对方系统** 单选组切换 Windows、Linux 和 Mac。前两项点 **复制命令**，分别核对 PowerShell 和 `sudo sh -c`。Mac 应提示在系统设置开 **远程登录**。引导命令实跑另跑 `node --test ssh-easy-link/tests/m3/bootstrap.test.mjs`：Windows 单行命令少于 2000 字符，Linux 命令通过 `sh -n`，地址片段在模拟网卡下选对出口。
4. **浏览器配对** (`pairing-browser`)。运行 `npm.cmd --prefix ssh-easy-link run test:journey`。脚本等 **✓ SSH 已就绪**，填测试账号和口令，点 **改名** 后填 **给它起个名字**，再点 **开始连接**。核对 **已连好「<别名>」** 后的别名、**✓ 免密已通** 和连接命令 `ssh <别名>`。三种结果分别显示 **临时密码登录已关回**、**已保留原有登录设置**、**未确认临时密码登录已关闭**。后两种不得显示 **sshd 已重启**。
5. **独立复连** (`pairing-reconnect`)。同一用例关闭浏览器并确认产品进程退出。`tests/lab/lab.mjs` 的 `verifyReconnect` 先用 `ssh -G` 核对沙箱别名和专用密钥，再以 `BatchMode=yes` 执行 `whoami` 和 `hostname`。两次都必须是公钥认证，输出匹配模拟端。移除测试授权后再试，应返回 255 和 `Permission denied`。
6. **修复** (`pairing-repair`)。在模拟网页的 **重新配对** 弹窗点 **开始重新配对**。错密后密码框清空，重试成功后状态恢复 **能连上**。另跑 `npm.cmd --prefix ssh-easy-link run test:faults`。移除授权后重复修复只留一把公钥。修复断线不撤销原授权。
7. **故障** (`pairing-faults`)。网页端口未通时提示 **密码未发送**。并发提交返回 `409 BUSY`，点 **取消** 回到表单。故障套件中，指纹不符不发送口令，错密不安装公钥。安装后断线且授权仍在时，报告不得声称成功或已回滚。

## Gotchas

- 引导片段测试不安装远端服务。复连用沙箱配置并把目标指向回环端口。两者都不覆盖真实远端。
- 按命令输出找到 `ssh-easy-link/artifacts/verify/` 下本次报告。只按 `results` 记录各套件结果。单跑时其余套件为 `NOT_RUN`。缺少解释器或系统客户端时记具体缺项。
- `journey` 每个用例等配对成功最多 60 秒。失败信息带阶段名（启动浏览器、打开配对页、探测 SSH、填写账号、提交配对、等待配对成功）。
