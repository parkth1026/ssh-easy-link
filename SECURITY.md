# Security Policy / 安全策略

## Supported Versions / 支持的版本

Security fixes are currently provided for the latest `0.3.x` release.

当前仅对最新发布的 `0.3.x` 版本提供安全修复。

## Security Boundaries / 安全模型边界

- **Zero password persistence / 密码零落盘**: Passwords are never written to CLI arguments, config files, or logs. Web pairing uses an in-memory one-time loopback token (`SSH_ASKPASS`) and clears memory immediately after use.
- **Loopback-only web server / 仅监听本地回环**: The local web UI binds exclusively to `127.0.0.1:<random-port>` and validates a one-time `X-Token` header on all `/api/*` endpoints.
- **On-demand elevation / 按需单次提权**: The main process never runs persistently as Administrator/root; elevation is requested per action only when required.
- **Zero-key lockout guard / 零钥匙防锁死**: Disabling password login is rejected when zero authorized keys are present.

## Reporting a Vulnerability / 报告安全漏洞

Do **not** open a public GitHub Issue for undisclosed security vulnerabilities.

请勿通过公开 GitHub Issue 提交未披露的安全漏洞。

[Report a vulnerability privately / 私密报告漏洞](https://github.com/parkth1026/ssh-easy-link/security/advisories/new)

Please include the following information. 请提供以下信息。

1. Platform and version (`ssh-easy-link --version`).
2. Minimal reproduction steps (redact all real IPs, hostnames, usernames, and private keys).
3. Expected security boundary and observed impact.

Never include passwords, private keys, session URLs or unredacted logs. 请勿附上密码、私钥、会话链接或未脱敏的日志。

We aim to acknowledge reports within 72 hours. 我们的目标是在 72 小时内确认收到报告。
