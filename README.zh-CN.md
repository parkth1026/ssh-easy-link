# ssh-easy-link

[English](README.md) · **简体中文**

**为 AI 助手创建 SSH 免密连接。** 你在本地网页上配对两台电脑，给远程电脑取个名字，例如 `build-box`。以后直接告诉 AI 助手在哪台电脑上执行任务，无需把密码发给它。

[下载](#下载) · [首次配对](#快速开始) · [AI 任务示例](#把任务交给-ai-助手) · [权限与撤销](#权限与撤销) · [常见问题](#常见问题)

![你把连接命名为 build-box。SSH Easy Link 安装公钥并验证免密登录。AI 助手用 ssh build-box df -h / 检查磁盘空间。](docs/assets/ssh-easy-link-overview.png)

## 下载

按**运行 AI 助手的电脑**选择版本。每个版本只有一个可执行文件，内含网页界面。

**[Windows x64](https://github.com/parkth1026/ssh-easy-link/releases/latest/download/ssh-easy-link.exe)** · **[macOS Apple Silicon](https://github.com/parkth1026/ssh-easy-link/releases/latest/download/ssh-easy-link-darwin-arm64)** · **[Linux x64](https://github.com/parkth1026/ssh-easy-link/releases/latest/download/ssh-easy-link-linux-x64)** · **[Linux arm64](https://github.com/parkth1026/ssh-easy-link/releases/latest/download/ssh-easy-link-linux-arm64)**

[版本说明](https://github.com/parkth1026/ssh-easy-link/releases/latest) · [SHA-256 校验值](https://github.com/parkth1026/ssh-easy-link/releases/latest/download/SHA256SUMS.txt) · [校验下载文件](docs/releases.md)

Windows 用户双击 `ssh-easy-link.exe` 即可启动。如需切换语言，拉宽浏览器窗口，在左侧栏底部选择「中文」或「EN」。

<details>
<summary>Linux 和 macOS 启动命令</summary>

在下载目录中，只运行对应平台的两行命令。

```bash
# Linux x64
chmod +x ssh-easy-link-linux-x64
./ssh-easy-link-linux-x64

# Linux arm64
chmod +x ssh-easy-link-linux-arm64
./ssh-easy-link-linux-arm64

# macOS Apple Silicon
chmod +x ssh-easy-link-darwin-arm64
./ssh-easy-link-darwin-arm64
```

</details>

## 快速开始

本机需要 OpenSSH 客户端，并且能访问远程电脑的 SSH 服务。请使用你有权登录的远程账号。

1. 在运行 AI 助手的电脑上打开本地网页，选择「连一台新电脑」。
2. 如果远程电脑还没开启 SSH，按页面提示操作。在远程 Windows 或 Linux 电脑上运行引导命令。macOS 用户在「系统设置」中开启「远程登录」。
3. 在本地表单填写远程地址和账号。点击「改名」，输入 `build-box`。通过可信渠道核对主机指纹后，亲自输入一次远程密码，开始配对。
4. 等待页面显示「免密码登录通过」，并核对远程账号。看到 `ssh build-box` 后即可关闭网页。

## 把任务交给 AI 助手

以下示例适用于已配对的 Linux 电脑 `build-box`。可以直接复制给 AI 助手。

> 通过 SSH 检查 build-box 根分区的磁盘空间。告诉我剩余空间和使用率，不做任何修改。

> 检查 build-box 有没有安装 Git 和 Python。列出版本，不安装任何软件。

> 用已有的两个 SSH 别名，对比 build-box 和 test-box 各自已经连续运行了多久。只读检查。

第一项任务可以用 `ssh build-box df -h /` 完成。最后一项还需要配对第二台电脑，名为 `test-box`。

**使用已有别名无需另装技能。** AI 助手需要有权运行 OpenSSH，并能使用配对时的本机配置和密钥。如果还要让 AI 助手管理连接，请看[命令行与技能指南](ssh-easy-link/SKILL.md)。

## 工作原理

程序把公钥安装到远程电脑，在本机的 `known_hosts` 记录主机指纹，将别名写入 `~/.ssh/config`。随后依次检查 SSH 配置、网络、主机指纹、公钥登录、远程账号和电脑名。后续登录由 OpenSSH 完成。

## 权限与撤销

- 网页配对时，只在本地表单输入密码。程序不保存密码。私钥留在本机。
- 远程账号决定 AI 助手能做什么。建议使用专用账号，只授予任务所需权限。提示词里的「只读」无法限制账号权限。
- 撤销前，先确认其他登录方式可用。然后在远程电脑上核对并撤销对应公钥，检查结果。仅删除本地别名会保留远程授权。详见[密钥与备份管理](docs/usage.zh-CN.md)。

## 常见问题

**两台电脑可以在不同网络吗？** 可以，前提是本机能访问远程 SSH 端口。本工具不创建跨网隧道。

**我能连接，为什么 AI 助手连不上？** 检查 AI 助手使用的账号和运行环境。容器、云端环境或其他系统账号可能无法读取相同的 SSH 配置，网络权限也可能不同。请勿在对话中粘贴凭据。

**两台电脑都要运行程序吗？** 本地网页会引导你设置远程电脑。如果远程 SSH 已可用，可以直接填地址。你也可以在 Windows 或 Linux 远程电脑上运行程序，管理 SSH 服务和公钥。

**主机指纹变了怎么办？** 暂停连接。通过独立渠道核实新指纹后再更新信任。详见[平台支持与故障排查](docs/usage.zh-CN.md)。

## 文档与反馈

[命令行与技能](ssh-easy-link/SKILL.md) · [构建与测试](CONTRIBUTING.md) · [路线图](ROADMAP.md) · [更新日志](CHANGELOG.md) · [持续集成](https://github.com/parkth1026/ssh-easy-link/actions/workflows/ci.yml) · [MIT 许可证](LICENSE)

[报告缺陷](https://github.com/parkth1026/ssh-easy-link/issues/new?template=bug_report.yml) · [提出建议](https://github.com/parkth1026/ssh-easy-link/issues/new?template=feature_request.yml) · [私密报告漏洞](https://github.com/parkth1026/ssh-easy-link/security/advisories/new) · [安全策略](SECURITY.md)

公开日志和截图前，请先移除真实地址、账号、主机名、密钥和会话令牌。
