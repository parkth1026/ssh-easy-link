<!-- 确认版 v3.3 · 锁定 | 用户确认 2026-12-10T03:27+08:00
     执行 Agent 改的是产品，不是这份对照物。
     用户意见：AI 仍要能完整通过 CLI 驱动；示例数据脱敏；补齐 repair 与零钥匙拦截示例
     状态：confirmed -->
# 可执行示例: AI 通过 CLI 做网页上的同一件事

**确认版·锁定（v3.3）。** 执行 Agent 改的是产品，不是这份示例。
报文结构只在 `api-mock.md` 定义；这里只写怎么调用、退出码、人看到什么。输出是写死的示例（全部为虚构地址与账号）。

## 场景 1：现有配对用法必须逐字节一样能跑（不变）

```console
$ ssh-easy-link connect link --host 192.168.1.220 --user Administrator --alias win-192-168-1-220 --json
# 退出码 2：只出计划，Report.Executed=false，Rows 全是 State=PLAN
$ ssh-easy-link connect link --host 192.168.1.220 --user Administrator --alias win-192-168-1-220 --apply
# 交互终端里由 OpenSSH 自己提示密码（原 AC-7 路径，不走 askpass）
# 退出码 0：无 FAIL
```

`accept serve`、`connect test`、`restore` 等 C# 版已有命令同理：参数、退出码、`--json` 字段不变。

## 场景 2：改名与免密失效重新配对（新增命令）

```console
$ ssh-easy-link connect rename --alias win-192-168-1-220 --new-alias 办公室电脑 --json
→ 退出码 2，计划两行：改受管区块名字；备份 ~/.ssh/config
$ ssh-easy-link connect rename --alias win-192-168-1-220 --new-alias 办公室电脑 --apply --json
→ 退出码 0；之后 `ssh 办公室电脑` 可用，`ssh win-192-168-1-220` 不再解析
$ ssh-easy-link connect rename --alias win-192-168-1-220 --new-alias build-server --json
→ 退出码 1，FAIL「别名已由其他配置使用」，不出计划

$ ssh-easy-link connect repair --alias 办公室电脑 --json
→ 退出码 2，计划：重新放公钥、修权限、免密复测、关回临时密码登录
$ ssh-easy-link connect repair --alias 办公室电脑 --apply
→ 交互终端由 OpenSSH 提示一次密码；退出码 0
```

## 场景 3：关闭本机密码登录与零钥匙保护（新增命令，需要管理员）

```console
PS> ssh-easy-link accept password-login --enabled false --json
→ 退出码 2；Meta.needsAdmin=true；计划：PasswordAuthentication no、重启 sshd、本机自检
PS(管理员)> ssh-easy-link accept password-login --enabled false --apply --json
→ 退出码 0（若授权钥匙数为 0 则返回退出码 1，FAIL「目前没有免密钥匙」，拒绝锁死）
PS(非管理员)> ssh-easy-link accept password-login --enabled false --apply --json
→ 退出码 1，FAIL「需要管理员权限」；CLI 不自己弹提权框（提权只在网页路径由引擎发起）
```

## 场景 4：AI 查看全部状态（只读）

```console
$ ssh-easy-link connect list --json        # ★ 新增；同 GET /api/hosts
$ ssh-easy-link accept status --json       # ★ 新增；同 GET /api/local
$ ssh-easy-link backups --json             # ★ 新增；同 GET /api/backups
→ 退出码 0；只读命令没有 --apply
```

## 场景 5：双击与管道调用

| 怎么启动 | 结果 |
| --- | --- |
| 双击、无参数 | 不弹黑窗，打开浏览器网页 |
| 终端里无参数运行 | 同上，并在终端打印一行页面地址（不含令牌之外的秘密） |
| 带任何子命令 | 纯 CLI，不起网页；stdout 输出给管道（Bun GUI 子系统 EXE 已实测可读 stdout） |
| `--ui` | 强制起网页（AI 帮用户打开界面时用） |
