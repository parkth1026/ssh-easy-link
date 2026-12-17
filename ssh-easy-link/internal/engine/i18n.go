package engine

import (
	"errors"
	"fmt"
	"os"
	"regexp"
	"slices"
	"strings"
)

type Lang string

const (
	LangZH  Lang = "zh"
	LangEN  Lang = "en"
	LangEnv      = "SSH_EASY_LINK_LANG"
)

func ParseLangValue(raw string) (Lang, bool) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "zh", "zh-cn", "zh_cn":
		return LangZH, true
	case "en", "en-us", "en_us":
		return LangEN, true
	default:
		return "", false
	}
}

func ResolveCLILang(args []string) (Lang, []string, error) {
	var resolved Lang
	seen := false
	clean := make([]string, 0, len(args))
	for i := 0; i < len(args); i++ {
		if args[i] != "--lang" {
			clean = append(clean, args[i])
			continue
		}
		if seen {
			return LangEN, nil, errors.New("Duplicate option --lang.")
		}
		seen = true
		if i+1 >= len(args) || strings.HasPrefix(args[i+1], "--") {
			return LangEN, nil, errors.New("Missing value for --lang; use zh or en.")
		}
		i++
		val := args[i]
		if strings.ContainsAny(val, "\r\n\x00") {
			return LangEN, nil, errors.New("Option --lang cannot contain newlines or NUL.")
		}
		parsed, ok := ParseLangValue(val)
		if !ok {
			return LangEN, nil, errors.New("Unsupported --lang value; use zh or en.")
		}
		resolved = parsed
	}
	if seen {
		return resolved, clean, nil
	}
	envRaw := strings.TrimSpace(os.Getenv(LangEnv))
	if envRaw == "" {
		return LangZH, clean, nil
	}
	parsed, ok := ParseLangValue(envRaw)
	if !ok {
		return LangEN, nil, errors.New("Unsupported SSH_EASY_LINK_LANG value; use zh or en.")
	}
	return parsed, clean, nil
}

var HelpEN = Product + " " + Version + ` - Connect two computers over passwordless SSH (compatible with windows-ssh-link 2.1)
` + Product + `                          Launch local loopback Web UI (127.0.0.1 random port)
` + Product + ` <connect|accept> <action> [options]

Recommended two-step setup (enter password only once):
  accept serve [--port 22] [--peer-ip IP]        Target admin: install/start system sshd and fix stale ListenAddress
  connect link --host IP --user NAME [--alias NAME] [--fingerprint SHA256:...]
                                                 Initiator: sign in once with password, write key/known_hosts/config, and verify passwordless login

Manage saved connections (initiator):
  connect list [--check]                         List all hosts in ~/.ssh/config; --check runs concurrent 3s probes
  connect test --alias A                         Full test: ssh -G, TCP, host key check, public-key auth, whoami/hostname, SFTP handshake (no write test)
  connect rename --alias A --new-alias B         Rename a managed connection
  connect edit --alias A [--host IP] [--port N] [--user NAME] [--fingerprint SHA256:...]
  connect retrust --alias A --fingerprint SHA256:...   Trust new host key fingerprint after remote OS reinstall
  connect repair --alias A                       Reinstall public key when passwordless login fails (enter password once)
  connect remove --alias A [--revoke-remote]     Remove connection; --revoke-remote revokes remote key first
  connect adopt --alias A                        Adopt manual Host block without modifying existing lines
  backups                                        List backups created by this tool (newest first)

Manage local incoming access (accept):
  accept status                                  Show local SSH service, port, password login, allowed sources, and authorized keys
  accept stop                                    Stop local SSH service
  accept autostart --enabled true|false          Enable or disable SSH service auto-start on boot
  accept password-login --enabled true|false     Enable or disable local password login (refuses lockout with zero keys)
  accept firewall [--peer-ip IP,...]             Update firewall allowed source IPs (omit or empty for any computer on same network)
  accept port --port N                           Change local SSH port, update firewall, and restart service
  accept setup --public-key-file key.pub         Add an authorized public key and fix file permissions
  accept repair-sftp [--user U --peer-ip IP]     Check Windows SFTP and append only a missing machine Path entry
  accept revoke --fingerprint SHA256:...         Remove an authorized public key and fix file permissions

Advanced (manual public-key & target-file handoff when password login is prohibited):
  connect check | connect keygen --no-passphrase | connect agent
  accept check --peer-ip IP --user NAME
  accept setup --peer-ip IP --user NAME --public-key-file controller.pub
  accept export --peer-ip IP --user NAME --local-ip IP --alias NAME --out-file target.json
  connect trust --target-file target.json --fingerprint SHA256:FULL_FINGERPRINT
  connect setup --target-file target.json
  connect test --target-file target.json [--check-codex]  SFTP handshake (no write test)
  <connect|accept> restore --manifest <local backup manifest.json>

  --apply             Execute changes; mutating commands output PLAN rows only by default
  --key-path PATH     Initiator private key; default ~/.ssh/id_ed25519_ssh_link
  --json              Structured JSON output, SchemaVersion=2
  --lang zh|en        Output language (default zh, or SSH_EASY_LINK_LANG=zh|en)
  --report-file PATH  Write diagnostic report to a new file without overwriting
  --help / --version

Exit codes: 0=no FAIL; 1=failed; 2=plan only, not executed. Executed=false does not mean applied. Verify WARN/UNKNOWN rows.`

func HelpFor(lang Lang) string {
	if lang == LangEN {
		return HelpEN
	}
	return Help
}

var enStageDict = map[string]string{
	"参数/环境错误":     "Argument/environment error",
	"操作错误":        "Operation error",
	"保存报告":        "Save report",
	"变更计划":        "Change plan",
	"主机校验":        "Host key check",
	"SFTP 子系统":    "SFTP subsystem",
	"公钥认证":        "Public-key auth",
	"密码认证":        "Password auth",
	"公钥放置":        "Key install",
	"本机配置":        "Local config",
	"有效配置":        "Effective config",
	"专用密钥":        "SSH key",
	"主机指纹":        "Host key",
	"关闭临时密码登录":    "Disable temporary password login",
	"恢复密码登录":      "Restore password login",
	"SSH 服务":      "SSH service",
	"端口监听":        "Port listener",
	"防火墙规则":       "Firewall rule",
	"钥匙文件权限":      "Key permissions",
	"密码登录":        "Password login",
	"开机自启":        "Auto-start",
	"端口":          "Port",
	"授权钥匙":        "Authorized key",
	"提权":          "Elevation",
	"预检":          "Precheck",
	"恢复":          "Restore",
	"回滚":          "Rollback",
	"启动本机 SSH 服务": "Start local SSH service",
	"添加授权公钥":      "Add authorized key",
	"删除授权公钥":      "Remove authorized key",
	"修改本机密码登录":    "Update local password login",
	"修改本机 SSH 端口": "Update local SSH port",
	"本机身份":        "Local identity",
	"SSH 客户端":     "SSH client",
	"私钥":          "Private key",
	"私钥 ACL":      "Private key ACL",
	"用户公钥":        "User public key",
	"标准 config":   "SSH config",
	"主机信任":        "Host trust",
	"SSH 认证":      "SSH auth",
	"严格主机校验与公钥登录": "Strict host key & public-key login",
	"授权公钥与 ACL":   "Authorized key & ACL",
	"管理员权限":       "Administrator privileges",
	"IPv4 监听":     "IPv4 listener",
	"sshd 配置语法":   "sshd config syntax",
	"服务配置/公钥 ACL": "Service config / key ACL",
	"防火墙":         "Firewall",
	"端到端可达性":      "End-to-end reachability",
	"目标账号":        "Target account",
	"授权文件 ACL":    "Authorized keys ACL",
	"控制端公钥":       "Controller public key",
	"授权文件":        "Authorized keys file",
	"公钥认证策略":      "Public-key auth policy",
	"防火墙与账号策略":    "Firewall & account policy",
	"账号访问限制":      "Account access filter",
	"下一步":         "Next step",
	"目标导出":        "Target export",
	"远端密码登录检查":    "Remote password login check",
	"密码登录并写入公钥":   "Password login & key install",
	"本机信任与别名":     "Local trust & alias",
	"回退失败":        "Rollback failed",
	"文件回退":        "File rollback",
	"改名":          "Rename",
	"修改连接":        "Edit connection",
	"重新信任":        "Re-trust host key",
	"密码登录并重新放钥匙":  "Password login & key reinstall",
	"收回对方电脑上的钥匙":  "Revoke remote key",
	"删除连接":        "Remove connection",
	"接管连接":        "Adopt connection",
	"取消":          "Cancelled",
	"系统设置引导":      "System Settings guidance",
}

func TranslateStage(lang Lang, stage string) string {
	if lang != LangEN || stage == "" {
		return stage
	}
	if en, ok := enStageDict[stage]; ok {
		return en
	}
	return stage
}

