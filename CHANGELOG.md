# Changelog

本文件记录 `ssh-easy-link` 的主要用户可见变更。版本号遵循 [Semantic Versioning](https://semver.org/)，CLI 报告结构由独立的 `SchemaVersion` 字段控制。

## [0.3.0] - 2026-12-15

首个跨平台 Go 单文件公开版本。

### Added
- **跨平台单文件程序**：内嵌 React/Vite 本地网页界面与 `--json` CLI（`SchemaVersion=2`），提供 Windows x64、Linux x64/arm64 与 macOS arm64 四个零依赖可执行文件。
- **发起端（`connect`）完整管理**：支持免密配对（`link`）、主机列表与并发探活（`list --check`）、6 项连通验证（`test`）、改名（`rename`）、修改地址/端口/账号（`edit`）、重信主机指纹（`retrust`）、免密修复（`repair`）、删除与远端吊销（`remove`）、接管手写配置（`adopt`）。
- **被连接端（`accept`）本机管理**：支持本机状态查询（`status`）、启用/停止 `sshd`（`serve` / `stop`）、开机自启（`autostart`）、密码登录开关与零钥匙防锁死（`password-login`）、防火墙来源收窄（`firewall`）、端口修改（`port`）与授权公钥管理（`setup` / `revoke`）。
- **v2 备份与恢复**：每次变更前自动写入原文件字节、权限/DACL 与 SHA256 备份，支持一键恢复（`backups` / `restore`）。
- **Windows 本机终端选择**：支持在网页全局记住本机终端（PowerShell 7 / Windows PowerShell / Git Bash / CMD），不可用时按顺序自动回退。
- **AI Agent 技能分发打包**：新增 MIT 许可证与 `dist.skill` 打包动作，生成包含 `SKILL.md` 与三平台单文件程序的精简分发树。
- **统一任务与验收入口**：提供 `./run` 与 `.\run.cmd` 统一动作入口，以及发布验收与静态工程护栏（R1–R8）。

### Security
- 本地网页服务仅监听 `127.0.0.1` 随机端口并校验一次性 `X-Token` 请求头；关闭全部标签页满 60 秒自动退出。
- 密码零落盘，剪贴板复制屏蔽历史记录与云同步并避免远程桌面延迟渲染死锁。
- 兼容 Windows OpenSSH 10.4 主机公钥导出与异构 OpenSSH 后量子 KEX 回退。
