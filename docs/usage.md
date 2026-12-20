# Using SSH Easy Link

[Quick start](../README.md#quick-start) · [简体中文](usage.zh-CN.md) · [Agent and CLI guide](agents-and-cli.md)

## Choose where to run it

Launch the executable without arguments under the same OS account that will run SSH. The local web UI uses a random loopback port. **My Connections** manages outbound SSH access. **Incoming Access** manages the computer you are sitting at.

| System | Pair from this computer | Manage incoming access | App data and backups |
| --- | --- | --- | --- |
| Windows x64 | Yes | Service, startup, firewall, port, password login and authorized keys | `%LOCALAPPDATA%\WindowsSshLink` |
| Linux x64 or arm64 | Yes | Service via systemd, supported firewalls, port, password login and authorized keys | `$XDG_DATA_HOME/ssh-easy-link` or `~/.local/share/ssh-easy-link` |
| macOS Apple Silicon | Yes | Status only. Manage Remote Login in System Settings | `~/Library/Application Support/ssh-easy-link` |

You only need the local app to pair with an existing SSH server that accepts the target account's password. If SSH is off, review the generated instructions on the target before continuing. Setup may start a service, change firewall rules or temporarily allow password authentication. Limit incoming access to the networks or computers that need it.

## Manage a connection

1. Open **My Connections** and select **Test All**. For managed entries this checks public key access. For manually configured entries, **Port Open** only confirms that a TCP connection succeeded.
2. Select the computer for a detailed test, or to edit its name, address, port or account. Update saved agent instructions if you rename the alias.
3. On Windows, use **Local Terminal** to select the local terminal application. This does not change the remote shell.

The app leaves manual SSH entries alone unless you explicitly adopt one. When you pair, compare the displayed fingerprint with the one obtained independently from the target or its administrator. First use otherwise relies on trust on first use (TOFU).

## Withdraw access

1. Keep an alternate way to sign in to the remote computer. Check whether other clients or tasks share the same key.
2. On the remote Windows or Linux computer, open **Incoming Access**. Match the authorized public key to the one shown under **Advanced: Public Key on This PC** on the client. Remove only the intended authorization. On macOS, ask the account owner to manage authorized keys directly.
3. Confirm the key is absent on the remote account and that a new login with that key is denied. Review existing sessions separately. Other authorized keys can still work.
4. Remove the local alias from **My Connections** if it is no longer needed. The removal dialog can also request remote revocation while the connection still works. Confirm the outcome on the target before relying on it.

## Restore a backup

Use **Backups & Restore** on the computer that made the change. Select a v2 backup and read the proposed file changes. Check that you will retain a working login. The app saves the current files before restoring. Restoration covers recorded files, permissions and newly created firewall rules in the manifest. It does not uninstall packages or restore the entire machine.

## Troubleshoot

| Symptom | What to check |
| --- | --- |
| Another application holds the clipboard | Check the process name if shown. If several remote tools sync the clipboard, keep sync on in only one tool and try again. |
| Copy timed out or failed | Retry. For setup and SSH commands, select the command in the manual copy box and press Ctrl+C on Windows. A timeout alone does not identify a clipboard owner. |
| The UI is in Chinese | Widen the window to at least 960 CSS pixels and select **EN** in the sidebar. |
| Session expired | Reopen the executable. The one-time token disappears from the URL after loading. Refreshing clears unsaved forms. |
| The remote computer is unreachable | Check that it is awake, that SSH is listening on the chosen port, and that the client has a route to it. |
| Host key changed | Stop. Verify the new fingerprint independently before using **Compare Key**. |
| Authentication failed | Confirm the remote account and its authorized keys. If needed, use **Repair** and enter the password yourself. |
| Temporary password login status is uncertain | Check the remote SSH settings directly before leaving the computer unattended. |
| The agent cannot find the alias | Check the agent's OS account, SSH configuration, execution permissions and network. A separate container or cloud session may have none of these. |

The local page retries interruptions after 1, 2 and 4 seconds. With all tabs closed and no active tasks, the app exits after 60 seconds. Already configured OpenSSH aliases remain available.