var enDict = map[string]string{
	genericRemedy:               "Handle the first failing stage; see SKILL.md for troubleshooting steps. If changes already started, verify Backup and rollback status.",
	NeedAdminMessage:            "Administrator privileges required: run the same command in an elevated administrator/root terminal on this computer; automatic cross-account elevation is disabled in CLI mode.",
	revokeLastKeyLockoutMessage: "Password login is disabled; removing the last authorized key would lock out all incoming connections. Enable password login or add another key first.",
	restoreLockoutMessage:       "Restoring this backup would leave this computer with no authorized keys and password login disabled, locking out all incoming connections. Enable password login or keep at least one key first.",

	"局域网 · 推荐":       "LAN · Recommended",
	"局域网":            "LAN",
	"VPN / 虚拟网卡":     "VPN / Virtual Adapter",
	"同网络任何电脑":        "Any computer on the same network",
	"任意来源":           "any source",
	"连不上：可能关机或换了 IP": "Unreachable: target may be off or changed IP",
	"对方不认钥匙了":        "Target rejected key",
	"对方不认钥匙了。":       "Target rejected key.",
	"对方电脑的身份变了（可能重装过系统）": "Host key changed (target may have reinstalled OS)",

	"用法：ssh-easy-link <connect|accept> <action>，查看 --help。": "Usage: ssh-easy-link <connect|accept> <action>; see --help.",
	"未知 action。":     "Unknown action.",
	"未知位置参数。":        "Unexpected positional argument.",
	"参数不能包含换行或 NUL。": "Argument value cannot contain newlines or NUL.",
	"连接名不能为空。":       "Alias cannot be empty.",
	"连接名最多 63 个字。":   "Alias must be 63 characters or fewer.",
	"连接名不能以短横线开头。":   "Alias cannot start with a hyphen.",
	"连接名只能用文字、数字、下划线、短横线和点，不能有空格或 # * ? ! \" ' , 这些符号。": "Alias may only contain letters, digits, underscores, hyphens, and dots.",

	"报告文件已存在，不覆盖；请选择新文件名。":                     "Report file already exists and will not be overwritten; choose a new file path.",
	"报告父目录不存在。":                                "Parent directory for report file does not exist.",
	"仅支持 Windows x64、Linux x64 与 macOS arm64。": "Only Windows x64, Linux x64, and macOS arm64 are supported.",

	"端口范围 1–65535。":               "Port must be between 1 and 65535.",
	"需要现有私钥路径，不能是 .pub。":          "An existing private key path is required (not a .pub file).",
	"目标文件不能与手填地址/账号/端口混用。":        "Cannot combine --target-file with manual address, user, or port flags.",
	"其他实例正在修改 SSH，请等待它完成后再试。":     "Another instance is modifying SSH configuration; wait for it to finish and try again.",
	"该操作仅用于 connect 发起端。":         "This action is only valid on the connect (initiator) side.",
	"不支持的角色/操作。":                  "Unsupported role or action.",
	"目标 JSON 仅供 connect 端使用。":     "Target JSON file is only valid for connect commands.",
	"--peer-ip 必须为单一有效 IPv4。":     "--peer-ip must be a single valid IPv4 address.",
	"需要 --target-file。":           "--target-file is required.",
	"需要 --target-file 或 --alias。": "--target-file or --alias is required.",
	"推荐用户交互 ssh-keygen 创建带口令密钥。无人值守无口令方案需明确 --no-passphrase。": "Interactive ssh-keygen with a passphrase is recommended. Pass --no-passphrase explicitly for an unattended passphrase-less key.",
	"密钥已存在，不覆盖。":                                         "SSH key already exists and will not be overwritten.",
	"--local-ip 不是本机网卡地址，请核对方向。":                         "--local-ip is not a local network interface address on this computer.",
	"导出文件已存在，不覆盖。":                                       "Export file already exists and will not be overwritten.",
	"私钥旁缺少 .pub 公钥。":                                     "Missing companion .pub public key next to private key.",
	"发现同名公钥但没有私钥，请先找回密钥或换 --key-path。":                   "Found .pub public key without matching private key; restore the private key or specify another --key-path.",
	"需要 --new-alias。":                                    "Option --new-alias is required.",
	"至少要改一项：--host、--port 或 --user。":                     "Specify at least one field to update: --host, --port, or --user.",
	"--fingerprint 只在改了地址或端口时使用；只换指纹请用 connect retrust。": "--fingerprint is only valid with connect edit when changing address or port; use connect retrust to update a fingerprint.",
	"新值和现在一样，没有要改的。":                                     "Values are unchanged; nothing to update.",
	"指纹格式应为 SHA256: 加 43 个字符。":                           "Fingerprint must match SHA256: followed by 43 base64 characters.",
	"无效的公钥指纹。":                                           "Invalid public key fingerprint.",
	"找不到这把授权钥匙。":                                         "Authorized key not found.",
	"请输入有效的 IPv4 地址（逗号分隔）。":                              "Enter valid IPv4 addresses (comma-separated).",
	"请输入有效的 IPv4 地址。":                                    "Enter a valid IPv4 address.",
	"请输入有效的 OpenSSH 公钥（一整行）。":                            "Enter a valid single-line OpenSSH public key.",
	"运行 connect list 查看已有连接。":                            "Run connect list to inspect saved connections.",
	"规则名不受本工具管理。":                                        "Firewall rule name is not managed by this tool.",
	"只恢复当前操作员的本工具备份 manifest。":                           "Only backup manifests created by this tool for the current operator can be restored.",
	"备份包含非受管路径，拒绝恢复。":                                    "Backup contains unmanaged file paths; refusing to restore.",
	"备份含未知规则。":                                           "Backup contains unrecognized firewall rules.",
	"备份版本、所属电脑或操作员不匹配。":                                  "Backup version, computer, or operator SID does not match this system.",
	unsupportedSFTP: "A trusted Windows OpenSSH service is required.",
	unsafeSFTP:      "Cannot verify the default SFTP configuration. Check Subsystem sftp, ForceCommand and account matching rules.",
	unsafePath:      "Cannot safely append to the machine Path. Check permissions, conflicting binaries, variables and length.",
	stalePath:       "The machine Path or OpenSSH directory differs from the backup. Refusing to overwrite it.",
	failedPath:      "Machine Path update or verification failed. Preview again and check the backup.",
	pathPlan:        "The machine Path lacks the OpenSSH service directory. Back up Path and append the OpenSSH service directory.",
	pathRestore:     "Back up the current machine Path and undo the recorded OpenSSH directory change.",
	pathDone:        "Machine Path verified. No service was restarted. Run connect test in a new session. The handshake does not verify write access.",
	readonlySFTP:    "SFTP is read-only because of -R.",
	"系统 Path":       "Machine Path",
	presentSFTP:     "The machine Path already contains the service directory. SFTP availability is unverified. Run connect test on the client.",
	"请同时提供有效的 --user 和 --peer-ip。":  "Supply both a valid --user and --peer-ip.",
	"请使用 accept restore 恢复系统 Path。": "Use accept restore for the machine Path.",
	"备份条目无效。":                       "Invalid backup manifest entry.",
	"备份路径必须为绝对路径。":                  "Backup file paths must be absolute.",
	"备份不完整或字节校验失败。":                 "Backup is incomplete or SHA256 verification failed.",
	"备份缺少 ACL。":                     "Backup entry is missing ACL metadata.",
	"备份 ACL 无法解析。":                  "Backup ACL metadata could not be parsed.",
	"备份包含重复路径。":                     "Backup manifest contains duplicate file paths.",
	"旧版 v1 备份只能查看，不支持自动恢复。":         "Legacy v1 backups are view-only and cannot be restored automatically.",
	"找不到这份备份。":                      "Backup not found.",

	"连接被拒绝（端口没开）。":           "Connection refused (port closed).",
	"主机不可达。":                 "No route to host.",
	"网络不可达。":                 "Network is unreachable.",
	"连接被重置。":                 "Connection reset by peer.",
	"TCP 已连通；尚未证明 SSH 认证成功。": "TCP connected; SSH authentication not verified yet.",
	"已取消。":                   "Cancelled.",
	"TCP 超时。":                "TCP timed out.",
	"TCP 超时":                 "TCP timeout",

	"只接受完整单行 .pub 公钥，不能是私钥或多行。": "Expected a single-line OpenSSH .pub public key (not a private key or multi-line input).",
	"不支持或无效的公钥格式。":              "Unsupported or invalid OpenSSH public key format.",
	"公钥过短。":                     "Public key payload is too short.",
	"公钥类型与内容不一致。":               "Public key algorithm prefix does not match encoded key blob.",
	"OpenSSH 指纹不一致。":            "OpenSSH key fingerprint mismatch.",
	"该主机已有 CA/撤销策略，需人工核实。":      "Host has @cert-authority or @revoked markers in known_hosts; verify manually.",
	"已有主机指纹冲突；不自动删除或覆盖，请在目标本机确认是否重装/换机/IP复用。": "Existing host key fingerprint conflicts with known_hosts; refusing to overwrite automatically. Verify whether the target reinstalled OS or changed IP.",

	"目标必须为单一有效 IPv4。": "Target host must be a single valid IPv4 address.",
	"目标用户名包含不支持字符。":   "Target username contains unsupported characters.",
	"目标文件过大。":         "Target file exceeds maximum size.",
	"目标文件格式不支持。":      "Unsupported target file format or version.",
	"主机密钥数量异常。":       "Invalid number of host keys in target file.",
	"目标文件公钥/指纹不一致。":   "Host key and fingerprint in target file do not match.",
	"私钥路径含非法字符。":      "Private key path contains invalid characters.",
	"重复受管区块。":         "Duplicate managed block in ~/.ssh/config.",
	"别名已由其他配置管理；换唯一别名或人工合并，不覆盖。":                            "Alias is already defined in ~/.ssh/config; choose a unique alias or adopt/merge manually.",
	"ssh -G 实际地址/账号/端口与目标不同；先核对 config/Include/Match。":      "Effective ssh -G address, user, or port differs from target; check Include/Match rules in ~/.ssh/config.",
	"ssh -G 实际地址/端口与预期不同；先核对 config/Include/Match。":         "Effective ssh -G address or port differs from expected values; check Include/Match rules in ~/.ssh/config.",
	"ssh -G 实际地址/账号/端口与受管区块不同；先核对 config 里的 Include/Match。": "Effective ssh -G address, user, or port differs from managed block; check Include/Match rules in ~/.ssh/config.",

	"所有者不符合预期":         "Unexpected file owner",
	"无法解析 POSIX 权限描述。": "Cannot parse POSIX permission descriptor.",
	"互斥锁文件不是普通文件。":     "Mutation lock path is not a regular file.",
	"密码不能为空。":          "Password cannot be empty.",
	"本机状态自检失败。":        "Local SSH self-check failed.",

	"无法解析 sshd ImagePath。":           "Cannot parse sshd service ImagePath.",
	"sshd 自定义配置必须是绝对路径。":             "Custom sshd_config path must be absolute.",
	"未发现 sshd。":                      "sshd service not found.",
	"自动配置仅支持本地 Windows 账号。":          "Automatic setup supports local Windows accounts only.",
	"本地用户名不支持。":                      "Unsupported local username.",
	"目标账号已禁用。":                       "Target local account is disabled.",
	"普通账号无真实 profile；请先在本机用该账号登录一次。": "Standard user account has no local profile directory yet; sign in locally once first.",
	"sshd 状态转换超时。":                   "Timed out waiting for sshd service state transition.",
	"已有独立版 sshd 但没有服务；先用对应安装包注册服务，避免叠装。":   "Standalone sshd binary found without a registered Windows service; register it via its installer instead of overlapping installs.",
	"Windows 功能安装需要重启，请重启后重跑；文件回退不会卸载该功能。": "Windows OpenSSH feature installation requires a reboot; restart and re-run (file rollback does not uninstall Windows features).",

	"用 ssh -G 复核生效配置":                          "Verify effective configuration with ssh -G",
	"用公钥免密复测；对方临时开启的密码登录自动关回":                  "Re-verify passwordless login with public key; disable temporary remote password login",
	"本机 ~/.ssh/config 与 ~/.ssh/known_hosts 不改": "Leave local ~/.ssh/config and ~/.ssh/known_hosts unchanged",
	"停止本机 SSH 服务（sshd）":                        "Stop local SSH service (sshd)",
	"停止本机 SSH 服务":                              "Stop local SSH service",
	"将 SSH 服务设为开机自动启动":                         "Set SSH service to start automatically on boot",
	"将 SSH 服务改为手动启动（重启后不自动开启）":                 "Set SSH service to manual start (do not start on boot)",
	"重启 SSH 服务并自检":                             "Restart SSH service and run self-check",
	"重启 SSH 服务":                                "Restart SSH service",
	"重启 SSH 并自检（已配对设备需同步改端口）":                  "Restart SSH and run self-check (paired devices must update port too)",
	"重启 SSH 服务（已配对设备需同步改端口）":                   "Restart SSH service (paired devices must update port too)",
	"注释掉不属于本机网卡的 ListenAddress（克隆镜像或换 IP 后常见，否则 sshd 起不来）": "Comment out stale ListenAddress directives not matching local NICs (prevents sshd startup failure after cloning or IP change)",
	"保留密码登录，供发起端用账号密码首次连接；原本禁用时临时开启，connect link 成功后自动关回":  "Allow password login for initial pairing (temporarily enabled if disabled, then automatically restored after connect link)",
	"改 sshd_config 前先备份并做语法校验，失败自动回退":                      "Back up sshd_config and validate syntax before applying, rolling back automatically on failure",
	"改之前备份 ~/.ssh/config 与它的 ACL":                          "Back up ~/.ssh/config and its ACL before modifying",
	"校验配置后重启 sshd，并复核真正的 sshd 进程在监听":                       "Validate config, restart sshd, and verify the active sshd PID is listening",
	"改之前备份 sshd_config 与授权文件":                              "Back up sshd_config and authorized keys file before modifying",
	"私钥留在本机，只允许你自己、管理员组和 SYSTEM 访问":                        "Keep private key on this machine with access restricted to current user, Administrators, and SYSTEM",
	"把 ssh-agent 服务设为自动启动并启动它":                             "Configure ssh-agent service for automatic startup and start it",
	"之后由你在同一个 Windows 账号的终端里运行 ssh-add 加载私钥；口令不交给本工具":      "Run ssh-add in your own terminal under the same Windows account to load passphrased keys; never pass passphrases to this tool",
	"恢复前先把当前文件另存一份备份":                                      "Back up current files before restoring",
	"只恢复文件，不卸载系统组件、不回退服务启动类型，不等于系统完整回滚":                    "Restores tracked files and newly created firewall rules only (does not uninstall OS features or revert service startup mode)",

	"目前没有免密钥匙，关闭密码登录后任何电脑都无法连入本机。请先添加至少一把钥匙。": "Disabling password login with zero authorized keys would lock out all incoming connections. Add at least one public key first.",
	"SSH 服务已开启":                "SSH service started",
	"SSH 服务已停止":                "SSH service stopped",
	"已关闭开机自动启动":                "Disabled automatic startup on boot",
	"已设为开机自动启动":                "Enabled automatic startup on boot",
	"关闭本机密码登录":                 "Disabled local password login",
	"开启本机密码登录":                 "Enabled local password login",
	"已关闭本机密码登录":                "Disabled local password login",
	"已开启本机密码登录":                "Enabled local password login",
	"修改本机默认终端":                 "Changed default local terminal",
	"未安装 OpenSSH Server":       "OpenSSH Server is not installed",
	"未安装 OpenSSH Server（sshd）": "OpenSSH Server (sshd) is not installed",
	"sshd 未运行":                 "sshd is not running",
	"sshd · 自动启动":              "sshd · Auto-start",
	"sshd · 手动启动":              "sshd · Manual start",
	"未启用 ufw / firewalld":      "ufw / firewalld not active",
	"未检测到活动中的 ufw 或 firewalld，无需额外放行规则": "No active ufw or firewalld detected; no firewall rule changes required",
	"远程登录已开启（系统设置托管）":                   "Remote Login enabled (managed by System Settings)",
	"远程登录未开启（请在系统设置 → 共享中打开）":           "Remote Login disabled (enable in System Settings -> Sharing)",
	"由 macOS 系统设置托管":                    "Managed by macOS System Settings",
	"macOS 不允许第三方程序直接修改远程登录或系统服务设置，请打开「系统设置 → 通用 → 共享 → 远程登录」手动操作。":                        "macOS does not allow third-party tools to modify Remote Login directly; open System Settings -> General -> Sharing -> Remote Login.",
	"打开「系统设置 → 通用 → 共享 → 远程登录」":                                                            "Open System Settings -> General -> Sharing -> Remote Login",
	"accept export 仅适用于 Windows 被连接端。":                                                     "accept export is only supported on Windows targets.",
	"Linux 上 accept setup 仅支持管理当前账号的授权钥匙（--public-key-file），不支持 --peer-ip / --user 跨账号配置。": "On Linux, accept setup only manages authorized keys for the current user (--public-key-file); --peer-ip / --user cross-account setup is unsupported.",
	"未检测到本机 OpenSSH 服务（sshd / ssh），请先使用发行版包管理器安装 openssh-server。":                          "Local OpenSSH server (sshd / ssh) not found; install openssh-server with your distribution package manager first.",
	"未检测到本机 OpenSSH 服务。": "Local OpenSSH service not found.",
	"connect agent 仅用于管理 Windows ssh-agent 系统服务；在 Linux 请直接在终端运行 ssh-add。": "connect agent only manages the Windows ssh-agent service; on Linux, run ssh-add directly in your terminal.",
	"connect agent 仅用于管理 Windows ssh-agent 系统服务；在 macOS 请直接在终端运行 ssh-add。": "connect agent only manages the Windows ssh-agent service; on macOS, run ssh-add directly in your terminal.",

	"你取消了管理员确认，什么都没有改。":                               "Administrator confirmation was cancelled. No changes were made.",
	"找不到可用的提权工具（pkexec 或 sudo），请在终端使用 root 权限执行相同命令。": "No elevation tool (pkexec or sudo) found; run the command as root in a terminal.",
	"无法自动完成管理员提权，请在终端使用 sudo 执行相同命令。":                 "Could not elevate automatically; run the command with sudo in a terminal.",
	"图形提权代理不可用或提权失败，请在终端使用 sudo 执行相同命令。":              "Graphical elevation agent unavailable or failed; run the command with sudo in a terminal.",
	"当前无免密 sudo 权限，请在终端使用 sudo 执行相同命令。":               "Passwordless sudo is not configured; run the command with sudo in a terminal.",

	"尚无专用私钥。": "Dedicated private key does not exist yet.",
	"选择已有 --key-path 或用户交互运行 ssh-keygen。":        "Pass an existing --key-path or run ssh-keygen interactively.",
	"先备份，再修复私钥所有者和 ACL，不要传出私钥。":                  "Back up first, then fix private key owner and ACL; never export the private key.",
	"服务已注册；使用 ssh-add -l 检查实际加载身份。服务存在不证明已加载密钥。": "Service is registered; run ssh-add -l to verify loaded identities.",
	"服务未安装；直接无口令密钥不依赖 agent。":                    "Service is not installed; direct passphrase-less keys do not require ssh-agent.",
	"已生成无口令 Ed25519 密钥并复核私钥 ACL；私钥不导出。":          "Generated passphrase-less Ed25519 key and verified private key ACL; private key stays local.",
	"已生成无口令 Ed25519 密钥并限制私钥 ACL；私钥不导出。":          "Generated passphrase-less Ed25519 key and restricted private key ACL; private key stays local.",
	"自动启动已配置；请回到实际发起用户的交互终端运行 ssh-add，工具不接受口令。":  "Auto-start configured; run ssh-add in the initiating user's terminal (this tool never accepts key passphrases).",
	"指纹必须唯一匹配目标文件中的一把主机公钥；请在目标本机核对完整 SHA256 指纹。": "Fingerprint must uniquely match a host public key in the target file; verify the full SHA256 fingerprint on the target.",
	"先查目标网卡地址、实际服务监听、睡眠/VPN/防火墙/网络隔离。":           "Check target NIC IP, sshd listener, sleep state, VPN, firewall, and network isolation.",
	"TCP 未通过，不尝试认证。":                             "TCP failed; authentication skipped.",
	"TCP 未通过，不尝试登录。":                             "TCP failed; login skipped.",
	"先查主机指纹，再查账号、公钥路径/ACL、密钥助手与服务日志。":            "Check host key fingerprint first, then account, authorized_keys path/ACL, ssh-agent, and sshd logs.",
	"已通过严格主机校验，并使用公钥完成非交互登录。":                    "Verified strict host key check and non-interactive public-key login.",
	"确认目标电脑名与导出连接文件一致。":                          "Verify target computer name matches the exported target file.",
	"SSH 已通过，检查远端登录用户安装和非交互 PATH。":               "SSH login succeeded; check codex installation and non-interactive PATH for the remote user.",
	"可读取受保护配置。":                                  "Protected sshd configuration is readable.",
	"只读检查；受保护信息 UNKNOWN，配置需管理员。":                 "Read-only check; protected settings are UNKNOWN without administrator privileges.",
	"未安装服务。": "sshd service is not installed.",
	"目标端管理员运行 accept setup 的计划与配置。":   "Run accept setup as administrator on the target computer.",
	"需要管理员读取受保护配置，不能据此判断密钥缺失。":        "Administrator privileges are required to read protected config; cannot determine whether keys are missing.",
	"本机监听/规则不是 A→B 的连通证据，需在发起端 test。": "Local listener and firewall checks do not prove end-to-end reachability; run connect test from the initiator.",
	"复核通过。":         "Verified.",
	"尚不存在。":         "File does not exist yet.",
	"有效配置没有启用公钥认证。": "Effective sshd configuration does not enable PubkeyAuthentication.",
	"检测到强制命令策略，可能无法运行通用命令。":                              "ForceCommand policy detected; general remote commands may be restricted.",
	"安装后未发现 sshd。":                                       "sshd service was not found after installation.",
	"Match/Include 公钥认证或 ForceCommand 策略阻止自动配置；保留策略并停止。": "Match/Include PubkeyAuthentication or ForceCommand policy prevents automatic setup; preserving existing config and stopping.",
	"新增专用规则仅允许指定 PeerIp；旧宽泛规则/组织策略保持原样，不代表已限制全部来源。最终需发起端认证验证。": "Added rule allowing the specified PeerIp; existing broader firewall rules or group policies were preserved.",
	"重启后未发现实际 sshd PID 对外监听预期 IPv4 端口。":                        "Active sshd PID is not listening on the expected IPv4 port after restart.",
	"未读取到有效主机公钥。": "Could not read any valid host public keys.",
	"已注释不属于本机网卡的监听地址（常见于克隆镜像或换 IP），否则 sshd 无法启动。":                                         "Commented out ListenAddress entries not matching local NICs so sshd can start.",
	"Match/Include 策略关闭了公钥认证；保留策略并停止。":                                                    "Match/Include policy disables PubkeyAuthentication; preserving existing config and stopping.",
	"确认待登录的 Windows 账号在允许范围内。":                                                            "Confirm the target Windows login account is permitted by AllowUsers/AllowGroups.",
	"服务、监听或公钥策略不满足导出条件；先完成本机配置。":                                                          "Service state, listener, or PubkeyAuthentication policy is not ready for export; complete local setup first.",
	"已导出主机公钥与单个目标参数；在发起端从可信渠道核对指纹。":                                                       "Exported host public keys and target connection parameters; verify the fingerprint out-of-band on the initiator.",
	"请先在目标电脑管理员终端运行 ssh-easy-link accept serve --apply 临时开启密码登录；若组织严禁密码登录，请改用公钥交接流程。":     "Run ssh-easy-link accept serve --apply in an administrator terminal on the target to temporarily enable password login, or use the manual public-key handoff flow.",
	"等待输入密码超时，本次连接已自动中止（尚未验证密码）。":                                                         "Timed out waiting for password input; connection aborted before password verification.",
	"重新运行同一条命令，再输入一次目标电脑的登录密码即可。":                                                         "Re-run the same command and enter the target computer's login password.",
	"重新运行同一条命令，再输入一次目标电脑的 Windows 登录密码即可。":                                                "Re-run the same command and enter the target computer's Windows login password.",
	`确认目标账号具有修改其授权公钥文件的权限，并查看目标机 C:\ProgramData\ssh\sshd_config 的 AuthorizedKeysFile 配置。`: `Verify the target account can modify its authorized_keys file and check AuthorizedKeysFile in C:\ProgramData\ssh\sshd_config on the target.`,
	"先在目标电脑用管理员运行 ssh-easy-link accept serve --apply 启动 SSH 服务，再核对 IP 与网络。":               "Run ssh-easy-link accept serve --apply as administrator on the target to start SSH, then verify IP and network connectivity.",
	"要防中间人，在目标电脑核对该指纹，或下次带 --fingerprint。":                                                "To prevent MITM attacks, verify this fingerprint on the target computer or pass --fingerprint.",
	"要防中间人，在对方电脑核对该指纹。":                                                                   "To prevent MITM attacks, verify this fingerprint on the target computer.",
	"目标账号不是管理员，无法检查或关闭 accept serve 临时开启的密码登录。":                                           "Target account is not an administrator; cannot inspect or disable temporary password login enabled by accept serve.",
	"在目标电脑管理员终端删除 sshd_config 顶部 ssh-link temp-password 两行并重启 sshd。":                      "In an administrator terminal on the target, remove the ssh-link temp-password lines at the top of sshd_config and restart sshd.",
	"公钥登录未通过，暂时保留密码登录以便排查。":                                                               "Public-key login did not pass; keeping password login enabled temporarily for troubleshooting.",
	"修复后重跑 connect link。":                          "Fix the issue and re-run connect link.",
	"sshd 已重启，只接受公钥，公钥登录复测通过。":                     "sshd restarted in key-only mode and public-key login re-verification passed.",
	"在目标电脑查看 OpenSSH/Operational 日志与 sshd_config。": "Check OpenSSH/Operational event logs and sshd_config on the target computer.",
	"30 秒内未确认 sshd 已停止提供密码登录。":                     "Could not confirm within 30s that sshd stopped advertising password authentication.",
	"检查备份 manifest 和实际服务/规则，不要假定已恢复。":              "Inspect the backup manifest and live service/firewall state; do not assume rollback succeeded.",
	"已恢复记录文件/ACL及新增规则；系统功能/启动类型不自动回退，新目录可能保留。":     "Rolled back tracked files, ACLs, and newly created firewall rules (OS features, startup mode, and newly created directories are not reverted).",
	"文件/ACL及该次新增规则已恢复；恢复前状态已另存。未卸载功能或恢复启动类型。":      "Restored tracked files, ACLs, and newly created firewall rules (previous state backed up; OS features and service startup mode unchanged).",

	"检查 ~/.ssh/config 的语法。":                 "Check ~/.ssh/config syntax.",
	"确认对方电脑开机、IP 没变。":                       "Verify the target computer is powered on and its IP address has not changed.",
	"确认对方电脑开机、IP 没变，并已运行 accept serve。":     "Verify the target computer is on, its IP is unchanged, and accept serve has been run.",
	"对方电脑的身份（主机指纹）和记下的不一样：可能重装过系统，也可能有人冒充。": "Host key fingerprint does not match recorded key: OS may have been reinstalled, or possible impersonation.",
	"主机校验未通过，不发送钥匙。":                        "Host key check failed; key not sent.",
	"端口通但 SSH 握手失败；确认对方运行的是 SSH 服务。":        "TCP port is open but SSH handshake failed; verify an SSH server is running on that port.",
	"握手未完成。": "SSH handshake incomplete.",
	"对方电脑的主机指纹与 known_hosts 记录一致。":          "Host key fingerprint matches known_hosts.",
	"检查 IdentityFile 和对方的 authorized_keys。": "Check local IdentityFile and remote authorized_keys.",
	"已用钥匙免密登录（BatchMode，不会弹密码）。":            "Logged in passwordlessly with key (BatchMode).",
	"SFTP v3 握手成功，未测试写入权限。":                 "SFTP v3 handshake succeeded. Write access was not tested.",
	"请检查对方 sshd 的 Subsystem sftp 配置、服务程序路径和日志。若对方使用 Windows，请在对方电脑运行 accept repair-sftp --json 预览。": "Check the remote sshd Subsystem sftp setting, server executable path and logs. On a Windows server, preview with accept repair-sftp --json.",
	"无法启动 SSH 子进程。":                                 "Could not start the SSH process.",
	"SFTP 握手或退出超时。":                                 "SFTP handshake or shutdown timed out.",
	"SSH 子进程异常退出，SFTP 检查失败。":                        "The SSH process exited abnormally. SFTP check failed.",
	"未收到有效的 SFTP v3 VERSION 帧。":                     "No valid SFTP v3 VERSION packet received.",
	"公钥登录已通过，但读取对方电脑名失败。":                           "Public-key login succeeded, but reading remote hostname failed.",
	"确认新地址和端口；读不到主机指纹就不改配置。":                        "Verify the new address and port; configuration is left unchanged when the host key cannot be read.",
	"对方电脑开机并能连上后再重新信任。":                             "Power on the target computer and ensure it is reachable before re-trusting.",
	"在对方电脑上重新核对指纹；不一致可能是连错了电脑或有人冒充。":                "Re-verify the fingerprint on the target computer; a mismatch may indicate the wrong host or impersonation.",
	"本机配置照常删除；需要时到对方电脑手动删掉 authorized_keys 里的这把公钥。": "Local configuration will still be removed; remove this public key from remote authorized_keys manually if needed.",
	"钥匙未收回：对方电脑已关闭密码登录且仅剩这一把授权钥匙，为避免锁死对方电脑已保留该公钥。":  "Remote key not revoked: password login is disabled on target and this is its last authorized key; kept key to prevent remote lockout.",
	"如需彻底移除该钥匙，请先在对方电脑开启密码登录或添加其他授权钥匙。":             "To revoke this key remotely, enable password login or add another authorized key on the target first.",
	"对方电脑上本来就没有本机公钥。":                               "This computer's public key was already absent on the target.",

	"对方电脑的身份指纹与本机记录不一致，请先核对新指纹。":            "Target host key fingerprint differs from local record. Verify the new key first.",
	"密码不对，或者账号不存在。":                         "Incorrect password, or username does not exist.",
	"未收到对方电脑的安装确认，无法确认公钥是否已授权、临时密码登录是否已关闭。": "Did not receive confirmation from target; cannot verify key authorization or password login status.",
	"请在对方电脑检查授权公钥和密码登录设置，再重新连接。":            "Check authorized_keys and password authentication settings on the target computer, then retry.",
	"无法完成登录，密码未发送。":                         "Could not complete login; password was not sent.",
	"请检查对方电脑的 SSH 登录设置。":                    "Check SSH login settings on the target computer.",
	"写入远端公钥或权限失败。":                          "Failed to write remote public key or fix permissions.",
	"对方原有登录策略已保持不变":                         "Original login settings on target preserved",
	"目标账号不是管理员，未能自动关闭临时密码登录。":               "Target account is not an administrator; could not disable temporary password login automatically.",
	"未能确认远端临时密码登录已关闭。":                      "Could not confirm remote temporary password login was disabled.",
	"sshd 已重启": "sshd restarted",
	"恢复后未通过验证。请在对方电脑上确认临时密码登录已关闭，并核对登录账号。": "Post-restore verification did not complete; check password login settings and account on target.",
	"已取消本次配对。":     "Pairing cancelled.",
	"已恢复对方电脑上的设置。": "Rolled back remote computer settings.",
	"未能完整回滚对方电脑上的设置，请在对方电脑检查授权公钥与 sshd_config。": "Could not fully roll back remote settings; check authorized_keys and sshd_config on target.",
	"已写入公钥并修复权限":                  "Installed public key and fixed permissions",
	"已重新放入公钥并修复权限":                "Reinstalled public key and fixed permissions",
	"已恢复对方 sshd_config 并重启 sshd。": "Restored remote sshd_config and restarted sshd.",
	"已恢复本机与对方电脑的设置。":              "Rolled back local and remote settings.",
	"已回退本机配置，但未能完整回滚对方电脑上的设置。":    "Rolled back local configuration, but could not fully roll back remote settings.",

	"icacls 设置授权文件权限失败": "icacls failed to set authorized_keys permissions",
	"同名规则与预期不同，拒绝覆盖。":   "Existing firewall rule with the same name differs from expected settings; refusing to overwrite.",
	"未知防火墙操作。":          "Unknown firewall operation.",
	"启动本机 SSH 服务":       "Started local SSH service",
	"添加授权公钥":            "Added authorized public key",
	"修改本机密码登录":          "Updated local password login",
	"修改本机 SSH 端口":       "Changed local SSH port",
	"删除授权公钥":            "Removed authorized public key",
	"改名":                "Renamed connection",
	"修改连接":              "Updated connection",
	"重新信任":              "Trusted new host key",
	"删除连接":              "Removed connection",
	"接管连接":              "Adopted manual connection",
	"单目标客户端配置":          "Saved single-target client config",
	"核对单台主机信任":          "Trusted verified host key",
	"本机 SSH 服务与单个控制端公钥": "Configured local SSH service and controller key",
	"账号密码一键打通":          "Paired connection with password",
	"恢复之前的现状":           "Restored previous backup",
	"首次信任并显示指纹":         "trust on first use and show fingerprint",
}

