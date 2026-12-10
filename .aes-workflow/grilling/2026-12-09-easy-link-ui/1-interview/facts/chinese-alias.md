# 验证记录: 中文别名能否作为 ssh_config 的 Host

- 问题：`Host 办公室电脑` 写进 UTF-8 的 ssh_config 后，`ssh 办公室电脑` 能否解析到对应主机？
- 阶段与完成：2-prototype / 2026-12-09

## 方法
临时目录写 UTF-8 无 BOM 配置 `Host 办公室电脑 / HostName 192.0.2.10 / Port 2222`，用 `ssh -G -F cfg 办公室电脑` 只解析不连网。
客户端：Win32-OpenSSH 8.1p1（官方 zip）、9.5p2（System32）、Git 自带 10.2p1。
调用壳：Git Bash、cmd、Windows PowerShell 5.1、PowerShell 7。机器：Win11 26300。

## 结论
三个版本在四种壳里都解析出 `hostname 192.0.2.10`、`port 2222`。中文别名在 Win11 上可用。
C# 版当前用 `^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$` 拒绝中文别名（`KeysAndConfig.cs:54`、`Wizard.cs:138`），这是 C# 版自己的限制，不是 OpenSSH 的限制。
未证明：Win10 旧控制台（代码页 936）里手敲中文别名；Linux / macOS 客户端；带 BOM 或 GBK 编码的 config。

## 消耗
无。只解析，不连网。

## 处置
进 mock 第 1 画面的别名字段；Win10 代码页 936 进真机补测清单。
