# Windows SFTP 检查与修复

完整测试分别报告 SSH 登录和 SFTP 握手。接收端可以预览、执行和撤销系统 Path 修复。

## Sub-features

- `sftp-test` 从别名和目标文件检查 SFTP v3 握手。
- `sftp-detail` 在主机详情区分登录失败、SFTP 失败和未执行。
- `sftp-install` 核对 Windows 安装命令选择的 MSI 组件。
- `sftp-path` 验证预览、修复、重复执行、恢复、逆恢复和拒绝写入。

## How to get to it (user POV)

1. 在 **我能连的电脑** 点主机别名，点 **再测一次**。手写主机首次点 **完整测试**。展开 **查看明细**。
2. 命令行用 `connect test --alias` 或 `connect test --target-file`，均加 `--json`。列表的 **全部测试** 只做快速检查。
3. 在 **连一台新电脑** 的 **对方电脑操作** 中打开 Windows 安装命令。已安装 sshd 时该步骤直接跳过。
4. 已有主机在接收端用 `accept repair-sftp --json` 预览。核对账号时同时给出 `--user` 和 `--peer-ip`。撤销时预览 `accept restore --manifest` 指定的备份。网页 **备份与恢复** 仅提示用管理员终端恢复系统 Path。

## Driving it with node:test and Playwright

Preconditions:

- 在 Windows x64 仓库根目录使用干净的 PowerShell。按 [Launch](../SKILL.md#launch) 准备依赖。运行 `.\run.cmd build`，退出码须为 0。构建会更新共享的 `dist`。不要与其他构建同时执行。
- 测试自行创建独立临时目录、回环端口和临时密钥。不要设置个人主机别名。不要把测试的 `--apply` 复制到沙箱外运行。

运行下列脚本。它先检查程序版本，再运行正式程序、系统 OpenSSH 客户端和安装命令测试。只保留脱敏摘要。

```powershell
$ErrorActionPreference='Stop'
if (Get-ChildItem Env:SSH_EASY_LINK_*) { throw 'Use a clean shell' }
$exe='ssh-easy-link/dist/ssh-easy-link.exe'
$version=(& $exe --version | Out-String).Trim()
if ($LASTEXITCODE -or $version -ne "ssh-easy-link $((Get-Content ssh-easy-link/package.json -Raw|ConvertFrom-Json).version)") {throw 'Wrong binary'}
$proof="ssh-easy-link/artifacts/verify/sftp-$([guid]::NewGuid()).txt"
New-Item -ItemType Directory -Force (Split-Path $proof) | Out-Null
$cmd=@('--test','--test-concurrency=1','--test-reporter=tap','--test-name-pattern=SFTP|sftp|AC-001 Windows','ssh-easy-link/tests/m1/sftp.test.mjs','ssh-easy-link/tests/m1/repair-sftp.test.mjs','ssh-easy-link/tests/m3/bootstrap.test.mjs')
$log=node @cmd 2>&1
$code=$LASTEXITCODE
@($version,(Get-FileHash $exe).Hash,"node $cmd","exit=$code") + @($log | Select-String '^(not ok |ok |# (tests|pass|fail|cancelled|skipped|todo) )') | Set-Content -Encoding utf8 $proof
$proof
Get-Content -LiteralPath $proof
if ($code -ne 0 -or !($log -match '^# pass 8$') -or ($log -match '^# (cancelled|skipped|todo) [1-9]')) {throw 'Incomplete SFTP run'}
```

1. **握手**。回环服务允许 SFTP 时两个入口都返回 0。禁用时两个入口都返回 1，最后一行是 SFTP 失败。目标主机名不符时停在 `hostname`。超时后测试检查子进程已退出。
2. **安装**。测试从正式网页接口提取命令。PowerShell 模拟安装程序应收到 `ADDLOCAL=Client,Server`。这会额外安装客户端。已有服务的分支不修复 Path。
3. **修复和恢复**。测试在模拟的 Windows 状态上预览，退出码为 2。执行后读回完整的长 Path 和原类型。重复执行后仍只有一份备份。当前 Path 已变化时拒绝恢复。正常恢复和逆恢复分别读回修复前后的值。网页预览和执行都要拒绝系统 Path 恢复。另跑[备份原值穷举](../../verify-ssh-easy-link-sftp/SKILL.md)，单独记录结果。
4. **详情**。同一终端再跑以下两项。旧报告的 SFTP 行显示 **未执行**。拒绝握手时 **免密登录** 仍通过，页面显示 **SFTP 检查失败** 和 `accept repair-sftp --json`。英文页面保留修复命令。确认两项都通过。

```powershell
$ui=npm.cmd --prefix ssh-easy-link run test:e2e -- --trace off --retries 0 --grep 'SFTP|M2 EN mode' e2e/m2/detail.spec.mjs e2e/m2/i18n.spec.mjs 2>&1
$exit=$LASTEXITCODE
$ui | Select-String '(^\s*ok [12] |\b[0-9]+ passed\b)' | Add-Content -Encoding utf8 $proof
if($exit -or !($ui -match '2 passed')){throw 'SFTP UI failure'}
Get-Content -LiteralPath $proof
```

## Gotchas

- 回环服务使用内存中的 ssh2。超时测试替换 SSH 子进程。修复测试用 `sftp.json` 和模拟管理员。网页详情使用模拟引擎。安装测试不运行 MSI。记录这些边界。
- 脚本自行清理沙箱。确认 `$proof` 仍存在。保留入口、退出码、程序摘要和结果。失败时只在本机检查 `$log` 或 `$ui`。未跑的入口记 `NOT_RUN`。
- 握手通过仍可能受 `-R` 或目录权限限制。真机上传需另获对应授权。只在指定临时目录用标准 SFTP 上传和下载一次性文件，核对本地、远端、下载副本的 SHA-256，再清理本次文件。单独记录实际应用的连接结果。