var enOperationDict = map[string]string{
	"防火墙操作":             "Firewall operation",
	"sshd 启动类型":         "Configure sshd start type",
	"生成密钥":              "Generate SSH key",
	"agent 启动类型":        "Configure ssh-agent start type",
	"启动 agent":          "Start ssh-agent",
	"sshd 有效配置":         "Read effective sshd config",
	"候选 sshd 配置校验":      "Validate candidate sshd_config",
	"读取有效主机密钥路径":        "Read effective host key paths",
	"OpenSSH 公钥校验":      "Validate OpenSSH public key",
	"查询 known_hosts":    "Query known_hosts",
	"启动 sshd":           "Start sshd",
	"停止 sshd":           "Stop sshd",
	"OpenSSH Server 安装": "Install OpenSSH Server",
	"已恢复文件，但 sshd 配置校验失败": "Files restored, but sshd config validation failed",
	"ufw 放行端口":       "Allow port in ufw",
	"firewalld 放行端口": "Allow port in firewalld",
	"firewalld 重载":   "Reload firewalld",
	"请求管理员权限":        "Request administrator privileges",
	"创建取消事件":         "Create cancel event",
	"替换文件":           "Replace file",
	"读取令牌用户":         "Read token user",
	"读取文件权限":         "Read file permissions",
	"解析权限描述":         "Parse security descriptor",
	"写入文件权限":         "Write file permissions",
	"解析 SID":         "Parse SID",
	"查找账号":           "Look up account",
	"创建互斥锁":          "Create mutex",
	"打开服务管理器":        "Open service manager",
	"打开服务":           "Open service",
	"查询服务状态":         "Query service status",
	"读取 TCP 监听表":     "Read TCP listener table",
	"读取本地账号":         "Read local user account",
	"读取本地组":          "Read local user groups",
}

