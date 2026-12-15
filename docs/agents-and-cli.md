# Using SSH Easy Link with agents

[Quick start](../README.md#quick-start) · [中文技能与命令参考](../ssh-easy-link/SKILL.md) · [Troubleshooting](usage.md)

## Choose the right interface

| Goal | Interface | What it needs |
| --- | --- | --- |
| Set up access once | Local web UI | A person who can check the target identity and enter the remote password |
| Run a task on a paired computer | `ssh build-box` followed by a command | An agent allowed to run OpenSSH with the local SSH configuration and key |
| Inspect or change saved connections | `ssh-easy-link … --json` | The executable on the agent's PATH, or its explicit file path |

The app does not host an AI service or send a password to an agent. An alias is local to the SSH environment that reads it. A remote or cloud agent does not gain access just by knowing that name.

## First read-only task

Pair a Linux computer as `build-box` in the web UI. Give the agent this request.

> On the paired Linux computer build-box, check the space available on the root filesystem. Use the existing SSH alias. Do not change files or settings. If authentication fails, stop and tell me what failed.

The agent can run the following command. Batch mode prevents a password prompt.

```bash
ssh -o BatchMode=yes build-box df -h /
```

Report the available space and usage percentage from the returned row. If login fails, check the agent's OS account, key access, network, and local SSH configuration. Never paste credentials into a conversation.

## Inspect the connection

Examples use `ssh-easy-link` on PATH. On Windows, use `.\ssh-easy-link.exe` from the download directory. On Linux and macOS, substitute the executable path for your platform.

```bash
ssh-easy-link connect list --check --json
ssh-easy-link connect test --alias build-box --json
ssh-easy-link accept status --json
ssh-easy-link backups --json
```

- `connect list --check` returns a check result for each host. A managed alias with `ok` passed public key authentication. A manual alias with `port_open` has only passed a TCP check.
- `connect test` performs six checks and records the latest result locally. Read the first failing stage before retrying.
- `accept status` describes the machine running the command. Run it on the remote computer to inspect that computer's SSH service.
- `backups` lists local backups. Only v2 manifests support restoration.

## Change a connection with approval

For example, preview renaming an existing alias. Review the plan with the user first.

```bash
ssh-easy-link connect rename --alias build-box --new-alias build-linux --json
```

For a successful preview, expect exit code `2` and `Executed=false`. Read **every** `PLAN` row, including any files affected. If the user approves that exact operation and the required privileges are available, run the same command with `--apply`.

```bash
ssh-easy-link connect rename --alias build-box --new-alias build-linux --json --apply
```

Update references to the old alias after verifying the result. Pairing and repair may need an interactive password. Have the user complete those steps themselves.

| Exit code | Meaning for an engine report | Agent action |
| --- | --- | --- |
| `0` | No failed row | Verify the requested result and disclose `WARN` or `UNKNOWN` rows. |
| `1` | Failed | Read the first `FAIL` row and report its stage, detail and remedy. |
| `2` | Plan only | Do not claim the change was applied. Ask for approval. |

Read the JSON on stdout. For `SchemaVersion=2` reports, inspect `Rows` and `Meta.needsAdmin`. Some status and list commands have their own response shapes. The CLI does not open an elevation prompt.

## Optional skill packaging

A compatible agent can use the project's [SKILL.md](../ssh-easy-link/SKILL.md) as its operating instructions. It is written in Chinese. The English workflow above works without installing a skill.

For maintainers building a local skill tree, run `./run dist.skill` or `.\run.cmd dist.skill` from a prepared checkout. This builds Windows x64, Linux x64 and macOS arm64 skill binaries, updates the local `skill-release` branch and creates a `skill-v<version>` tag. It does not install a skill into a user profile or push to GitHub. Linux arm64 is available as a separate [release download](https://github.com/parkth1026/ssh-easy-link/releases/latest).
