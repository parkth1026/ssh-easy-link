package engine

import (
	"os"
	"strconv"
	"strings"
	"unicode/utf16"
)

type BootstrapStep struct {
	ID     string `json:"id"`
	Label  string `json:"label"`
	Text   string `json:"text"`
	Length int    `json:"length"`
}

type BootstrapPayload struct {
	Kind  string          `json:"kind"`
	Shell string          `json:"shell"`
	Steps []BootstrapStep `json:"steps,omitempty"`
}

const (
	BootstrapStepInstall = "install"
	BootstrapStepConfig  = "config"
	BootstrapStepSetup   = "setup"

	windowsOpenSSHVersion = "10.4.0.0"
	windowsOpenSSHMSIURL  = "https://github.com/PowerShell/Win32-OpenSSH/releases/download/10.4.0.0p1-Preview/OpenSSH-Win64-v10.4.0.0.msi"
	windowsOpenSSHMSISHA  = "788d8643464a01eb63640a2fd746f9ed23d106b5a901a35f88dc8cd40e446ac9"
)

func newBootstrapStep(id, label, text string) BootstrapStep {
	return BootstrapStep{ID: id, Label: label, Text: text, Length: utf16UnitCount(text)}
}

func ValidBootstrapStep(targetOS, step string) bool {
	if step == "" {
		return targetOS == "windows" || targetOS == "linux"
	}
	switch targetOS {
	case "windows":
		return step == BootstrapStepInstall || step == BootstrapStepConfig
	case "linux":
		return step == BootstrapStepSetup
	default:
		return false
	}
}

func utf16UnitCount(s string) int {
	n := 0
	for _, r := range s {
		u := utf16.RuneLen(r)
		if u < 0 {
			u = 1
		}
		n += u
	}
	return n
}

func preferredBootstrapClientIP() string {
	if override := strings.TrimSpace(os.Getenv("SSH_EASY_LINK_TEST_CLIENT_IP")); override != "" {
		if strings.EqualFold(override, "none") {
			return ""
		}
		if isV4(override) {
			return override
		}
	}
	if sandboxDir := localSandboxDir(); sandboxDir != "" {
		st, err := loadOrInitSandboxState(sandboxDir)
		if err != nil {
			return ""
		}
		for _, item := range st.IPs {
			if item.Preferred && isV4(item.Addr) {
				return item.Addr
			}
		}
		for _, item := range st.IPs {
			if isV4(item.Addr) {
				return item.Addr
			}
		}
		return ""
	}
	for _, item := range classifyLocalIPs() {
		if item.Preferred && isV4(item.Addr) {
			return item.Addr
		}
	}
	if routed := probeOutboundSourceIP(); isV4(routed) {
		return routed
	}
	return ""
}

func BuildBootstrap(targetOS string, port int) (BootstrapPayload, *WebResponse) {
	return BuildBootstrapWithClient(targetOS, port, preferredBootstrapClientIP())
}

func BuildBootstrapWithClient(targetOS string, port int, clientIP string) (BootstrapPayload, *WebResponse) {
	if port < 1 || port > 65535 {
		res := WebInvalid("port", "端口范围 1–65535。")
		return BootstrapPayload{}, &res
	}
	if !isV4(clientIP) {
		clientIP = ""
	}
	switch targetOS {
	case "macos":
		return BootstrapPayload{
			Kind:  "manual",
			Shell: "macos",
		}, nil
	case "windows":
		return BootstrapPayload{
			Kind:  "command",
			Shell: "windows",
			Steps: []BootstrapStep{
				newBootstrapStep(BootstrapStepInstall, "安装 OpenSSH", buildWindowsInstallBootstrap()),
				newBootstrapStep(BootstrapStepConfig, "配置并开启 SSH", buildWindowsConfigBootstrap(port, clientIP)),
			},
		}, nil
	case "linux":
		return BootstrapPayload{
			Kind:  "command",
			Shell: "linux",
			Steps: []BootstrapStep{
				newBootstrapStep(BootstrapStepSetup, "安装并开启 SSH", buildLinuxBootstrap(port, clientIP)),
			},
		}, nil
	default:
		res := WebInvalid("os", "不支持的系统类型。")
		return BootstrapPayload{}, &res
	}
}