func translateOperationName(op string) (string, bool) {
	if en, ok := enOperationDict[op]; ok {
		return en, true
	}
	for _, prefix := range []struct{ zh, en string }{
		{"重启 ", "Restart "},
		{"停止 ", "Stop "},
		{"ufw 放行来源 ", "Allow source in ufw: "},
		{"firewalld 放行来源 ", "Allow source in firewalld: "},
	} {
		if rest, ok := strings.CutPrefix(op, prefix.zh); ok {
			return prefix.en + rest, true
		}
	}
	if rest, ok := strings.CutPrefix(op, "配置 "); ok {
		if unit, ok2 := strings.CutSuffix(rest, " 开机自启"); ok2 {
			return "Configure " + unit + " auto-start", true
		}
	}
	return "", false
}

func translateEditChangesEN(raw string) string {
	parts := strings.Split(raw, "，")
	out := make([]string, 0, len(parts))
	for _, part := range parts {
		if m := editAddrRe.FindStringSubmatch(part); m != nil {
			out = append(out, fmt.Sprintf("address %s -> %s", m[1], m[2]))
			continue
		}
		if m := editPortRe.FindStringSubmatch(part); m != nil {
			out = append(out, fmt.Sprintf("port %s -> %s", m[1], m[2]))
			continue
		}
		if m := editUserRe.FindStringSubmatch(part); m != nil {
			prev := m[1]
			if prev == "（无）" {
				prev = "(none)"
			}
			out = append(out, fmt.Sprintf("user %s -> %s", prev, m[2]))
			continue
		}
		out = append(out, TranslateText(LangEN, part))
	}
	return strings.Join(out, ", ")
}

