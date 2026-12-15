# ssh-easy-link

**English** · [简体中文](README.zh-CN.md)

**Set up passwordless SSH for your AI agent.** Pair two computers in a local web form. Give the remote computer a name like `build-box`, then ask your agent to run tasks there without sharing your password.

[Download](#download) · [Pair computers](#quick-start) · [Example tasks](#give-your-agent-a-task) · [Permissions](#access-and-revocation) · [FAQ](#faq)

![You name the connection build-box. SSH Easy Link installs your public key and verifies login. Your agent uses ssh build-box df -h / to check disk space.](docs/assets/ssh-easy-link-overview.png)

## Download

Choose the system **where your agent runs**. Each download is a single executable with the web UI built in.

**[Windows x64](https://github.com/parkth1026/ssh-easy-link/releases/latest/download/ssh-easy-link.exe)** · **[macOS Apple Silicon](https://github.com/parkth1026/ssh-easy-link/releases/latest/download/ssh-easy-link-darwin-arm64)** · **[Linux x64](https://github.com/parkth1026/ssh-easy-link/releases/latest/download/ssh-easy-link-linux-x64)** · **[Linux arm64](https://github.com/parkth1026/ssh-easy-link/releases/latest/download/ssh-easy-link-linux-arm64)**

[Release notes](https://github.com/parkth1026/ssh-easy-link/releases/latest) · [SHA-256 checksums](https://github.com/parkth1026/ssh-easy-link/releases/latest/download/SHA256SUMS.txt) · [Verify your download](docs/releases.md)

On Windows, double-click `ssh-easy-link.exe`. If the page opens in Chinese, widen the window and select **EN** at the bottom of the sidebar.

<details>
<summary>Linux and macOS launch commands</summary>

In your download directory, run the two lines for your platform.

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

## Quick start

You need an OpenSSH client on the local computer and a reachable SSH service on the remote computer. Use a remote account you are authorized to access.

1. On the computer running your agent, open **Pair a Computer** in the local web UI.
2. If SSH is off, follow the instructions for the remote system. Run the generated setup command on the remote Windows or Linux computer. On macOS, enable **Remote Login** in System Settings.
3. In the local form, enter the remote address and username. Choose **Rename** and enter `build-box`. Check the host fingerprint against a trusted source before you enter the password yourself and start pairing.
4. Wait for **Passwordless Login Verified** and check the account shown. The page displays `ssh build-box`. You can now close the browser.

## Give your agent a task

Copy one of these requests for a Linux computer paired as `build-box`.

> Check free space on the root filesystem of build-box over SSH. Report available space and usage percentage. Make no changes.

> Check whether Git and Python are installed on build-box. Report their versions without installing anything.

> Compare the system uptime on build-box and test-box. Use the two existing SSH aliases and make no changes.

For the first task, the agent can run `ssh build-box df -h /`. The last task requires a second paired computer named `test-box`.

**No extra agent skill is required** to use an alias. Your agent needs permission to run OpenSSH with the local configuration and key used during pairing. To manage connections programmatically, see the [CLI and agent guide](docs/agents-and-cli.md).

## How it works

The app installs your public key on the remote computer, records the host key in `known_hosts` and writes the alias to `~/.ssh/config`. It checks the SSH configuration, network, host key, public key login, account and computer name. OpenSSH handles subsequent sessions.

## Access and revocation

- Enter the password only in the local pairing form. The app does not save it. The private key stays on the local computer.
- A successful login grants the permissions of the remote account. Use a dedicated account with only the access your agent needs. A read-only request alone does not enforce read-only access.
- To withdraw access, confirm another login method works first. Revoke the matching public key on the remote computer and verify the result. Removing just the local alias leaves the remote authorization in place. [Manage keys and backups](docs/usage.md)

## FAQ

**Can the computers be on different networks?** Yes, if the client can reach the remote SSH port. The app does not create a tunnel.

**Why can I connect while my agent cannot?** Check which account and environment run the agent. A cloud runner, container or separate OS user may have different SSH files or network access. Keep credentials out of chat.

**Do I need to run the app on both computers?** The local form guides you through remote setup. If SSH is already available, enter the remote address directly. The app also offers optional service and key management on Windows and Linux.

**What if a host key changes?** Stop and confirm the new fingerprint independently before updating trust. See [troubleshooting and platform support](docs/usage.md).

## Documentation and support

[CLI and agent guide](docs/agents-and-cli.md) · [Build and test](CONTRIBUTING.md) · [Roadmap](ROADMAP.md) · [Changelog](CHANGELOG.md) · [CI](https://github.com/parkth1026/ssh-easy-link/actions/workflows/ci.yml) · [MIT license](LICENSE)

[Report a bug](https://github.com/parkth1026/ssh-easy-link/issues/new?template=bug_report.yml) · [Suggest a feature](https://github.com/parkth1026/ssh-easy-link/issues/new?template=feature_request.yml) · [Report a vulnerability privately](https://github.com/parkth1026/ssh-easy-link/security/advisories/new) · [Security policy](SECURITY.md)

Redact addresses, account names, hostnames, keys and session tokens from logs and screenshots before sharing them.