func WebGetBootstrap(targetOS string, port int) WebResponse {
	payload, errResp := BuildBootstrap(targetOS, port)
	if errResp != nil {
		return *errResp
	}
	return WebJSON(200, payload)
}

// Dual-shell (cmd.exe + Windows PowerShell 5.1 + pwsh 7) single-line command (< 2000 chars each):
// zero '$', '%', '`', and inner '"' so cmd.exe and PowerShell receive identical script bytes
// without triggering the Win10 PSReadLine multi-line paste crash.
func buildWindowsInstallBootstrap() string {
	inner := "sal p Write-Host;function g{echo (gv args -v|gv -v)};" +
		"if(!([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(544)){p '需管理员';exit 1};" +
		"if(gsv sshd -ea 0){p 'OpenSSH 已装，运行配置命令';exit 0};" +
		"function z{if(gsv sshd -ea 0){p '安装完成，请复制网页第2条配置命令';exit 0};p '无 sshd 服务，请重启';exit 1};" +
		"if(gcm winget -ea 0){p 'winget 安装中(180s)...';" +
		"if(!((saps winget -Ar 'install','--id','Microsoft.OpenSSH.Preview','-e','--version','" + windowsOpenSSHVersion + "','--silent','--accept-package-agreements','--accept-source-agreements','--disable-interactivity' -NoNewWindow -PassThru).WaitForExit(180000))){p 'winget 超时';exit 1};" +
		"if(gsv sshd -ea 0){z}};" +
		"sv f ((gc env:TEMP)+'\\sel-openssh.msi');p '下载 MSI(180s)...';" +
		"& curl.exe -L -fsS --max-time 180 -o (g f) '" + windowsOpenSSHMSIURL + "';" +
		"if(gi (g f) -ea 0){sv q (Get-AuthenticodeSignature (g f));" +
		"if(((Get-FileHash (g f) -Al SHA256).Hash -ne '" + windowsOpenSSHMSISHA + "') -or ((g q).Status -ne 'Valid') -or ((g q).SignerCertificate.Subject -notmatch 'Microsoft Corporation')){" +
		"ri (g f) -ea 0;p 'MSI 校验失败'}else{p 'MSI 安装中...';" +
		"sv x ((saps msiexec.exe -Ar ('/i '+[char]34+(g f)+[char]34+' /qn /norestart ADDLOCAL=Client,Server') -Wait -PassThru).ExitCode);" +
		"ri (g f) -ea 0;" +
		"if(((g x) -eq 0) -or ((g x) -eq 3010)){" +
		"if((g x) -eq 3010){p '需重启'};z};" +
		"p 'MSI 安装失败';exit 1}}else{p 'MSI 下载失败'};" +
		"p 'DISM 安装中...';" +
		"sv x ((saps dism.exe -Ar '/Online /Add-Capability /CapabilityName:OpenSSH.Server~~~~0.0.1.0 /NoRestart' -Wait -PassThru -NoNewWindow).ExitCode);" +
		"if(((g x) -eq 0) -or ((g x) -eq 3010)){" +
		"if((g x) -eq 3010){p '需重启'};z};" +
		"p 'DISM 失败。WSUS: UseWUServer=0 / RepairContentServerSource=2 / /Source:目录 /LimitAccess / MSI';exit 1"
	return `powershell -nop -ep Bypass -c "` + inner + `"`
}