func translateTrustTextEN(raw string) string {
	if raw == "首次信任并显示指纹" {
		return "trust on first use and show fingerprint"
	}
	if rest, ok := strings.CutPrefix(raw, "须匹配 "); ok {
		return "must match " + rest
	}
	return TranslateText(LangEN, raw)
}

type enPatternRule struct {
	re *regexp.Regexp
	fn func([]string) string
}

var (
	editAddrRe = regexp.MustCompile(`^地址 (.+) → (.+)$`)
	editPortRe = regexp.MustCompile(`^端口 (\d+) → (\d+)$`)
	editUserRe = regexp.MustCompile(`^账号 (.+) → (.+)$`)
	enPatterns []enPatternRule
)

func init() {
	enPatterns = []enPatternRule{
		{regexp.MustCompile(`^需要 --([a-z0-9-]+) true\|false。$`), func(m []string) string {
			return fmt.Sprintf("Option --%s requires true or false.", m[1])
		}},
		{regexp.MustCompile(`^需要 --([a-z0-9-]+)。$`), func(m []string) string {
			return fmt.Sprintf("Option --%s is required.", m[1])
		}},
		{regexp.MustCompile(`^重复选项 --([a-z0-9-]+)。$`), func(m []string) string {
			return fmt.Sprintf("Duplicate option --%s.", m[1])
		}},
		{regexp.MustCompile(`^未知选项或缺值：--([^\s。]+)。$`), func(m []string) string {
			return fmt.Sprintf("Unknown option or missing value: --%s.", m[1])
		}},
		{regexp.MustCompile(`^([a-z-]+) 仅在 accept 被连接端运行。$`), func(m []string) string {
			return fmt.Sprintf("%s is only valid on the accept (target) side.", m[1])
		}},
		{regexp.MustCompile(`^([a-z -]+) 不接受 --([a-z0-9-]+)。$`), func(m []string) string {
			return fmt.Sprintf("%s does not accept --%s.", m[1], m[2])
		}},
		{regexp.MustCompile(`^没有这个别名：(.+)。$`), func(m []string) string {
			return fmt.Sprintf("No such alias: %s.", m[1])
		}},
		{regexp.MustCompile(`^「(.+)」是你自己手写的连接，先交给本程序管理。$`), func(m []string) string {
			return fmt.Sprintf("%q is a manual SSH config entry; adopt it first.", m[1])
		}},
		{regexp.MustCompile(`^「(.+)」不是本程序管理的连接。$`), func(m []string) string {
			return fmt.Sprintf("%q is not managed by this tool.", m[1])
		}},
		{regexp.MustCompile(`^先运行 connect adopt --alias (.+) --apply。$`), func(m []string) string {
			return fmt.Sprintf("Run connect adopt --alias %s --apply first.", m[1])
		}},
		{regexp.MustCompile(`^名字「(.+)」已经被别的连接用了，换一个。$`), func(m []string) string {
			return fmt.Sprintf("Alias %q is already used by another connection; choose another.", m[1])
		}},
		{regexp.MustCompile(`^名字「(.+)」已被占用，换一个。$`), func(m []string) string {
			return fmt.Sprintf("Alias %q is already in use; choose another.", m[1])
		}},
		{regexp.MustCompile(`^「(.+)」没有写账号（User），无法重新配对。$`), func(m []string) string {
			return fmt.Sprintf("%q has no User configured and cannot be repaired.", m[1])
		}},
		{regexp.MustCompile(`^~\/\.ssh\/known_hosts 里没有 (.+) 的主机指纹，不能放心地输密码。$`), func(m []string) string {
			return fmt.Sprintf("No host key fingerprint for %s in ~/.ssh/known_hosts; refusing to prompt for a password.", m[1])
		}},
		{regexp.MustCompile(`^先在对方电脑核对指纹，再运行 connect retrust --alias (.+) --fingerprint <指纹> --apply。$`), func(m []string) string {
			return fmt.Sprintf("Verify the fingerprint on the target computer first, then run connect retrust --alias %s --fingerprint <SHA256:...> --apply.", m[1])
		}},
		{regexp.MustCompile(`^在对方电脑核对指纹后运行 connect retrust --alias (.+) --fingerprint <指纹> --apply。$`), func(m []string) string {
			return fmt.Sprintf("Verify the fingerprint on the target computer, then run connect retrust --alias %s --fingerprint <SHA256:...> --apply.", m[1])
		}},
		{regexp.MustCompile(`^运行 connect repair --alias (.+) --apply 重新放一次钥匙。$`), func(m []string) string {
			return fmt.Sprintf("Run connect repair --alias %s --apply to reinstall your public key.", m[1])
		}},
		{regexp.MustCompile(`^「(.+)」已经由本程序管理。$`), func(m []string) string {
			return fmt.Sprintf("%q is already managed by this tool.", m[1])
		}},
		{regexp.MustCompile(`^「(.+)」写在 Include 引入的文件 (.+) 里，只读，不接管。$`), func(m []string) string {
			return fmt.Sprintf("%q is defined in Included file %s (read-only) and cannot be adopted.", m[1], m[2])
		}},
		{regexp.MustCompile(`^在 ~\/\.ssh\/config 里找不到可接管的「(.+)」。$`), func(m []string) string {
			return fmt.Sprintf("Cannot find an adoptable Host %q in ~/.ssh/config.", m[1])
		}},
		{regexp.MustCompile(`^「(.+)」和其他名字写在同一行 Host 里（(.+)），先手动拆成单独的一段再接管。$`), func(m []string) string {
			return fmt.Sprintf("%q shares a multi-pattern Host line (%s); split it into its own Host block before adopting.", m[1], m[2])
		}},

		{regexp.MustCompile(`^~\/\.ssh\/config：受管区块 (.+) 改名为 (.+)$`), func(m []string) string {
			return fmt.Sprintf("~/.ssh/config: rename managed block %s to %s", m[1], m[2])
		}},
		{regexp.MustCompile(`^~\/\.ssh\/config：受管区块 (.+) 的(.+)$`), func(m []string) string {
			return fmt.Sprintf("~/.ssh/config: update %s (%s)", m[1], translateEditChangesEN(m[2]))
		}},
		{regexp.MustCompile(`^读取 (.+) 的主机指纹（(.+)），写入 ~\/\.ssh\/known_hosts$`), func(m []string) string {
			return fmt.Sprintf("Read host key of %s (%s) and write to ~/.ssh/known_hosts", m[1], translateTrustTextEN(m[2]))
		}},
		{regexp.MustCompile(`^读取 (.+) 主机指纹（(.+)）$`), func(m []string) string {
			return fmt.Sprintf("Read host key of %s (%s)", m[1], translateTrustTextEN(m[2]))
		}},
		{regexp.MustCompile(`^改之前备份 (.+) 与 (.+)$`), func(m []string) string {
			return fmt.Sprintf("Back up %s and %s before modifying", m[1], m[2])
		}},
		{regexp.MustCompile(`^改之前备份 (.+)$`), func(m []string) string {
			return fmt.Sprintf("Back up %s before modifying", m[1])
		}},
		{regexp.MustCompile(`^读取 (.+) 现在的主机指纹，必须与 (.+) 一致，否则什么都不改$`), func(m []string) string {
			return fmt.Sprintf("Verify live host key of %s matches %s (abort without changes if different)", m[1], m[2])
		}},
		{regexp.MustCompile(`^~\/\.ssh\/known_hosts：删掉 (.+) 的旧指纹，写入新指纹$`), func(m []string) string {
			return fmt.Sprintf("~/.ssh/known_hosts: replace old fingerprint of %s with new key", m[1])
		}},
		{regexp.MustCompile(`^使用密钥 (.+)$`), func(m []string) string {
			return "Use SSH key " + m[1]
		}},
		{regexp.MustCompile(`^创建无口令 Ed25519 专用密钥 (.+)$`), func(m []string) string {
			return "Create dedicated passwordless Ed25519 key " + m[1]
		}},
		{regexp.MustCompile(`^创建无口令专用密钥 (.+)$`), func(m []string) string {
			return "Create dedicated passwordless SSH key " + m[1]
		}},
		{regexp.MustCompile(`^用 (.+) 的密码登录 (.+) 一次（只在 OpenSSH 自己的提示里输入），重新写入远端授权公钥并收紧权限$`), func(m []string) string {
			return fmt.Sprintf("Sign in once to %s as %s with password (via OpenSSH prompt only) to reinstall public key and tighten permissions", m[2], m[1])
		}},
		{regexp.MustCompile(`^用 (.+) 的密码登录一次（只在 OpenSSH 自己的提示里输入），写入远端授权公钥与 ACL$`), func(m []string) string {
			return fmt.Sprintf("Sign in once as %s with password (via OpenSSH prompt only) to install public key and tighten ACL", m[1])
		}},
		{regexp.MustCompile(`^本机写 known_hosts 与别名 (.+)（改之前备份）$`), func(m []string) string {
			return fmt.Sprintf("Write local known_hosts and alias %s (back up first)", m[1])
		}},
		{regexp.MustCompile(`^本机 ~\/\.ssh\/config 更新单个别名 (.+) → (.+)，其他连接保留$`), func(m []string) string {
			return fmt.Sprintf("Update alias %s -> %s in local ~/.ssh/config, preserving other entries", m[1], m[2])
		}},
		{regexp.MustCompile(`^先用钥匙登录 (.+)，收回这台电脑放在那边的公钥（收不回也继续删本机配置）$`), func(m []string) string {
			return fmt.Sprintf("Sign in to %s with key first to revoke this computer's public key (still remove local config if unreachable)", m[1])
		}},
		{regexp.MustCompile(`^~\/\.ssh\/config：删除受管区块 (.+)$`), func(m []string) string {
			return "~/.ssh/config: remove managed block " + m[1]
		}},
		{regexp.MustCompile(`^保留 ~\/\.ssh\/known_hosts 里 (.+) 的指纹（还有别的连接在用）$`), func(m []string) string {
			return fmt.Sprintf("Keep %s fingerprint in ~/.ssh/known_hosts (shared with another connection)", m[1])
		}},
		{regexp.MustCompile(`^~\/\.ssh\/known_hosts：删除 (.+) 的主机指纹$`), func(m []string) string {
			return fmt.Sprintf("~/.ssh/known_hosts: remove host key fingerprint for %s", m[1])
		}},
		{regexp.MustCompile(`^~\/\.ssh\/config：给手写的 Host (.+) 加上受管标记，原有内容一行不改$`), func(m []string) string {
			return fmt.Sprintf("~/.ssh/config: wrap manual Host %s with managed markers without changing existing lines", m[1])
		}},
		{regexp.MustCompile(`^启用并启动本机 SSH 服务（端口 (\d+)）$`), func(m []string) string {
			return fmt.Sprintf("Enable and start local SSH service (port %s)", m[1])
		}},
		{regexp.MustCompile(`^启动本机 SSH 服务（端口 (\d+)）$`), func(m []string) string {
			return fmt.Sprintf("Start local SSH service (port %s)", m[1])
		}},
		{regexp.MustCompile(`^安装（未装时）并启用系统 OpenSSH Server：端口 (\d+)，开机自动启动$`), func(m []string) string {
			return fmt.Sprintf("Install (if missing) and enable system OpenSSH Server on port %s with auto-start on boot", m[1])
		}},
		{regexp.MustCompile(`^防火墙允许 (.+) 连入端口 (\d+)（规则 (.+)）$`), func(m []string) string {
			return fmt.Sprintf("Allow %s to connect to TCP port %s in firewall (rule %s)", TranslateText(LangEN, m[1]), m[2], m[3])
		}},
		{regexp.MustCompile(`^防火墙放行规则 (.+)$`), func(m []string) string {
			return "Allow firewall rule " + m[1]
		}},
		{regexp.MustCompile(`^放行本机防火墙 TCP (\d+)（若启用了 ufw \/ firewalld）$`), func(m []string) string {
			return fmt.Sprintf("Allow TCP %s in local firewall (if ufw / firewalld is active)", m[1])
		}},
		{regexp.MustCompile(`^为本地账号 (.+) 配置 sshd：端口 (\d+)，启用公钥认证$`), func(m []string) string {
			return fmt.Sprintf("Configure sshd for local account %s on port %s with public-key authentication", m[1], m[2])
		}},
		{regexp.MustCompile(`^部署公钥 (.+) 并收紧授权文件 ACL$`), func(m []string) string {
			return fmt.Sprintf("Deploy public key %s and tighten authorized_keys ACL", m[1])
		}},
		{regexp.MustCompile(`^防火墙规则只允许 (.+)$`), func(m []string) string {
			return "Restrict firewall rule to allow only " + m[1]
		}},
		{regexp.MustCompile(`^信任目标 (.+) \/ (.+)，只写入已核对的指纹 (.+)；已有不同指纹时停止$`), func(m []string) string {
			return fmt.Sprintf("Trust target %s / %s with verified fingerprint %s (abort if an existing key conflicts)", m[1], m[2], m[3])
		}},
		{regexp.MustCompile(`^恢复备份 (.+) 里记录的 (\d+) 个文件（原始字节与权限）$`), func(m []string) string {
			return fmt.Sprintf("Restore %s tracked file(s) from backup %s (exact bytes and permissions)", m[2], m[1])
		}},
		{regexp.MustCompile(`^删除该次新建的防火墙规则 (.+)$`), func(m []string) string {
			return "Remove firewall rule created during that change: " + m[1]
		}},
		{regexp.MustCompile(`^sshd_config：(.+)（先自动备份并校验语法）$`), func(m []string) string {
			return fmt.Sprintf("sshd_config: %s (back up and validate syntax first)", m[1])
		}},
		{regexp.MustCompile(`^sshd_config：(.+)（先自动备份）$`), func(m []string) string {
			return fmt.Sprintf("sshd_config: %s (back up automatically first)", m[1])
		}},
		{regexp.MustCompile(`^更新防火墙规则 (\S+)（(.+)）$`), func(m []string) string {
			return fmt.Sprintf("Update firewall rule %s (%s)", m[1], TranslateText(LangEN, m[2]))
		}},
		{regexp.MustCompile(`^更新本机防火墙 TCP (\d+) 放行范围（(.+)）$`), func(m []string) string {
			return fmt.Sprintf("Update local firewall TCP %s allowed scope (%s)", m[1], TranslateText(LangEN, m[2]))
		}},
		{regexp.MustCompile(`^新建防火墙规则 (.+)$`), func(m []string) string {
			return "Create firewall rule " + m[1]
		}},
		{regexp.MustCompile(`^更新防火墙放行 TCP (\d+)$`), func(m []string) string {
			return fmt.Sprintf("Update firewall rule to allow TCP %s", m[1])
		}},
		{regexp.MustCompile(`^追加到 (.+) 并修权限（先备份）$`), func(m []string) string {
			return fmt.Sprintf("Append to %s and fix permissions (back up first)", m[1])
		}},
		{regexp.MustCompile(`^从 (.+) 删除并修权限（先备份）$`), func(m []string) string {
			return fmt.Sprintf("Remove from %s and fix permissions (back up first)", m[1])
		}},
		{regexp.MustCompile(`^追加到 (.+) 并设为 0600 权限（先备份）$`), func(m []string) string {
			return fmt.Sprintf("Append to %s and set 0600 permissions (back up first)", m[1])
		}},
		{regexp.MustCompile(`^从 (.+) 删除并设为 0600 权限（先备份）$`), func(m []string) string {
			return fmt.Sprintf("Remove from %s and set 0600 permissions (back up first)", m[1])
		}},
		{regexp.MustCompile(`^仅允许 (.+)$`), func(m []string) string {
			return "Only allow " + m[1]
		}},

		{regexp.MustCompile(`^配对「(.+)」$`), func(m []string) string {
			return fmt.Sprintf("Paired %q", m[1])
		}},
		{regexp.MustCompile(`^开启本机 SSH 服务（端口 (\d+)）$`), func(m []string) string {
			return fmt.Sprintf("Enabled local SSH service (port %s)", m[1])
		}},
		{regexp.MustCompile(`^把连接「(.+)」改名为「(.+)」$`), func(m []string) string {
			return fmt.Sprintf("Renamed %q to %q", m[1], m[2])
		}},
		{regexp.MustCompile(`^修改连接「(.+)」的地址\/端口\/账号$`), func(m []string) string {
			return fmt.Sprintf("Updated address/port/user for %q", m[1])
		}},
		{regexp.MustCompile(`^重新信任「(.+)」（(.+)）的新指纹$`), func(m []string) string {
			return fmt.Sprintf("Trusted new host key for %q (%s)", m[1], m[2])
		}},
		{regexp.MustCompile(`^删除连接「(.+)」$`), func(m []string) string {
			return fmt.Sprintf("Removed connection %q", m[1])
		}},
		{regexp.MustCompile(`^接管手写的连接「(.+)」$`), func(m []string) string {
			return fmt.Sprintf("Adopted manual connection %q", m[1])
		}},
		{regexp.MustCompile(`^写入连接「(.+)」$`), func(m []string) string {
			return fmt.Sprintf("Saved connection %q", m[1])
		}},
		{regexp.MustCompile(`^信任 (.+) 的指纹$`), func(m []string) string {
			return "Trusted host key for " + m[1]
		}},
		{regexp.MustCompile(`^允许 (.+) 用公钥登录本机账号 (.+)$`), func(m []string) string {
			return fmt.Sprintf("Allowed %s to sign in as %s with public key", m[1], m[2])
		}},
		{regexp.MustCompile(`^修改本机 SSH 端口为 (\d+)$`), func(m []string) string {
			return fmt.Sprintf("Changed local SSH port to %s", m[1])
		}},
		{regexp.MustCompile(`^添加授权钥匙 (.+)$`), func(m []string) string {
			return "Added authorized key " + m[1]
		}},
		{regexp.MustCompile(`^删除授权钥匙 (.+)$`), func(m []string) string {
			return "Removed authorized key " + m[1]
		}},
		{regexp.MustCompile(`^恢复备份 (.+)$`), func(m []string) string {
			return "Restored backup " + m[1]
		}},

		{regexp.MustCompile(`^已添加 (.+) 并修复 SYSTEM \/ Administrators 权限$`), func(m []string) string {
			return fmt.Sprintf("Added %s and fixed SYSTEM / Administrators permissions", m[1])
		}},
		{regexp.MustCompile(`^已删除 (.+) 并修复权限$`), func(m []string) string {
			return fmt.Sprintf("Removed %s and fixed permissions", m[1])
		}},
		{regexp.MustCompile(`^已添加 (.+) 并设为 0600 权限$`), func(m []string) string {
			return fmt.Sprintf("Added %s and set 0600 permissions", m[1])
		}},
		{regexp.MustCompile(`^已删除 (.+) 并设为 0600 权限$`), func(m []string) string {
			return fmt.Sprintf("Removed %s and set 0600 permissions", m[1])
		}},
		{regexp.MustCompile(`^已更新 (.+)$`), func(m []string) string {
			return "Updated " + m[1]
		}},
		{regexp.MustCompile(`^已切换到端口 (\d+)$`), func(m []string) string {
			return "Switched to port " + m[1]
		}},
		{regexp.MustCompile(`^已通过 (ufw|firewalld) 放行 TCP (\d+)（(.+)）$`), func(m []string) string {
			return fmt.Sprintf("Allowed TCP %s via %s (%s)", m[2], m[1], TranslateText(LangEN, m[3]))
		}},
		{regexp.MustCompile(`^缺少 (.+)$`), func(m []string) string {
			return "Missing " + m[1]
		}},
		{regexp.MustCompile(`^TCP (\d+) 未在监听$`), func(m []string) string {
			return fmt.Sprintf("TCP %s is not listening", m[1])
		}},
		{regexp.MustCompile(`^(.+) 目录权限过宽$`), func(m []string) string {
			return m[1] + " directory permissions are too permissive"
		}},
		{regexp.MustCompile(`^(.+) 权限过宽$`), func(m []string) string {
			return m[1] + " permissions are too permissive"
		}},
		{regexp.MustCompile(`^(\S+) 状态需提权确认或尚未放行 TCP (\d+)$`), func(m []string) string {
			return fmt.Sprintf("%s requires elevation to check or has not allowed TCP %s", m[1], m[2])
		}},
		{regexp.MustCompile(`^(\S+) 尚未放行 TCP (\d+)$`), func(m []string) string {
			return fmt.Sprintf("%s has not allowed TCP %s", m[1], m[2])
		}},

		{regexp.MustCompile(`^(.+) → (.+)；之后用 ssh (.+) 连接。$`), func(m []string) string {
			return fmt.Sprintf("%s -> %s; connect with ssh %s.", m[1], m[2], m[3])
		}},
		{regexp.MustCompile(`^(.+) → (.+)；建议再运行 connect test --alias (.+)。$`), func(m []string) string {
			return fmt.Sprintf("%s -> %s; consider running connect test --alias %s.", m[1], m[2], m[3])
		}},
		{regexp.MustCompile(`^与指定指纹一致：(.+)$`), func(m []string) string {
			return "Matches specified fingerprint: " + m[1]
		}},
		{regexp.MustCompile(`^首次信任：(.+)$`), func(m []string) string {
			return "Trusted on first use: " + m[1]
		}},
		{regexp.MustCompile(`^对方现在的指纹是 (.+)，与探测到的 (.+) 不一致（密码未发送）。$`), func(m []string) string {
			return fmt.Sprintf("Target host key is %s, which does not match probed %s (password not sent).", m[1], m[2])
		}},
		{regexp.MustCompile(`^对方现在的指纹是 (.+)，与 (.+) 不一致；没有改任何文件。$`), func(m []string) string {
			return fmt.Sprintf("Target host key is %s, which does not match %s; no files were modified.", m[1], m[2])
		}},
		{regexp.MustCompile(`^(.+) 改为信任 (.+)；旧指纹已删除。$`), func(m []string) string {
			return fmt.Sprintf("Updated %s to trust %s; old fingerprint removed.", m[1], m[2])
		}},
		{regexp.MustCompile(`^钥匙未收回：(.+)$`), func(m []string) string {
			return "Remote key not revoked: " + TranslateText(LangEN, m[1])
		}},
		{regexp.MustCompile(`^已从对方电脑删除 (\d+) 行本机公钥。$`), func(m []string) string {
			return fmt.Sprintf("Removed %s matching public key line(s) from target.", m[1])
		}},
		{regexp.MustCompile(`^保留 (.+) 的 known_hosts 记录：(.+)$`), func(m []string) string {
			return fmt.Sprintf("Kept known_hosts entry for %s: %s", m[1], TranslateText(LangEN, m[2]))
		}},
		{regexp.MustCompile(`^已删除 (.+)；(.+) 的主机指纹还有别的连接在用，已保留。$`), func(m []string) string {
			return fmt.Sprintf("Removed %s; kept %s fingerprint in known_hosts (shared with another connection).", m[1], m[2])
		}},
		{regexp.MustCompile(`^已删除 (.+)。$`), func(m []string) string {
			return fmt.Sprintf("Removed %s.", m[1])
		}},
		{regexp.MustCompile(`^(.+) 已由本程序管理，可以改名、修改、删除；原有内容一行没改。$`), func(m []string) string {
			return fmt.Sprintf("%s is now managed by this tool (rename, edit, and remove enabled; existing lines unchanged).", m[1])
		}},
		{regexp.MustCompile(`^(.+)；已保存单个目标 (.+)，其他连接保留。$`), func(m []string) string {
			return fmt.Sprintf("%s; saved target %s and preserved other entries.", m[1], m[2])
		}},
		{regexp.MustCompile(`^(.+)；只写入已核对密钥。$`), func(m []string) string {
			return m[1] + "; wrote verified host key only."
		}},
		{regexp.MustCompile(`^已写入 known_hosts 与 config；之后直接 ssh (.+)。$`), func(m []string) string {
			return fmt.Sprintf("Updated known_hosts and config; connect with ssh %s.", m[1])
		}},

		{regexp.MustCompile(`^登录账号与预期的 (.+) 不一致[。.]?$`), func(m []string) string {
			return fmt.Sprintf("Logged-in user does not match expected %s.", m[1])
		}},
		{regexp.MustCompile(`^对方电脑不认这台电脑的钥匙了：(.*)$`), func(m []string) string {
			rest := strings.TrimSpace(m[1])
			if rest == "" {
				return "Target computer rejected this computer's key."
			}
			return "Target computer rejected this computer's key: " + TranslateText(LangEN, rest)
		}},
		{regexp.MustCompile(`^公钥免密登录失败（退出码 (-?\d+)）$`), func(m []string) string {
			return fmt.Sprintf("Public-key login failed (exit code %s)", m[1])
		}},
		{regexp.MustCompile(`^ssh -G 退出码 (-?\d+)$`), func(m []string) string {
			return fmt.Sprintf("ssh -G exited with code %s", m[1])
		}},
		{regexp.MustCompile(`^ssh 退出码 (-?\d+)$`), func(m []string) string {
			return fmt.Sprintf("ssh exited with code %s", m[1])
		}},
		{regexp.MustCompile(`^退出码 (-?\d+)$`), func(m []string) string {
			return fmt.Sprintf("exit code %s", m[1])
		}},
		{regexp.MustCompile(`^改完后 ssh -G 读不了配置：(.*)$`), func(m []string) string {
			return "ssh -G could not parse updated config: " + m[1]
		}},
		{regexp.MustCompile(`^连不上 (.+)（密码未发送）[。.]?$`), func(m []string) string {
			return fmt.Sprintf("Cannot reach %s (password not sent).", m[1])
		}},
		{regexp.MustCompile(`^(\S+) 已连通[。.]?$`), func(m []string) string {
			return m[1] + " connected"
		}},
		{regexp.MustCompile(`^(\S+:\d+) (.+)$`), func(m []string) string {
			tr := TranslateText(LangEN, m[2])
			if tr != m[2] {
				return m[1] + " " + tr
			}
			return m[0]
		}},

		{regexp.MustCompile(`^需由当前 sshd 服务 PID 对外监听 IPv4:(\d+)。$`), func(m []string) string {
			return fmt.Sprintf("Active sshd service PID must listen on IPv4 port %s.", m[1])
		}},
		{regexp.MustCompile(`^(.+) \/ 管理员=(true|false) \/ (.+)$`), func(m []string) string {
			return fmt.Sprintf("%s / admin=%s / %s", m[1], m[2], m[3])
		}},
		{regexp.MustCompile(`^(.+) \/ 管理员=(.+) \/ (.+) \/ (公钥已存在|已追加公钥)；ACL 已收紧。$`), func(m []string) string {
			keyAction := "key already present"
			if m[4] == "已追加公钥" {
				keyAction = "key appended"
			}
			return fmt.Sprintf("%s / admin=%s / %s / %s; ACL tightened.", m[1], m[2], m[3], keyAction)
		}},
		{regexp.MustCompile(`^sshd 自动启动，IPv4:(\d+) 正在监听；仅部署当前公钥。$`), func(m []string) string {
			return fmt.Sprintf("sshd set to auto-start and listening on IPv4:%s; deployed specified public key only.", m[1])
		}},
		{regexp.MustCompile(`^sshd 自动启动，IPv4:(\d+) 正在监听；防火墙允许 (.+)。$`), func(m []string) string {
			return fmt.Sprintf("sshd set to auto-start and listening on IPv4:%s; firewall allows %s.", m[1], TranslateText(LangEN, m[2]))
		}},
		{regexp.MustCompile(`^本机 sshd 原本限制了密码登录（含顶层、Match 段或 AuthenticationMethods），已临时开启，供发起端输入一次密码；connect link 装好公钥后会自动关回。(?:（本机握手实测开放认证：(.+)）)?$`), func(m []string) string {
			if m[1] != "" {
				return fmt.Sprintf("Local sshd previously restricted password login; temporarily enabled for one-time pairing and automatically restored after connect link (verified offered auth: %s).", m[1])
			}
			return "Local sshd previously restricted password login; temporarily enabled for one-time pairing and automatically restored after connect link."
		}},
		{regexp.MustCompile(`^服务端允许密码与公钥认证。(?:（本机握手实测开放认证：(.+)）)?$`), func(m []string) string {
			if m[1] != "" {
				return fmt.Sprintf("Server allows password and public-key authentication (verified offered auth: %s).", m[1])
			}
			return "Server allows password and public-key authentication."
		}},
		{regexp.MustCompile(`^sshd 启动后仍拒绝密码登录(?:（实测仅允许：(.+)）)?，发起端无法用密码首次连接。$`), func(m []string) string {
			if m[1] != "" {
				return fmt.Sprintf("sshd still rejects password login after startup (offered: %s); initiator cannot pair via password.", m[1])
			}
			return "sshd still rejects password login after startup; initiator cannot pair via password."
		}},
		{regexp.MustCompile(`^检查 (.+) 及其 Include 子配置文件中的 Match \/ AuthenticationMethods 策略，或改用 accept setup\/export 公钥交接流程。$`), func(m []string) string {
			return fmt.Sprintf("Check Match / AuthenticationMethods rules in %s and Included files, or use the accept setup/export manual key handoff flow.", m[1])
		}},
		{regexp.MustCompile(`^当前 sshd 配置了账号白名单\/黑名单：(.+)$`), func(m []string) string {
			return "sshd has account allow/deny filters configured: " + strings.ReplaceAll(m[1], "；", "; ")
		}},
		{regexp.MustCompile(`^在发起端运行 (.+)，输入一次密码。$`), func(m []string) string {
			return fmt.Sprintf("Run %s on the initiator and enter the password once.", m[1])
		}},
		{regexp.MustCompile(`^目标电脑 (.+) 当前拒绝密码登录（服务端仅允许：(.+)），无法通过输入密码打通。$`), func(m []string) string {
			return fmt.Sprintf("Target computer %s rejects password login (server allows only: %s); cannot pair with password.", m[1], m[2])
		}},
		{regexp.MustCompile(`^对方电脑当前关闭了密码登录（仅允许：(.+)），请先在对方电脑运行引导命令。$`), func(m []string) string {
			return fmt.Sprintf("Password login is disabled on target (allowed: %s); run the setup command on target first.", m[1])
		}},
		{regexp.MustCompile(`^服务端已开放密码登录（(.+)）。$`), func(m []string) string {
			return fmt.Sprintf("Server offers password authentication (%s).", m[1])
		}},
		{regexp.MustCompile(`^密码验证已通过，但远端写入公钥或权限失败：(.*)$`), func(m []string) string {
			return "Password accepted, but remote key write or permission fix failed: " + TranslateText(LangEN, m[1])
		}},
		{regexp.MustCompile(`^等待输入密码超时，远端已断开本次连接（尚未验证密码，ssh 退出码 (-?\d+)）。$`), func(m []string) string {
			return fmt.Sprintf("Timed out waiting for password input; remote closed the connection before authentication (ssh exit code %s).", m[1])
		}},
		{regexp.MustCompile(`^密码验证未通过（ssh 退出码 (-?\d+)）：目标电脑 (.+) 拒绝了账号 (.+) 的登录密码。$`), func(m []string) string {
			return fmt.Sprintf("Password authentication failed (ssh exit code %s): target %s rejected password for %s.", m[1], m[2], m[3])
		}},
		{regexp.MustCompile(`^1\) 核对 (.+) 在目标电脑 (.+) 上的 Windows 登录密码；2\) 确认 (.+) 是该机有效登录账号（域账号请写 域名\\账号 或 账号@域名）。$`), func(m []string) string {
			return fmt.Sprintf(`1) Verify the Windows login password for %s on %s; 2) Confirm %s is a valid login account on that computer (use DOMAIN\user or user@domain for domain accounts).`, m[1], m[2], m[3])
		}},
		{regexp.MustCompile(`^恢复脚本失败（退出码 (-?\d+)）：(.*)$`), func(m []string) string {
			rest := strings.TrimSpace(m[2])
			if rest == "" {
				return fmt.Sprintf("Password-restore script failed (exit code %s).", m[1])
			}
			return fmt.Sprintf("Password-restore script failed (exit code %s): %s", m[1], rest)
		}},
		{regexp.MustCompile(`^恢复密码登录脚本退出码 (-?\d+)$`), func(m []string) string {
			return fmt.Sprintf("Restore password-login script exited with code %s", m[1])
		}},
		{regexp.MustCompile(`^sshd 重启后公钥登录失败：(.*)$`), func(m []string) string {
			return "Public-key login failed after sshd restart: " + m[1]
		}},
		{regexp.MustCompile(`^稍后运行 ssh -v (.+) 查看 Authentications that can continue；仍含 password 时在目标电脑重启 sshd。$`), func(m []string) string {
			return fmt.Sprintf("Run ssh -v %s shortly to inspect 'Authentications that can continue'; restart sshd on the target if password is still listed.", m[1])
		}},

		{regexp.MustCompile(`^内部错误：(.*)$`), func(m []string) string {
			return "Internal error: " + TranslateText(LangEN, m[1])
		}},
		{regexp.MustCompile(`^拒绝修改符号链接\/联接：(.+)$`), func(m []string) string {
			return "Refusing to modify symbolic link or junction: " + m[1]
		}},
		{regexp.MustCompile(`^找不到 (.+)，请检查系统 OpenSSH 安装。$`), func(m []string) string {
			return fmt.Sprintf("Cannot find %s; verify system OpenSSH installation.", m[1])
		}},
		{regexp.MustCompile(`^无法启动系统命令 (.+)：(.+)$`), func(m []string) string {
			return fmt.Sprintf("Failed to start system command %s: %s", m[1], m[2])
		}},
		{regexp.MustCompile(`^(.+) 超时（(.+)s），已终止进程树。$`), func(m []string) string {
			return fmt.Sprintf("%s timed out after %ss; terminated process tree.", m[1], m[2])
		}},
		{regexp.MustCompile(`^ACL 复核失败：(.+)$`), func(m []string) string {
			return "ACL verification failed: " + TranslateText(LangEN, m[1])
		}},
		{regexp.MustCompile(`^额外或拒绝 ACL：(.+)$`), func(m []string) string {
			return "Unexpected or deny ACE: " + m[1]
		}},
		{regexp.MustCompile(`^缺少完全控制：(.+)$`), func(m []string) string {
			return "Missing full control for: " + m[1]
		}},
		{regexp.MustCompile(`^备份 manifest 无法解析：(.+)$`), func(m []string) string {
			return "Cannot parse backup manifest: " + m[1]
		}},
		{regexp.MustCompile(`^目标文件不是有效 JSON：(.+)$`), func(m []string) string {
			return "Target file is not valid JSON: " + m[1]
		}},
		{regexp.MustCompile(`^沙箱状态无法解析：(.+)$`), func(m []string) string {
			return "Cannot parse sandbox state: " + m[1]
		}},
		{regexp.MustCompile(`^假平台状态无法解析：(.+)$`), func(m []string) string {
			return "Cannot parse fake platform state: " + m[1]
		}},
		{regexp.MustCompile(`^防火墙脚本输出无法解析：(.+)$`), func(m []string) string {
			return "Cannot parse firewall script output: " + m[1]
		}},
		{regexp.MustCompile(`^sshd 服务程序不存在：(.+)$`), func(m []string) string {
			return "sshd service executable does not exist: " + m[1]
		}},
		{regexp.MustCompile(`^非标准\/多路径 AuthorizedKeysFile，停止自动写入：(.+)$`), func(m []string) string {
			return "Non-standard or multi-path AuthorizedKeysFile; stopping automatic write: " + m[1]
		}},
		{regexp.MustCompile(`^非标准 AuthorizedKeysFile=(.+)$`), func(m []string) string {
			return "Non-standard AuthorizedKeysFile=" + m[1]
		}},
		{regexp.MustCompile(`^未读取到目标主机公钥：(.*)$`), func(m []string) string {
			return "Could not read target host public key: " + m[1]
		}},
		{regexp.MustCompile(`^无法读取对方电脑的 SSH 主机指纹：(.*)$`), func(m []string) string {
			return "Could not read target SSH host key fingerprint: " + TranslateText(LangEN, m[1])
		}},
		{regexp.MustCompile(`^(.+)失败（Win32 错误 (\d+)）。$`), func(m []string) string {
			op, ok := translateOperationName(m[1])
			if !ok {
				op = TranslateText(LangEN, m[1])
			}
			return fmt.Sprintf("%s failed (Win32 error %s).", op, m[2])
		}},
		{regexp.MustCompile(`^(.+)失败（(.+)）。$`), func(m []string) string {
			op, ok := translateOperationName(m[1])
			if !ok {
				op = TranslateText(LangEN, m[1])
			}
			return fmt.Sprintf("%s failed (%s).", op, m[2])
		}},
		{regexp.MustCompile(`^([^：]+)：(.*)$`), func(m []string) string {
			if op, ok := translateOperationName(m[1]); ok {
				rest := strings.TrimSpace(m[2])
				if rest == "" {
					return op
				}
				return op + ": " + TranslateText(LangEN, rest)
			}
			return m[0]
		}},
	}
}

