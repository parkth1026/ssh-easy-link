# 配对、复连与修复

跟随网页提示把两台电脑连起来，关闭程序后用别名登录，授权丢失时重新配对。

## Sub-features

- `pairing-cards` 在双卡核对两台电脑的信息。
- `pairing-probe` 检测对方是否就绪。
- `pairing-bootstrap` 按对方系统选择引导方式。
- `pairing-browser` 在浏览器完成配对。
- `pairing-reconnect` 退出产品后用系统客户端复连。
- `pairing-repair` 恢复失效的免密登录。
- `pairing-faults` 区分输入错误、取消、断线和回滚。

## How to get to it (user POV)

在 **我能连的电脑** 点 **连一台新电脑**。左卡填写对方信息，右卡显示对方要做的操作。已有连接显示 **免密失效** 时，从卡片或详情点 **重新配对**。

## Driving it with Playwright and OpenSSH

Preconditions:

- 按 [主技能](../SKILL.md) 准备 Windows 和系统 OpenSSH。运行 `npm.cmd --prefix ssh-easy-link run test:e2e -- --trace off e2e/m3` 检查模拟网页场景。
- 运行 `npm --prefix ssh-easy-link run verify` 检查配对、复连和故障。该套件用回环 ssh2 服务端模拟 Linux，无需本机 sshd。只让套件使用随机内存口令。禁止代输密码、截图或录制跟踪。

1. **双卡**。用 `getByRole('region', { name: '在这台电脑填写对方信息' })` 定位左卡。右卡区域名为 **对方电脑操作**。左卡为空时右卡显示网段示例。填入测试地址和账号后，右卡 `.see` 应同步显示两项供核对。
2. **探测**。在 `getByLabel(/对方地址/)` 填测试地址和端口。未就绪时约每 1.5 秒重试。`probe.spec.mjs` 要求首次探测少于 950 毫秒，轮询间隔为 1100 至 2400 毫秒。就绪后系统选项自动纠正，右卡折叠。账号或密码不全时 **开始连接** 仍不可用。
3. **引导**。必要时点 **看命令**。在 **对方系统** 单选组切换 Windows、Linux 和 Mac。前两项点 **复制命令**，分别核对 PowerShell 和 `sudo sh -c`。Mac 应提示在系统设置开 **远程登录**。另备好 `powershell.exe` 和 `sh`，运行 `node ssh-easy-link/scripts/build.mjs --if-needed` 后运行 `node --test ssh-easy-link/tests/m3/bootstrap.test.mjs`。检查 Windows 单行命令少于 2000 字符、Linux 通过 `sh -n`，两端提取的地址片段在模拟网卡下选对出口。
4. **浏览器配对**。用 `npm --prefix ssh-easy-link run test:journey` 单独复跑。脚本等 **✓ SSH 已就绪**，填测试账号和口令，点 **改名** 后填 **给它起个名字**，再点 **开始连接**。核对 **已连好** 后的别名、**✓ 免密已通** 和连接命令。三种结果分别显示 **临时密码登录已关回**、**已保留原有登录设置**、**未确认临时密码登录已关闭**。后两种不得显示 **sshd 已重启**。
5. **独立复连**。同一用例关闭浏览器并确认产品进程退出。`tests/lab/lab.mjs` 的 `verifyReconnect` 先用 `ssh -G` 核对沙箱别名和专用密钥，再以 `BatchMode=yes` 分别执行 `whoami` 和 `hostname`。两次均须公钥认证，输出匹配模拟端。移除测试授权后再试应返回 255。
6. **修复**。在模拟网页的 **重新配对** 弹窗点 **开始重新配对**。错密后密码框清空，重试成功后状态恢复为 **能连上**。另跑 `npm --prefix ssh-easy-link run test:faults`。移除授权后重复修复应只留一把公钥，断线不得撤销原授权。
7. **故障**。网页端口未通应提示 **密码未发送**。并发提交返回 `409 BUSY`，点 **取消** 回到表单。故障套件中，指纹不符不得发送口令，错密不得安装公钥。安装后断线若授权仍在，报告不得声称成功或已回滚。

## Gotchas

- 引导片段测试不安装远端服务。复连使用沙箱配置并把目标指向回环端口，未覆盖真实远端。
- 按命令输出找到 `ssh-easy-link/artifacts/verify/` 下本次报告。只按 `results` 记录各套件结果。单跑时其余项保留 `NOT_RUN`。缺少解释器或系统客户端时记录具体缺项。
