# Contributing to ssh-easy-link

感谢你参与 `ssh-easy-link` 的开发与改进。

## 开发环境要求

- Git
- Go 1.27.4
- Node.js 22.13+（含 npm）
- 系统自带 OpenSSH 客户端

## 本地构建与验证

仓库提供统一的 `./run`（POSIX）与 `.\run.cmd`（Windows）任务入口。运行 `./run` 可查看全部动作与说明。

```powershell
# 1. 安装前端依赖并检查 Go 环境
.\run.cmd setup

# 2. 构建三平台单文件程序
.\run.cmd build.all

# 3. 运行静态工程护栏、类型检查与 go vet
.\run.cmd gate

# 4. 运行 Go 单元测试与 M1–M5 快测
.\run.cmd test.fast

# 5. 提交前门禁检查
.\run.cmd gate.precommit
.\run.cmd gate.delivery
```

首次运行浏览器端到端测试前，需安装 Chromium 无头壳：

```powershell
npm --prefix ssh-easy-link exec -- playwright install chromium --only-shell
.\run.cmd test.e2e
```

## 工程约束与红线

1. **公开仓库脱敏**：提交、Issue、测试与日志中严禁出现真实 IP、账号、主机名、内网域后缀或个人邮箱。文档与测试示例仅使用 RFC 5737 / 安全占位网段（如 `192.0.2.10`）。
2. **密码零落盘**：严禁将密码写入文件、命令行参数或日志。
3. **依赖锁死**：Go 端仅允许标准库与 `golang.org/x/sys`；前端依赖须精确锁版。引入新依赖前请先在 Issue 中讨论。
4. **通过静态护栏**：所有 PR 须通过 `.\run.cmd gate`（覆盖 R1–R8 规则）与自动化测试。

## 提交 PR 流程

1. Fork 本仓库并从 `main` 创建功能或修复分支。
2. 完成修改后，在本地运行 `.\run.cmd gate` 与 `.\run.cmd test.fast`。
3. 提交 Pull Request，按模板填写变更说明、验证结果与影响范围。