func buildWindowsConfigBootstrap(port int, clientIP string) string {
	p := strconv.Itoa(port)
	portSuffix := ""
	if port != 22 {
		portSuffix = ":" + p
	}
	routeExpr := ""
	if clientIP != "" {
		routeExpr = "(Find-NetRoute -Re " + clientIP + " -ea 0).IPAddress;"
	}
	inner := "sv ErrorActionPreference 1;sal p Write-Host;" +
		"function g{echo (gv args -v|gv -v)};" +
		"if(!([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(544)){p '需管理员!' -f 12;exit 1};" +
		"if(!(gsv sshd -ea 0)){p '未检测到 OpenSSH，请先运行第一条安装命令。' -f 12;exit 1};" +
		"sasv sshd -ea 0;spsv sshd -Fo -ea 0;" +
		"sv n ([Environment]::NewLine);sv d (''+[char]36+1);sv k PasswordAuthentication;sv a AuthenticationMethods;" +
		`sv c ((gc env:ProgramData)+'\ssh\sshd_config');sv b ((g c)+'.ssh-link-bak');` +
		"function w{[IO.File]::WriteAllText((g c),(g t))};" +
		"if(!(Test-Path (g b))){cp (g c) (g b)};" +
		"sv t (''+(gc -Raw (g c)));" +
		"sv h ((g t)-match'(?m)^# ssh-link temp-(password|disabled):');" +
		`sv t (((g t)-replace('(?m)^# ssh-link temp-password:(.*\r?\n[ \t]*('+(g k)+'|'+(g a)+')\b.*)+(\r?\n)?|^# BEGIN (WINDOWS-SSH-(LINK|WIZARD))\r?\n[\s\S]*?^# END \4\r?\n?'),'')-replace'(?m)^# ssh-link temp-disabled: ','');` +
		"sv t (('# BEGIN WINDOWS-SSH-LINK','Port " + p + "','PubkeyAuthentication yes','# END WINDOWS-SSH-LINK',(g t))-join(g n));" +
		`if((g h)-or((g t)-match('(?m)^[ \t]*('+(g k)+'\s+no\b|'+(g a)+'\s+(?!any\b)\S)'))){` +
		`sv t (('# ssh-link temp-password: auto',((g k)+' yes'),((g a)+' any'),((g t)-replace('(?m)^([ \t]*('+(g k)+'|'+(g a)+')\s+\S.*)'),('# ssh-link temp-disabled: '+(g d))))-join(g n))};` +
		"w;sv r WindowsSshLink-Any-" + p + ";if(!(Get-NetFirewallRule (g r) -ea 0)){[void](New-NetFirewallRule -N (g r) -Disp (g r) -Prot TCP -LocalP " + p + ")};" +
		"function s{Set-Service sshd -ST 2;spsv sshd -Fo -ea 0;sasv sshd};" +
		`try{s}catch{sv t ((g t)-replace'(?m)^([ \t]*ListenAddress\s+\S.*)',('# ssh-link stale: '+(g d)));w;s};` +
		"sv i @(gip -ea 0);" +
		"p ('地址: '+((@(" + routeExpr + "@(g i|? IPv4DefaultGateway;g i|? InterfaceAlias -notmatch 'vEthernet|WSL|Docker|VMnet|Loopback').IPv4Address.IPAddress)-notmatch'^1(27|69\\.254)\\.'|? Length|select -u)-join'" + portSuffix + " / ')+'" + portSuffix + " 账号: '+[Environment]::UserName) -f 10"
	return `powershell -nop -ep Bypass -c "` + inner + `"`
}

