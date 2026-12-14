# ssh-easy-link

<p align="center">
  <strong>English</strong> | <a href="README.zh-CN.md">简体中文</a>
</p>

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![CI](https://github.com/parkth1026/ssh-easy-link/actions/workflows/ci.yml/badge.svg)](https://github.com/parkth1026/ssh-easy-link/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/parkth1026/ssh-easy-link)](https://github.com/parkth1026/ssh-easy-link/releases/latest)
[![Platform](https://img.shields.io/badge/Platform-Windows%20%7C%20Linux%20%7C%20macOS-lightgrey.svg)](#supported-platforms)
[![Single Binary](https://img.shields.io/badge/Runtime-Single%20Binary%20(Go)-00ADD8.svg)](#installation)

Set up passwordless SSH between two computers without touching a terminal. Humans use the built-in local web UI; AI agents and scripts drive the exact same engine via a structured `--json` CLI.

`ssh-easy-link` is a zero-dependency, cross-platform Go single binary (~9 MB) with an embedded React web interface and a `SchemaVersion=2` JSON CLI. Run the same executable on both machines:

- **Client side (`connect`)**: Generates and stores Ed25519 keys, manages `~/.ssh/config` and `known_hosts`, and handles pairing, quick reachability checks, 6-step connectivity tests, renaming, editing, host-key retrust, repair, adoption of handwritten entries, and backup restoration.
- **Server side (`accept`)**: Configures and manages the local `sshd` service, autostart, password authentication toggle, firewall source allowlists, listening port, and authorized keys.

## UI Preview

| Managed Hosts & One-Click Connect | Guided Two-Machine Pairing |
| --- | --- |
| ![Hosts List UI](docs/assets/ui-hosts-en.png) | ![Pairing Workbench UI](docs/assets/ui-pair-en.png) |

---

## Key Features

- **Single binary, zero runtime dependencies**: The web UI is embedded into a standalone Go executable. No Node.js, Python, or .NET runtime required.
- **Local loopback web UI**: Launching with no arguments starts a loopback server on `127.0.0.1:<random-port>` and opens the browser with a one-time token.
- **AI-friendly `--json` CLI**: All 19 mutating actions default to a **two-phase plan/apply contract** (dry-run plan returns exit code `2`; pass `--apply` to execute).
- **Secure by default**: Passwords are never persisted to disk, CLI args, or logs. Privilege elevation is requested on demand per action. Password login cannot be disabled when zero authorized keys exist.
- **Restorable v2 backups**: Every mutation automatically snapshots original bytes, file permissions/DACLs, and SHA-256 digests before writing changes.

---

## Supported Platforms

| Platform | Binary | Client (`connect`) | Server (`accept`) | Data & Backup Directory |
| --- | --- | --- | --- | --- |
| Windows x64 | `ssh-easy-link.exe` | Full support (GUI subsystem, no console flash; full stdout in terminal) | Full support (`sshd`, firewall rules, DACLs, on-demand UAC) | `%LOCALAPPDATA%\WindowsSshLink` |
| Linux x64 / arm64 | `ssh-easy-link-linux-x64`, `ssh-easy-link-linux-arm64` | Full support | Full support (`systemd`, `ufw`/`firewalld`, permissions, on-demand `pkexec`/`sudo`) | `$XDG_DATA_HOME/ssh-easy-link` (default `~/.local/share/ssh-easy-link`) |
| macOS arm64 | `ssh-easy-link-darwin-arm64` | Full support | Read-only detection + System Settings guidance (does not mutate macOS Remote Login) | `~/Library/Application Support/ssh-easy-link` |

**Prerequisite**: System OpenSSH installed on both machines (built into Windows 10/11, major Linux distributions, and macOS).

---

## Installation

### Option 1: Download Prebuilt Single Binary (Recommended)

Download the binary for your platform from [GitHub Releases](https://github.com/parkth1026/ssh-easy-link/releases/latest):

- **Windows x64**: Download `ssh-easy-link.exe`. Double-click to open the local web UI, or run `.\ssh-easy-link.exe --help` in a terminal.
- **Linux x64 / arm64**:
  ```bash
  chmod +x ssh-easy-link-linux-x64   # Use ssh-easy-link-linux-arm64 on ARM64
  ./ssh-easy-link-linux-x64
  ```
- **macOS arm64**:
  ```bash
  chmod +x ssh-easy-link-darwin-arm64
  ./ssh-easy-link-darwin-arm64
  ```

> Optional: Rename the binary to `ssh-easy-link` (`ssh-easy-link.exe` on Windows) and place it on your `PATH`. Every release ships with `SHA256SUMS.txt` and GitHub build provenance attestations for integrity verification.

### Option 2: Install as an AI Agent Skill

This repository maintains a minimal skill distribution tree (`dist.skill`, containing `LICENSE`, `SKILL.md`, the real-machine checklist, and prebuilt binaries). Read [ssh-easy-link/SKILL.md](ssh-easy-link/SKILL.md) to integrate with Agent Skills-compatible clients, or build the skill tree locally:

```bash
./run dist.skill
```

### Option 3: Build from Source

Requires **Git**, **Go 1.27.4**, and **Node.js 22.13+** (with npm).

```powershell
# Windows (PowerShell / CMD)
git clone https://github.com/parkth1026/ssh-easy-link.git
cd ssh-easy-link
.\run.cmd setup
.\run.cmd build.all
```

```bash
# Linux / macOS
git clone https://github.com/parkth1026/ssh-easy-link.git
cd ssh-easy-link
./run setup
./run build.all
```

Built binaries are written to `ssh-easy-link/dist/`. To build only the Windows binary, run `.\run.cmd build`.

---

## Quick Start

### 1. Local Web UI

1. Double-click the binary (or run it with no arguments) to open `http://127.0.0.1:<port>/#t=<one-time-token>`.
2. Open **Pair a new computer**, copy the generated bootstrap command to the target machine, then enter the target IP, username, and password once. `ssh-easy-link` deploys your public key, verifies the host key, runs a 6-step passwordless login test, and disables temporary password login on the target if it was enabled for pairing.
3. Manage all paired hosts from the main list: one-click connect, batch reachability test, rename, edit address/port/user, retrust host key, repair, or restore backups.

**Web UI behavior**:
- **Refresh & authorization**: The `#t=` token is stripped from the address bar immediately after load. Pressing `F5` reloads the host list and clears unsaved forms without re-executing operations. If you see an expired session notice, launch the binary again (copying the URL into a new tab does not carry the session token).
- **Reconnect & idle exit**: The UI retries connection drops at 1s, 2s, and 4s intervals. When all tabs stay closed for 60 seconds with no running tasks, the background process exits automatically.
- **Single-instance reuse**: Launching the binary again with the same data directory opens the existing web session instead of spawning a duplicate server.
- **Local terminal selection (Windows)**: Click **Local Terminal** at the bottom-left corner to keep auto-detection (**PowerShell 7 -> Windows PowerShell -> Git Bash -> CMD**) or pin a preferred terminal across all connections.

### 2. `--json` CLI (AI Agents & Automation)

Read-only commands run immediately. Mutating commands preview a plan first (exit code `2`) and execute only when `--apply` is passed:

```bash
# List SSH hosts and run concurrent reachability checks (never prompts for passwords)
ssh-easy-link connect list --check --json

# Preview a pairing plan (exit code 2, makes no changes)
ssh-easy-link connect link --host 192.0.2.10 --user alice --alias work-pc --json

# Execute pairing after reviewing the plan (prompts once for password in interactive TTY)
ssh-easy-link connect link --host 192.0.2.10 --user alice --alias work-pc --apply --json

# Run 6-step passwordless verification on a paired host
ssh-easy-link connect test --alias work-pc --json

# Inspect local sshd, firewall, and authorized keys status
ssh-easy-link accept status --json

# List restorable v2 backups
ssh-easy-link backups --json
```

See [ssh-easy-link/SKILL.md](ssh-easy-link/SKILL.md) for the complete CLI command, exit code, and error code reference.

---

## Security & Backup Model

- **Zero password persistence**: CLI flows use native OpenSSH interactive prompts. Web pairing uses an in-memory, one-time loopback `SSH_ASKPASS` token with `StrictHostKeyChecking=yes` and zeros the password immediately after use.
- **Clipboard protection**: Copy actions run on the backend with history and cloud-sync exclusion flags (`CanIncludeInClipboardHistory=0`, `CanUploadToCloudClipboard=0`), and use a short-lived helper process to prevent remote-desktop clipboard deadlocks.
- **Config boundaries**: Handwritten `~/.ssh/config` entries are never modified unless explicitly adopted via `adopt`. Original line endings and UTF-8 (no BOM) encoding are preserved.
- **Backup scope**: `restore` restores only the files and newly created firewall rules recorded in the v2 manifest. It does not uninstall OS components, regenerate host keys, or change default shells.

---

## Development & Verification

All project tasks are exposed through `./run` (POSIX) and `.\run.cmd` (Windows). Run `./run` to list available actions, or `./run <id> -n` to preview a command.

| Directory | Purpose |
| --- | --- |
| `ssh-easy-link/` | Cross-platform Go engine, embedded React/Vite UI, `--json` CLI, and test suites |
| `scripts/` | Unified task runner (`run.mjs`), delivery gates, and `dist.skill` packager |
| `docs/` | Engineering invariants, domain glossary, and UI assets |
| `spikes/` | Early cross-platform feasibility prototypes |

```powershell
# 1. Install dependencies & headless browser (first checkout)
.\run.cmd setup
npm --prefix ssh-easy-link exec -- playwright install chromium --only-shell

# 2. Fast test suite (Go unit tests + M1-M5 black-box tests)
.\run.cmd test.fast

# 3. Static guardrails, typecheck, go vet, and delivery gate
.\run.cmd gate
.\run.cmd gate.delivery

# 4. Full Windows release verification (requires local sshd on 127.0.0.1:22 with Ed25519 host key)
.\run.cmd verify.release
```

See [CONTRIBUTING.md](CONTRIBUTING.md) and [real-machine-checklist.md](ssh-easy-link/docs/real-machine-checklist.md) for detailed contribution and cross-machine verification steps.

<details>
<summary>Historical Issue Number Mapping (Repository Migration)</summary>

Older commits reference issue numbers from the archived `parking-agents` repository (GitHub redirects them automatically):

| Old Repo | This Repo |
| --- | --- |
| #199 (Map) | #6 |
| #200 | #1 |
| #201 | #2 |
| #202 | #3 |
| #203 | #4 |
| #204 | #5 |

</details>

---

## Documentation & License

- Changelog: [CHANGELOG.md](CHANGELOG.md)
- Contributing Guide: [CONTRIBUTING.md](CONTRIBUTING.md)
- Security Policy: [SECURITY.md](SECURITY.md)
- License: [MIT License](LICENSE)