func TranslateText(lang Lang, text string) string {
	if lang != LangEN || text == "" {
		return text
	}
	if strings.Contains(text, "[已隐藏]") {
		text = strings.ReplaceAll(text, "[已隐藏]", "[REDACTED]")
		if text == "[REDACTED]" {
			return text
		}
	}
	if exact, ok := enDict[text]; ok {
		return exact
	}
	for _, rule := range enPatterns {
		if m := rule.re.FindStringSubmatch(text); m != nil {
			if out := rule.fn(m); out != text {
				return out
			}
		}
	}
	if strings.Contains(text, "；") {
		parts := strings.Split(text, "；")
		changed := false
		out := make([]string, len(parts))
		for i, p := range parts {
			tr := TranslateText(LangEN, p)
			if tr != p {
				changed = true
			}
			out[i] = tr
		}
		if changed {
			return strings.Join(out, "; ")
		}
	}
	return text
}

func LocalizeReport(lang Lang, r *Report) *Report {
	if lang != LangEN || r == nil {
		return r
	}
	cp := *r
	cp.Rows = make([]Row, len(r.Rows))
	for i, row := range r.Rows {
		next := Row{
			Stage:  row.Stage,
			State:  row.State,
			Detail: TranslateText(LangEN, row.Detail),
		}
		if row.Remedy != nil {
			rem := TranslateText(LangEN, *row.Remedy)
			next.Remedy = &rem
		}
		cp.Rows[i] = next
	}
	return &cp
}