func buildLinuxBootstrap(port int, clientIP string) string {
	p := strconv.Itoa(port)
	portSuffix := ""
	if port != 22 {
		portSuffix = ":" + p
	}
	routeStep := ""
	if clientIP != "" {
		routeStep = `add_ip $(ip -4 route get ` + clientIP + ` 2>/dev/null | sed -n "s/.* src \([0-9.]*\).*/\1/p" || true); `
	}
	inner := `set -e; ` +
		`if ! command -v sshd >/dev/null 2>&1 && [ ! -x /usr/sbin/sshd ]; then ` +
		`if command -v apt-get >/dev/null 2>&1; then apt-get update -y && apt-get install -y openssh-server; ` +
		`elif command -v dnf >/dev/null 2>&1; then dnf install -y openssh-server; ` +
		`elif command -v yum >/dev/null 2>&1; then yum install -y openssh-server; ` +
		`elif command -v pacman >/dev/null 2>&1; then pacman -Sy --noconfirm openssh; ` +
		`elif command -v zypper >/dev/null 2>&1; then zypper --non-interactive install openssh; ` +
		`elif command -v apk >/dev/null 2>&1; then apk add openssh; fi; ` +
		`fi; ` +
		`c=/etc/ssh/sshd_config; ` +
		`[ -f "$c.ssh-link-bak" ] || cp "$c" "$c.ssh-link-bak"; ` +
		`sed -i "/^# BEGIN WINDOWS-SSH-LINK$/,/^# END WINDOWS-SSH-LINK$/d;/^# ssh-link temp-password: auto$/,/^# ssh-link temp-password-end$/d;/^# ssh-link temp-password:/d" "$c"; ` +
		`sed -i "s/^# ssh-link temp-disabled: //" "$c"; ` +
		`need_pw=0; ` +
		`if grep -Eqi "^[[:space:]]*(PasswordAuthentication[[:space:]]+no|AuthenticationMethods[[:space:]]+)" "$c" /etc/ssh/sshd_config.d/*.conf 2>/dev/null; then need_pw=1; fi; ` +
		`tmp="$c.ssh-link.tmp"; ` +
		`{ ` +
		`printf "%s\n" "# BEGIN WINDOWS-SSH-LINK" "Port ` + p + `" "PubkeyAuthentication yes" "# END WINDOWS-SSH-LINK"; ` +
		`if [ "$need_pw" = 1 ]; then ` +
		`printf "%s\n" "# ssh-link temp-password: auto" "PasswordAuthentication yes" "AuthenticationMethods any" "# ssh-link temp-password-end"; ` +
		`sed -E "s/^([[:space:]]*(PasswordAuthentication|AuthenticationMethods)[[:space:]]+)/# ssh-link temp-disabled: \1/I" "$c"; ` +
		`else cat "$c"; fi; ` +
		`} > "$tmp" && mv "$tmp" "$c"; ` +
		`if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -qi "Status: active"; then ufw allow ` + p + `/tcp >/dev/null 2>&1 || true; fi; ` +
		`if command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state >/dev/null 2>&1; then firewall-cmd --add-port=` + p + `/tcp --permanent >/dev/null 2>&1 || true; firewall-cmd --reload >/dev/null 2>&1 || true; fi; ` +
		`if command -v systemctl >/dev/null 2>&1; then ` +
		`(systemctl enable ssh >/dev/null 2>&1 || systemctl enable sshd >/dev/null 2>&1 || true); ` +
		`(systemctl restart ssh || systemctl restart sshd); ` +
		`else (service ssh restart || service sshd restart); fi; ` +
		`ips=""; ` +
		`add_ip() { for a in "$@"; do case "$a" in ""|*:*|127.*|169.254.*) continue ;; esac; case " $ips " in *" $a` + portSuffix + ` "*) ;; *) ips="${ips:+$ips / }$a` + portSuffix + `" ;; esac; done; }; ` +
		routeStep +
		`for d in $(ip -4 route show default 2>/dev/null | sed -n "s/.* dev \([^ ]*\).*/\1/p" || true); do add_ip $(ip -4 -o addr show dev "$d" scope global 2>/dev/null | sed -n "s/.* inet \([0-9.]*\)\/.*/\1/p" || true); done; ` +
		`add_ip $(ip -4 -o addr show scope global 2>/dev/null | while read -r _ d _ a _; do case "$d" in docker*|br-*|virbr*|veth*|cni*|podman*|lxcbr*) continue ;; esac; echo "${a%%/*}"; done || true); ` +
		`[ -n "$ips" ] || add_ip $(hostname -I 2>/dev/null || hostname -i 2>/dev/null || true); ` +
		`u=${SUDO_USER:-$(whoami)}; ` +
		`printf "\033[32m地址: %s 账号: %s\033[0m\n" "$ips" "$u"`
	return "sudo sh -c '" + inner + "'"
}
