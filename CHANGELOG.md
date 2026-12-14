# Changelog

All notable user-facing changes to `ssh-easy-link` are documented here. Versions follow [Semantic Versioning](https://semver.org/); the CLI JSON report schema is versioned independently via `SchemaVersion`.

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
