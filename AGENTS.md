# AGENTS.md

`ssh-easy-link`：跨平台 Go 单文件程序，本地网页界面给普通用户，`--json` CLI 给 AI，共用同一引擎。主代码在 `ssh-easy-link/`。

## 硬红线

- **公开仓库脱敏**：代码、提交、Issue、测试与日志禁止出现真实 IP、账号、主机名、内网域后缀或邮箱；示例地址用 `192.0.2.10` 等 RFC 5737 地址。
- **密码零落盘**：绝不代输密码，不把密码写入文件、参数或日志；测本机 `sshd` 认证只用不存在的探测账号（如 `sel_nonexistent_probe_user`）。
- **依赖锁死**：Go 仅限标准库与 `golang.org/x/sys`，前端依赖精确锁版；引入新依赖前先确认。

## 常用入口与按需文档

- 任务统一通过 `./run`（Windows 用 `.\run.cmd`）发现与执行：日常快测 `test.fast`，护栏与编译检查 `gate`，提交前 `gate.precommit`。
- CLI 命令与报告契约：`ssh-easy-link/SKILL.md`
- 引擎与系统边界不变量：`docs/agents/engine-invariants.md`
- 编码规范：`CODING_STANDARDS.md`
