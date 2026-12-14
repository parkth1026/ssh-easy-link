# Contributing to ssh-easy-link / 贡献指南

Thank you for contributing to `ssh-easy-link`.

## Prerequisites / 开发环境要求

- Git
- Go 1.27.4
- Node.js 22.13+ (with npm)
- System OpenSSH client

## Local Build & Verification / 本地构建与验证

Use `./run` (POSIX) or `.\run.cmd` (Windows) as the unified task entry point. Run `./run` to list all actions.

```powershell
# 1. Install frontend dependencies and check Go / 安装依赖并检查 Go
.\run.cmd setup

# 2. Build all platform single binaries / 构建全平台单文件程序
.\run.cmd build.all

# 3. Run static guardrails, typecheck & go vet / 工程护栏与编译检查
.\run.cmd gate

# 4. Run Go unit tests & M1-M5 fast suite / Go 单测与快测
.\run.cmd test.fast

# 5. Pre-commit & delivery gates / 提交前门禁检查
.\run.cmd gate.precommit
.\run.cmd gate.delivery
```

For browser E2E tests / 运行浏览器端到端测试:

```powershell
npm --prefix ssh-easy-link exec -- playwright install chromium --only-shell
.\run.cmd test.e2e
```

## Engineering Guardrails / 工程红线

1. **Public-repo redaction (公开仓库脱敏)**: Never commit real IPs, accounts, hostnames, private domains, or emails. Use RFC 5737 documentation addresses (e.g., `192.0.2.10`) in examples and tests.
2. **Zero password persistence (密码零落盘)**: Never write passwords to files, argv, or logs.
3. **Dependency lock (依赖锁死)**: Go code may use only the standard library and `golang.org/x/sys`; frontend dependencies are pinned to exact versions. Discuss new dependencies in an Issue first.
4. **Green gates (门禁全绿)**: All PRs must pass `.\run.cmd gate` (rules R1-R8) and `.\run.cmd test.fast`.

## Pull Request Process / 提交 PR 流程

1. Fork the repository and create a branch from `main`.
2. Run `.\run.cmd gate` and `.\run.cmd test.fast` locally.
3. Open a Pull Request and complete the PR template with summary and verification evidence.
