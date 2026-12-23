---
name: verify-ssh-easy-link-lockout
description: "对 ssh-easy-link 的 accept 命令做有界穷举验证：任意 accept 变更序列之后，本机至少还有一把授权钥匙，或密码登录开着（拒绝锁死）。改动 internal/engine 下 local.go 的 password-login、revoke、setup，backup.go 的 restoreFiles，或 sshdconfig.go 的解析后运行。一条命令，默认约 10 秒。"
---

# Verify ssh-easy-link lockout

Read `.agents/skills/verify-ssh-easy-link-lockout/SKILL.md` from the repository root in full and follow its steps. Resolve relative paths under `features/`, `scripts/`, and `references/` from `.agents/skills/verify-ssh-easy-link-lockout/`.
