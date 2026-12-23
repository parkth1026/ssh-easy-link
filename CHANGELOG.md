# Changelog

All notable user-facing changes to `ssh-easy-link` are documented here. Versions follow [Semantic Versioning](https://semver.org/); the CLI JSON report schema is versioned independently via `SchemaVersion`.

## [0.3.1] - 2026-12-24

Security and stability patch release closing the zero-key SSH lockout vulnerability across platforms. / 安全与稳定性修订版本，修复跨平台零钥匙 SSH 锁死缺陷。

### Security
- **Cross-platform SSH lockout prevention / 跨平台 SSH 防锁死保护**: Reject `accept revoke`, `accept/connect restore`, and `connect remove --revoke-remote` (`NO_AUTHORIZED_KEYS`) when the change would leave zero authorized keys while password login is disabled on Windows, Linux, and macOS; align `sshd_config` `AuthenticationMethods` parsing with `sshd_config(5)`.

### Fixed
- **POSIX remote key revocation / POSIX 远端密钥撤销**: Dispatch POSIX `sh` and `awk` instead of PowerShell when `connect remove --revoke-remote` targets Linux, macOS, or adopted hosts without `# os:` metadata.
- **Host trust & reachability checks / 主机信任与连通性检测**: Match `known_hosts` entries across `HostKeyAlias`, `Match` conditions, `Include` order, and hashed hostnames; coalesce duplicate web probes, re-verify on config or trust changes, and skip queued quick probes after cancellation (#38, #39).
- **Clipboard feedback / 剪贴板复制反馈**: Distinguish lock, timeout, and write failures, and surface fingerprint copy results inside the host identity dialog (#40).

### Changed
- **Tag-verified release pipeline / 标签校验发布流水线**: Require `vMAJOR.MINOR.PATCH` tag commits in `release.yml`, verify package and binary versions plus remote tag digest before publishing, and document checksum and build provenance verification (`docs/releases.md`) (#7).
- **Bilingual web UI / 中英双语网页界面**: Complete zero-dependency English and Simplified Chinese UI switching across all views and dialogs.

## [0.3.0] - 2026-12-15

First public cross-platform Go single-binary release. / 首个跨平台 Go 单文件公开版本。

### Added
- **Cross-platform single binaries / 跨平台单文件程序**: Embedded React/Vite local web UI and `--json` CLI (`SchemaVersion=2`) for Windows x64, Linux x64/arm64, and macOS arm64.
- **Client management (`connect`) / 发起端完整管理**: Passwordless pairing (`link`), host listing & concurrent reachability checks (`list --check`), 6-step connectivity test (`test`), rename, edit, host-key retrust, repair, remove with optional remote revoke, and handwritten config adoption (`adopt`).
- **Server management (`accept`) / 被连接端本机管理**: Status inspection (`status`), `sshd` start/stop (`serve`/`stop`), autostart toggle, password-login toggle with zero-key lockout guard, firewall source allowlists (`firewall`), port changes (`port`), and authorized key management (`setup`/`revoke`).
- **Restorable v2 backups / v2 备份与恢复**: Automatic pre-mutation snapshots of original bytes, permissions/DACLs, and SHA-256 checksums (`backups` / `restore`).
- **Local terminal selector (Windows) / Windows 本机终端选择**: Persists preferred terminal (PowerShell 7, Windows PowerShell, Git Bash, CMD) with automatic fallback.
- **AI Agent skill packager / 技能分发打包**: MIT license and `dist.skill` action for building minimal skill distribution trees.
- **CI/CD & Open-Source Governance / 自动化与开源治理**: GitHub Actions CI (`ci.yml`), automated Release with `SHA256SUMS.txt` and build provenance attestations (`release.yml`), and bilingual documentation (`README.md` / `README.zh-CN.md`).

### Security
- Loopback-only web UI (`127.0.0.1`) with one-time `X-Token` authentication and 60-second idle auto-exit.
- Zero password persistence, clipboard history/cloud-sync exclusion, and remote-desktop clipboard deadlock prevention.
- Compatible with Windows OpenSSH 10.4 host-key export and heterogeneous post-quantum KEX fallback.