func LocalizePayload(lang Lang, payload any) any {
	if lang != LangEN || payload == nil {
		return payload
	}
	switch p := payload.(type) {
	case HostsPayload:
		cp := p
		if len(p.Hosts) > 0 {
			hosts := slices.Clone(p.Hosts)
			for i := range hosts {
				if hosts[i].LastTest != nil && hosts[i].LastTest.FirstFail != nil {
					lt := *hosts[i].LastTest
					ff := *lt.FirstFail
					ff.Detail = TranslateText(LangEN, ff.Detail)
					lt.FirstFail = &ff
					hosts[i].LastTest = &lt
				}
			}
			cp.Hosts = hosts
		}
		if results, ok := p.Results.([]CheckResult); ok {
			cloned := make([]CheckResult, len(results))
			for i, item := range results {
				cloned[i] = item
				cloned[i].Why = TranslateText(LangEN, item.Why)
			}
			cp.Results = cloned
		}
		return cp
	case BackupsPayload:
		items := make([]BackupItem, len(p.Backups))
		for i, item := range p.Backups {
			items[i] = item
			if item.What != nil {
				w := TranslateText(LangEN, *item.What)
				items[i].What = &w
			}
		}
		return BackupsPayload{Backups: items}
	case LocalStatusPayload:
		cp := p
		if p.IPs != nil {
			ips := make([]LocalIP, len(p.IPs))
			for i, ip := range p.IPs {
				ips[i] = ip
				ips[i].Label = TranslateText(LangEN, ip.Label)
			}
			cp.IPs = ips
		}
		return cp
	default:
		return payload
	}
}
