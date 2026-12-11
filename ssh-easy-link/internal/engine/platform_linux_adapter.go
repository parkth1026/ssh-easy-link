package engine

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

type linuxPlatformAdapter struct {
	unixPlatformBase
	unitMu        sync.Mutex
	unitResolved  bool
	cachedUnit    string
	unitInstalled bool
}

type linuxFirewallMeta struct {
	Backend string   `json:"backend,omitempty"`
	Port    int      `json:"port"`
	Peers   []string `json:"peers"`
}

type linuxFirewallProbe struct {
	backend       string
	portOpen      bool
	peers         []string
	statusReadable bool
}

func newLinuxPlatformAdapter(exec CommandExecutor, sandboxDir string, paths Paths) *linuxPlatformAdapter {
	return &linuxPlatformAdapter{
		unixPlatformBase: unixPlatformBase{
			exec:         exec,
			sandboxDir:   sandboxDir,
			paths:        paths,
			platformName: "linux",
		},
	}
}

func (*linuxPlatformAdapter) Name() string { return "linux" }

func (a *linuxPlatformAdapter) firewallMetaPath() string {
	return filepath.Join(a.paths.Data, "local-firewall.json")
}

func (a *linuxPlatformAdapter) loadPersistedFirewallMeta() (linuxFirewallMeta, bool) {
	text, err := readText(a.firewallMetaPath())
	if err != nil {
		return linuxFirewallMeta{}, false
	}
	var meta linuxFirewallMeta
	if err := json.Unmarshal([]byte(text), &meta); err != nil {
		return linuxFirewallMeta{}, false
	}
	if meta.Peers == nil {
		meta.Peers = []string{}
	}
	return meta, true
}

func (a *linuxPlatformAdapter) savePersistedFirewallMeta(backend string, port int, peers []string) {
	if peers == nil {
		peers = []string{}
	}
	meta := linuxFirewallMeta{Backend: backend, Port: port, Peers: slices.Clone(peers)}
	metaPath := a.firewallMetaPath()
	if err := atomicWrite(metaPath, Encode(meta)); err == nil && supported {
		_ = ownerOnly(metaPath)
	}
}

func (a *linuxPlatformAdapter) detectUnit(ctx context.Context) (string, bool) {
	a.unitMu.Lock()
	if a.unitResolved {
		u, inst := a.cachedUnit, a.unitInstalled
		a.unitMu.Unlock()
		return u, inst
	}
	a.unitMu.Unlock()

	if _, err := a.exec.LookPath("systemctl"); err != nil {
		return "sshd", false
	}
	unit, installed := "sshd", false
	for _, candidate := range []string{"sshd", "ssh"} {
		res, err := a.exec.Run(ctx, ExecSpec{
			Program: "systemctl",
			Args:    []string{"cat", candidate},
			Env:     cLocaleEnv,
			Timeout: 10 * time.Second,
		})
		if err == nil && res.ExitCode == 0 {
			unit, installed = candidate, true
			break
		}
	}
	a.unitMu.Lock()
	a.unitResolved = true
	a.cachedUnit = unit
	a.unitInstalled = installed
	a.unitMu.Unlock()
	return unit, installed
}

func (a *linuxPlatformAdapter) isUnitActive(ctx context.Context, unit string) bool {
	res, err := a.exec.Run(ctx, ExecSpec{
		Program: "systemctl",
		Args:    []string{"is-active", unit},
		Env:     cLocaleEnv,
		Timeout: 10 * time.Second,
	})
	return err == nil && res.ExitCode == 0 && strings.TrimSpace(res.Stdout) == "active"
}

func (a *linuxPlatformAdapter) sshdBinary() string {
	if bin, err := a.exec.LookPath("sshd"); err == nil && bin != "" {
		return bin
	}
	return ""
}

func (a *linuxPlatformAdapter) hasDisplay() bool {
	if a.sandboxDir != "" {
		st, err := loadFakePlatformState(a.sandboxDir, "linux")
		if err == nil {
			return st.effectiveDisplay()
		}
	}
	return strings.TrimSpace(os.Getenv("DISPLAY")) != "" || strings.TrimSpace(os.Getenv("WAYLAND_DISPLAY")) != ""
}

var (
	ufwFromRuleRe = regexp.MustCompile(`(?im)^\s*(\d+)/tcp\s+ALLOW(?:\s+IN)?\s+(\d{1,3}(?:\.\d{1,3}){3})\b`)
	ufwAnyRuleRe  = regexp.MustCompile(`(?im)^\s*(\d+)/tcp\s+ALLOW(?:\s+IN)?\s+Anywhere\b`)
)

func (a *linuxPlatformAdapter) probeFirewall(ctx context.Context, port int) linuxFirewallProbe {
	wantPort := strconv.Itoa(port)
	if a.sandboxDir != "" {
		st, err := loadFakePlatformState(a.sandboxDir, "linux")
		if err != nil || st.FirewallActive == nil || !*st.FirewallActive || st.FirewallBackend == "" || st.FirewallBackend == "none" {
			return linuxFirewallProbe{peers: []string{}, statusReadable: true}
		}
		peers := slices.Clone(st.Peers)
		if peers == nil {
			peers = []string{}
		}
		_, hasMeta := a.loadPersistedFirewallMeta()
		portOpen := len(peers) > 0 || hasMeta || st.Running
		if meta, ok := a.loadPersistedFirewallMeta(); ok && meta.Port > 0 {
			portOpen = meta.Port == port
		}
		return linuxFirewallProbe{
			backend:        st.FirewallBackend,
			portOpen:       portOpen,
			peers:          peers,
			statusReadable: true,
		}
	}

	if _, err := a.exec.LookPath("ufw"); err == nil {
		res, err := a.exec.Run(ctx, ExecSpec{
			Program: "ufw",
			Args:    []string{"status"},
			Env:     cLocaleEnv,
			Timeout: 10 * time.Second,
		})
		if err == nil && res.ExitCode == 0 {
			if strings.Contains(strings.ToLower(res.Stdout), "status: active") {
				var peers []string
				for _, m := range ufwFromRuleRe.FindAllStringSubmatch(res.Stdout, -1) {
					if m[1] == wantPort && isV4(m[2]) && !slices.Contains(peers, m[2]) {
						peers = append(peers, m[2])
					}
				}
				anyOpen := false
				for _, m := range ufwAnyRuleRe.FindAllStringSubmatch(res.Stdout, -1) {
					if m[1] == wantPort {
						anyOpen = true
						break
					}
				}
				if peers == nil {
					peers = []string{}
				}
				return linuxFirewallProbe{
					backend:        "ufw",
					portOpen:       anyOpen || len(peers) > 0,
					peers:          peers,
					statusReadable: true,
				}
			}
			return linuxFirewallProbe{peers: []string{}, statusReadable: true}
		}
		if meta, ok := a.loadPersistedFirewallMeta(); ok && meta.Backend == "ufw" {
			peers := []string{}
			if meta.Port == port {
				peers = slices.Clone(meta.Peers)
			}
			return linuxFirewallProbe{
				backend:        "ufw",
				portOpen:       meta.Port == port,
				peers:          peers,
				statusReadable: false,
			}
		}
	}

	if _, err := a.exec.LookPath("firewall-cmd"); err == nil {
		stateRes, err := a.exec.Run(ctx, ExecSpec{
			Program: "firewall-cmd",
			Args:    []string{"--state"},
			Env:     cLocaleEnv,
			Timeout: 10 * time.Second,
		})
		if err == nil && stateRes.ExitCode == 0 {
			richRes, rErr := a.exec.Run(ctx, ExecSpec{
				Program: "firewall-cmd",
				Args:    []string{"--list-rich-rules"},
				Env:     cLocaleEnv,
				Timeout: 10 * time.Second,
			})
			if rErr == nil && richRes.ExitCode == 0 {
				var peers []string
				portAttr := `port="` + wantPort + `"`
				for _, line := range strings.Split(richRes.Stdout, "\n") {
					if !strings.Contains(line, portAttr) || !strings.Contains(line, "accept") {
						continue
					}
					if m := richRuleAddrRe.FindStringSubmatch(line); m != nil && isV4(m[1]) && !slices.Contains(peers, m[1]) {
						peers = append(peers, m[1])
					}
				}
				anyOpen := false
				if len(peers) == 0 {
					if pRes, pErr := a.exec.Run(ctx, ExecSpec{
						Program: "firewall-cmd",
						Args:    []string{"--query-port=" + wantPort + "/tcp"},
						Env:     cLocaleEnv,
						Timeout: 10 * time.Second,
					}); pErr == nil && pRes.ExitCode == 0 {
						anyOpen = true
					} else if port == 22 {
						if sRes, sErr := a.exec.Run(ctx, ExecSpec{
							Program: "firewall-cmd",
							Args:    []string{"--query-service=ssh"},
							Env:     cLocaleEnv,
							Timeout: 10 * time.Second,
						}); sErr == nil && sRes.ExitCode == 0 {
							anyOpen = true
						}
					}
				}
				if peers == nil {
					peers = []string{}
				}
				return linuxFirewallProbe{
					backend:        "firewalld",
					portOpen:       anyOpen || len(peers) > 0,
					peers:          peers,
					statusReadable: true,
				}
			}
			if meta, ok := a.loadPersistedFirewallMeta(); ok {
				peers := []string{}
				if meta.Port == port {
					peers = slices.Clone(meta.Peers)
				}
				return linuxFirewallProbe{
					backend:        "firewalld",
					portOpen:       meta.Port == port,
					peers:          peers,
					statusReadable: false,
				}
			}
			return linuxFirewallProbe{backend: "firewalld", portOpen: false, peers: []string{}, statusReadable: false}
		}
	}

	if meta, ok := a.loadPersistedFirewallMeta(); ok && meta.Port == port {
		return linuxFirewallProbe{
			backend:        meta.Backend,
			portOpen:       true,
			peers:          slices.Clone(meta.Peers),
			statusReadable: false,
		}
	}
	return linuxFirewallProbe{peers: []string{}, statusReadable: true}
}

func (a *linuxPlatformAdapter) Status(e *Engine) (LocalStatusPayload, error) {
	ctx := context.Background()
	cfgPath, err := a.sshdConfigPath()
	if err != nil {
		return LocalStatusPayload{}, err
	}
	cfgText, cfgErr := readTextOr(cfgPath, "")
	if cfgErr != nil && !errors.Is(cfgErr, os.ErrPermission) {
		return LocalStatusPayload{}, cfgErr
	}
	port := parseSshdPort(cfgText, 22)
	passwordLogin := parseSshdPasswordLogin(cfgText)

	unit, installed := a.detectUnit(ctx)
	running := false
	autostart := false
	if installed {
		running = a.isUnitActive(ctx, unit)
		if res, err := a.exec.Run(ctx, ExecSpec{
			Program: "systemctl",
			Args:    []string{"is-enabled", unit},
			Env:     cLocaleEnv,
			Timeout: 10 * time.Second,
		}); err == nil {
			state := strings.TrimSpace(res.Stdout)
			autostart = res.ExitCode == 0 || state == "enabled" || state == "enabled-runtime"
		}
	}

	computer := machineName()
	user := userName()
	ips := classifyLocalIPs()
	if a.sandboxDir != "" {
		if st, err := loadFakePlatformState(a.sandboxDir, "linux"); err == nil {
			computer = cmp.Or(st.Computer, computer)
			user = cmp.Or(st.User, user)
			if len(st.IPs) > 0 {
				ips = slices.Clone(st.IPs)
			}
		}
	}
	if ips == nil {
		ips = []LocalIP{}
	}

	fw := a.probeFirewall(ctx, port)
	peers := fw.peers
	if peers == nil {
		peers = []string{}
	}

	return LocalStatusPayload{
		Platform: "linux",
		Computer: computer,
		User:     user,
		IPs:      ips,
		Service: LocalService{
			Installed: installed,
			Running:   running,
			Autostart: &autostart,
			Port:      port,
		},
		PasswordLogin: passwordLogin,
		Peers:         peers,
		Keys:          a.loadAuthorizedKeys(e),
	}, nil
}

func (a *linuxPlatformAdapter) LocalCheck(e *Engine) WebResponse {
	ctx := context.Background()
	r := NewReport()
	r.Role = "accept"
	r.Action = "check"
	r.Executed = true

	port, err := a.readConfiguredPort()
	if err != nil {
		return WebError(500, "INTERNAL", "本机服务暂时无法处理此请求。", nil)
	}
	unit, installed := a.detectUnit(ctx)
	running := false
	autostart := false
	if installed {
		running = a.isUnitActive(ctx, unit)
		if res, err := a.exec.Run(ctx, ExecSpec{
			Program: "systemctl",
			Args:    []string{"is-enabled", unit},
			Env:     cLocaleEnv,
			Timeout: 10 * time.Second,
		}); err == nil {
			state := strings.TrimSpace(res.Stdout)
			autostart = res.ExitCode == 0 || state == "enabled" || state == "enabled-runtime"
		}
	}

	switch {
	case !installed:
		r.Add("SSH 服务", "FAIL", "未安装 OpenSSH Server（sshd）", "")
	case !running:
		r.Add("SSH 服务", "FAIL", "sshd 未运行", "")
	default:
		autoText := "手动启动"
		if autostart {
			autoText = "自动启动"
		}
		r.Add("SSH 服务", "PASS", "sshd · "+autoText, "")
	}

	fw := a.probeFirewall(ctx, port)
	a.addPortAndKeyCheckRows(r, port, installed && running, func(rep *Report) {
		switch fw.backend {
		case "ufw", "firewalld":
			if fw.portOpen {
				rep.Add("防火墙规则", "PASS", fmt.Sprintf("%s TCP %d", fw.backend, port), "")
			} else if !fw.statusReadable {
				rep.Add("防火墙规则", "FAIL", fmt.Sprintf("%s 状态需提权确认或尚未放行 TCP %d", fw.backend, port), "")
			} else {
				rep.Add("防火墙规则", "FAIL", fmt.Sprintf("%s 尚未放行 TCP %d", fw.backend, port), "")
			}
		default:
			rep.Add("防火墙规则", "PASS", "未启用 ufw / firewalld", "")
		}
	})
	return WebJSON(200, r)
}

func (*linuxPlatformAdapter) OpenSystemSettings() WebResponse {
	return WebJSON(200, ActionAck{OK: true})
}

func (*linuxPlatformAdapter) NeedsAdminForWeb(action string) bool {
	switch action {
	case "setup", "revoke":
		return false
	default:
		return true
	}
}

func (a *linuxPlatformAdapter) RunElevatedCLI(ctx context.Context, args []string, role, action string) WebResponse {
	return runWithElevatedReportFile(ctx, args, role, action, false, func(ctx context.Context, exePath string, fullArgs []string, reportPath string) *WebResponse {
		var spec ExecSpec
		tool := ""
		if a.hasDisplay() {
			if pkexecBin, lookErr := a.exec.LookPath("pkexec"); lookErr == nil && pkexecBin != "" {
				tool = "pkexec"
				spec = ExecSpec{
					Program: pkexecBin,
					Args:    append([]string{exePath}, fullArgs...),
					Timeout: 2 * time.Minute,
				}
			}
		}
		if spec.Program == "" {
			sudoBin, lookErr := a.exec.LookPath("sudo")
			if lookErr != nil || sudoBin == "" {
				res := elevationFailureResponse(role, action, "找不到可用的提权工具（pkexec 或 sudo），请在终端使用 root 权限执行相同命令。", false)
				return &res
			}
			tool = "sudo"
			spec = ExecSpec{
				Program: sudoBin,
				Args:    append([]string{"-n", "--", exePath}, fullArgs...),
				Timeout: 2 * time.Minute,
			}
		}

		res, runErr := a.exec.Run(ctx, spec)
		if ctx.Err() != nil {
			errRes := WebError(500, "INTERNAL", "本机服务暂时无法处理此请求。", nil)
			return &errRes
		}
		if raw, readErr := readElevatedReportFile(reportPath); readErr == nil {
			reportRes := webReportResponse(raw)
			return &reportRes
		}
		if runErr != nil || res.ExitCode != 0 {
			if tool == "pkexec" && res.ExitCode == 126 {
				cancelRes := uacCancelledResponse(role, action)
				return &cancelRes
			}
			detail := "无法自动完成管理员提权，请在终端使用 sudo 执行相同命令。"
			if tool == "pkexec" {
				detail = "图形提权代理不可用或提权失败，请在终端使用 sudo 执行相同命令。"
			} else if tool == "sudo" {
				detail = "当前无免密 sudo 权限，请在终端使用 sudo 执行相同命令。"
			}
			failRes := elevationFailureResponse(role, action, detail, false)
			return &failRes
		}
		return nil
	})
}

func (a *linuxPlatformAdapter) ManagedRestorePaths(*Engine) ([]string, []string, error) {
	cfgPath, err := a.sshdConfigPath()
	if err != nil {
		return nil, nil, err
	}
	return []string{cfgPath}, []string{a.authorizedKeysPath()}, nil
}

func (a *linuxPlatformAdapter) AfterRestore(e *Engine, m *manifest) (bool, error) {
	ctx := context.Background()
	cfgPath, err := a.sshdConfigPath()
	if err != nil {
		return true, err
	}
	a.syncRestoredAuthorizedKeys(ctx, e, m)
	if slices.ContainsFunc(m.Files, func(f manifestFile) bool { return samePath(f.Path, cfgPath) }) && exists(cfgPath) {
		if sshdBin := a.sshdBinary(); sshdBin != "" {
			ensureLinuxSshdPrivSepDir(a.sandboxDir)
			res, runErr := a.exec.Run(ctx, ExecSpec{Program: sshdBin, Args: []string{"-t", "-f", cfgPath}, Timeout: 20 * time.Second})
			if _, checkErr := requireSuccess(res, runErr, "已恢复文件，但 sshd 配置校验失败"); checkErr != nil {
				return true, checkErr
			}
		}
		unit, installed := a.detectUnit(ctx)
		if installed && a.isUnitActive(ctx, unit) {
			res, runErr := a.exec.Run(ctx, ExecSpec{
				Program: "systemctl",
				Args:    []string{"restart", unit},
				Env:     cLocaleEnv,
				Timeout: 30 * time.Second,
			})
			if _, rErr := requireSuccess(res, runErr, "重启 "+unit); rErr != nil {
				return true, rErr
			}
		}
	}
	return true, nil
}

func (a *linuxPlatformAdapter) validateAndWriteSshdConfig(ctx context.Context, cfgPath, updated string) error {
	sshdBin := a.sshdBinary()
	var check func(context.Context, string) error
	if sshdBin != "" {
		check = func(c context.Context, candidate string) error {
			res, runErr := a.exec.Run(c, ExecSpec{Program: sshdBin, Args: []string{"-t", "-f", candidate}, Timeout: 20 * time.Second})
			_, err := requireSuccess(res, runErr, "候选 sshd 配置校验")
			return err
		}
	}
	return validateAndWriteSshdConfigFile(ctx, cfgPath, updated, a.sandboxDir, check)
}

func (a *linuxPlatformAdapter) rollbackSshdAndRestart(ctx context.Context, e *Engine, unit string, restart bool) {
	e.rollback(false)
	if restart && unit != "" {
		_, _ = a.exec.Run(ctx, ExecSpec{
			Program: "systemctl",
			Args:    []string{"restart", unit},
			Env:     cLocaleEnv,
			Timeout: 30 * time.Second,
		})
	}
}

func (a *linuxPlatformAdapter) applyFirewallPeers(ctx context.Context, port int, peers []string) (string, error) {
	fw := a.probeFirewall(ctx, port)
	portText := strconv.Itoa(port)
	switch fw.backend {
	case "ufw":
		if len(peers) == 0 {
			for _, oldIP := range fw.peers {
				_, _ = a.exec.Run(ctx, ExecSpec{
					Program: "ufw",
					Args:    []string{"delete", "allow", "from", oldIP, "to", "any", "port", portText, "proto", "tcp"},
					Env:     cLocaleEnv,
					Timeout: 20 * time.Second,
				})
			}
			res, runErr := a.exec.Run(ctx, ExecSpec{
				Program: "ufw",
				Args:    []string{"allow", portText + "/tcp"},
				Env:     cLocaleEnv,
				Timeout: 20 * time.Second,
			})
			if _, err := requireSuccess(res, runErr, "ufw 放行端口"); err != nil {
				return "", err
			}
			a.savePersistedFirewallMeta("ufw", port, []string{})
			return fmt.Sprintf("已通过 ufw 放行 TCP %d（同网络任何电脑）", port), nil
		}
		_, _ = a.exec.Run(ctx, ExecSpec{
			Program: "ufw",
			Args:    []string{"delete", "allow", portText + "/tcp"},
			Env:     cLocaleEnv,
			Timeout: 20 * time.Second,
		})
		for _, oldIP := range fw.peers {
			if !slices.Contains(peers, oldIP) {
				_, _ = a.exec.Run(ctx, ExecSpec{
					Program: "ufw",
					Args:    []string{"delete", "allow", "from", oldIP, "to", "any", "port", portText, "proto", "tcp"},
					Env:     cLocaleEnv,
					Timeout: 20 * time.Second,
				})
			}
		}
		for _, ip := range peers {
			res, runErr := a.exec.Run(ctx, ExecSpec{
				Program: "ufw",
				Args:    []string{"allow", "from", ip, "to", "any", "port", portText, "proto", "tcp"},
				Env:     cLocaleEnv,
				Timeout: 20 * time.Second,
			})
			if _, err := requireSuccess(res, runErr, "ufw 放行来源 "+ip); err != nil {
				return "", err
			}
		}
		a.savePersistedFirewallMeta("ufw", port, peers)
		return fmt.Sprintf("已通过 ufw 放行 TCP %d（仅允许 %s）", port, strings.Join(peers, ", ")), nil

	case "firewalld":
		if len(peers) == 0 {
			for _, oldIP := range fw.peers {
				rule := fmt.Sprintf(`rule family="ipv4" source address="%s" port port="%s" protocol="tcp" accept`, oldIP, portText)
				_, _ = a.exec.Run(ctx, ExecSpec{
					Program: "firewall-cmd",
					Args:    []string{"--permanent", "--remove-rich-rule=" + rule},
					Env:     cLocaleEnv,
					Timeout: 20 * time.Second,
				})
			}
			res, runErr := a.exec.Run(ctx, ExecSpec{
				Program: "firewall-cmd",
				Args:    []string{"--permanent", "--add-port=" + portText + "/tcp"},
				Env:     cLocaleEnv,
				Timeout: 20 * time.Second,
			})
			if _, err := requireSuccess(res, runErr, "firewalld 放行端口"); err != nil {
				return "", err
			}
			relRes, relErr := a.exec.Run(ctx, ExecSpec{
				Program: "firewall-cmd",
				Args:    []string{"--reload"},
				Env:     cLocaleEnv,
				Timeout: 20 * time.Second,
			})
			if _, err := requireSuccess(relRes, relErr, "firewalld 重载"); err != nil {
				return "", err
			}
			a.savePersistedFirewallMeta("firewalld", port, []string{})
			return fmt.Sprintf("已通过 firewalld 放行 TCP %d（同网络任何电脑）", port), nil
		}
		_, _ = a.exec.Run(ctx, ExecSpec{
			Program: "firewall-cmd",
			Args:    []string{"--permanent", "--remove-port=" + portText + "/tcp"},
			Env:     cLocaleEnv,
			Timeout: 20 * time.Second,
		})
		for _, oldIP := range fw.peers {
			if !slices.Contains(peers, oldIP) {
				rule := fmt.Sprintf(`rule family="ipv4" source address="%s" port port="%s" protocol="tcp" accept`, oldIP, portText)
				_, _ = a.exec.Run(ctx, ExecSpec{
					Program: "firewall-cmd",
					Args:    []string{"--permanent", "--remove-rich-rule=" + rule},
					Env:     cLocaleEnv,
					Timeout: 20 * time.Second,
				})
			}
		}
		for _, ip := range peers {
			rule := fmt.Sprintf(`rule family="ipv4" source address="%s" port port="%s" protocol="tcp" accept`, ip, portText)
			res, runErr := a.exec.Run(ctx, ExecSpec{
				Program: "firewall-cmd",
				Args:    []string{"--permanent", "--add-rich-rule=" + rule},
				Env:     cLocaleEnv,
				Timeout: 20 * time.Second,
			})
			if _, err := requireSuccess(res, runErr, "firewalld 放行来源 "+ip); err != nil {
				return "", err
			}
		}
		relRes, relErr := a.exec.Run(ctx, ExecSpec{
			Program: "firewall-cmd",
			Args:    []string{"--reload"},
			Env:     cLocaleEnv,
			Timeout: 20 * time.Second,
		})
		if _, err := requireSuccess(relRes, relErr, "firewalld 重载"); err != nil {
			return "", err
		}
		a.savePersistedFirewallMeta("firewalld", port, peers)
		return fmt.Sprintf("已通过 firewalld 放行 TCP %d（仅允许 %s）", port, strings.Join(peers, ", ")), nil

	default:
		a.savePersistedFirewallMeta("none", port, peers)
		return "未检测到活动中的 ufw 或 firewalld，无需额外放行规则", nil
	}
}

func (a *linuxPlatformAdapter) PlanAccept(e *Engine, o *Options) ([]string, bool, error) {
	switch o.Action {
	case "status", "check":
		return nil, true, nil
	case "export":
		return nil, true, usage("accept export 仅适用于 Windows 被连接端。")
	case "serve":
		e.needsAdmin = true
		port, err := portOf(o)
		if err != nil {
			return nil, true, err
		}
		if !o.Has("port") {
			if configuredPort, pErr := a.readConfiguredPort(); pErr == nil && configuredPort > 0 {
				port = configuredPort
			}
		}
		return []string{
			fmt.Sprintf("启动本机 SSH 服务（端口 %d）", port),
			fmt.Sprintf("放行本机防火墙 TCP %d（若启用了 ufw / firewalld）", port),
		}, true, nil
	case "stop":
		e.needsAdmin = true
		return []string{"停止本机 SSH 服务"}, true, nil
	case "autostart":
		e.needsAdmin = true
		enabled, err := boolOption(o, "enabled")
		if err != nil {
			return nil, true, err
		}
		if enabled {
			return []string{"将 SSH 服务设为开机自动启动"}, true, nil
		}
		return []string{"将 SSH 服务改为手动启动（重启后不自动开启）"}, true, nil
	case "password-login":
		e.needsAdmin = true
		enabled, err := boolOption(o, "enabled")
		if err != nil {
			return nil, true, err
		}
		if !enabled && len(a.loadAuthorizedKeys(e)) == 0 {
			e.Report.Add("密码登录", "FAIL", "目前没有免密钥匙，关闭密码登录后任何电脑都无法连入本机。请先添加至少一把钥匙。", "")
			e.Report.Meta.Set("needsAdmin", true)
			e.Report.Meta.Set("reason", "NO_AUTHORIZED_KEYS")
			return nil, true, nil
		}
		directive := "PasswordAuthentication no"
		if enabled {
			directive = "PasswordAuthentication yes"
		}
		return []string{
			fmt.Sprintf("sshd_config：%s（先自动备份）", directive),
			"重启 SSH 服务",
		}, true, nil
	case "firewall":
		e.needsAdmin = true
		peers, err := parseFirewallPeersOption(o)
		if err != nil {
			return nil, true, err
		}
		port, err := a.readConfiguredPort()
		if err != nil {
			return nil, true, err
		}
		if port < 1 || port > 65535 {
			port = 22
		}
		scope := "同网络任何电脑"
		if len(peers) > 0 {
			scope = "仅允许 " + strings.Join(peers, ", ")
		}
		return []string{fmt.Sprintf("更新本机防火墙 TCP %d 放行范围（%s）", port, scope)}, true, nil
	case "port":
		e.needsAdmin = true
		if !o.Has("port") {
			return nil, true, usage("端口范围 1–65535。").withField("port")
		}
		port, err := portOf(o)
		if err != nil {
			return nil, true, err
		}
		return []string{
			fmt.Sprintf("sshd_config：Port %d（先自动备份并校验语法）", port),
			fmt.Sprintf("更新防火墙放行 TCP %d", port),
			"重启 SSH 服务（已配对设备需同步改端口）",
		}, true, nil
	case "setup":
		if isLocalKeyOnlySetup(o) {
			steps, err := a.planUnixKeySetup(e, o)
			return steps, true, err
		}
		return nil, true, usage("Linux 上 accept setup 仅支持管理当前账号的授权钥匙（--public-key-file），不支持 --peer-ip / --user 跨账号配置。")
	case "revoke":
		steps, err := a.planUnixKeyRevoke(e, o)
		return steps, true, err
	}
	return nil, false, nil
}

func (a *linuxPlatformAdapter) ApplyAccept(e *Engine, o *Options) (bool, error) {
	ctx := context.Background()
	switch o.Action {
	case "status":
		st, err := a.Status(e)
		if err != nil {
			return true, err
		}
		e.Payload = st
		return true, nil

	case "check":
		return true, copyLocalCheckToReport(a.LocalCheck(e), e.Report)

	case "export":
		return true, usage("accept export 仅适用于 Windows 被连接端。")

	case "serve":
		if err := requireAdmin(); err != nil {
			return true, err
		}
		e.Report.Meta.Set("needsAdmin", true)
		unit, installed := a.detectUnit(ctx)
		if !installed {
			return true, errors.New("未检测到本机 OpenSSH 服务（sshd / ssh），请先使用发行版包管理器安装 openssh-server。")
		}
		cfgPath, err := a.sshdConfigPath()
		if err != nil {
			return true, err
		}
		cfgText, err := readTextOr(cfgPath, "")
		if err != nil {
			return true, err
		}
		oldPort := parseSshdPort(cfgText, 22)
		port := oldPort
		if o.Has("port") {
			port, err = portOf(o)
			if err != nil {
				return true, err
			}
		}
		var peers []string
		if peer := strings.TrimSpace(o.Get("peer-ip", "")); peer != "" {
			peers = []string{peer}
		} else {
			peers = a.probeFirewall(ctx, oldPort).peers
		}

		wasRunning := a.isUnitActive(ctx, unit)
		portChanged := exists(cfgPath) && oldPort != port
		runSteps := func() error {
			if portChanged {
				if err := e.snap.track(cfgPath); err != nil {
					return err
				}
				if err := a.validateAndWriteSshdConfig(ctx, cfgPath, setSshdPort(cfgText, port)); err != nil {
					return err
				}
			}
			if _, err := a.applyFirewallPeers(ctx, port, peers); err != nil {
				return err
			}
			verb := "start"
			if wasRunning && portChanged {
				verb = "restart"
			}
			res, runErr := a.exec.Run(ctx, ExecSpec{
				Program: "systemctl",
				Args:    []string{verb, unit},
				Env:     cLocaleEnv,
				Timeout: 30 * time.Second,
			})
			_, err := requireSuccess(res, runErr, verb+" "+unit)
			return err
		}
		if portChanged {
			if err := e.begin("启动本机 SSH 服务", fmt.Sprintf("开启本机 SSH 服务（端口 %d）", port)); err != nil {
				return true, err
			}
			if err := runSteps(); err != nil {
				a.rollbackSshdAndRestart(ctx, e, unit, wasRunning)
				return true, err
			}
		} else if err := runSteps(); err != nil {
			return true, err
		}
		e.Report.Add("SSH 服务", "PASS", "SSH 服务已开启", "")
		return true, nil

	case "stop":
		if err := requireAdmin(); err != nil {
			return true, err
		}
		e.Report.Meta.Set("needsAdmin", true)
		unit, installed := a.detectUnit(ctx)
		if !installed {
			return true, errors.New("未检测到本机 OpenSSH 服务。")
		}
		res, runErr := a.exec.Run(ctx, ExecSpec{
			Program: "systemctl",
			Args:    []string{"stop", unit},
			Env:     cLocaleEnv,
			Timeout: 30 * time.Second,
		})
		if _, err := requireSuccess(res, runErr, "停止 "+unit); err != nil {
			return true, err
		}
		e.Report.Add("SSH 服务", "PASS", "SSH 服务已停止", "")
		return true, nil

	case "autostart":
		if err := requireAdmin(); err != nil {
			return true, err
		}
		e.Report.Meta.Set("needsAdmin", true)
		enabled, err := boolOption(o, "enabled")
		if err != nil {
			return true, err
		}
		unit, installed := a.detectUnit(ctx)
		if !installed {
			return true, errors.New("未检测到本机 OpenSSH 服务。")
		}
		verb, detail := "disable", "已关闭开机自动启动"
		if enabled {
			verb, detail = "enable", "已设为开机自动启动"
		}
		res, runErr := a.exec.Run(ctx, ExecSpec{
			Program: "systemctl",
			Args:    []string{verb, unit},
			Env:     cLocaleEnv,
			Timeout: 30 * time.Second,
		})
		if _, err := requireSuccess(res, runErr, "配置 "+unit+" 开机自启"); err != nil {
			return true, err
		}
		e.Report.Add("开机自启", "PASS", detail, "")
		return true, nil

	case "password-login":
		if err := requireAdmin(); err != nil {
			return true, err
		}
		e.Report.Meta.Set("needsAdmin", true)
		enabled, err := boolOption(o, "enabled")
		if err != nil {
			return true, err
		}
		if !enabled && len(a.loadAuthorizedKeys(e)) == 0 {
			e.Report.Add("密码登录", "FAIL", "目前没有免密钥匙，关闭密码登录后任何电脑都无法连入本机。请先添加至少一把钥匙。", "")
			e.Report.Meta.Set("reason", "NO_AUTHORIZED_KEYS")
			return true, nil
		}
		cfgPath, err := a.sshdConfigPath()
		if err != nil {
			return true, err
		}
		what, passDetail := "关闭本机密码登录", "已关闭本机密码登录"
		if enabled {
			what, passDetail = "开启本机密码登录", "已开启本机密码登录"
		}
		if err := e.begin("修改本机密码登录", what); err != nil {
			return true, err
		}
		unit, installed := a.detectUnit(ctx)
		wasRunning := installed && a.isUnitActive(ctx, unit)
		err = func() error {
			if err := e.snap.track(cfgPath); err != nil {
				return err
			}
			text, err := readTextOr(cfgPath, "")
			if err != nil {
				return err
			}
			updated := setSshdPasswordLogin(text, enabled)
			if err := a.validateAndWriteSshdConfig(ctx, cfgPath, updated); err != nil {
				return err
			}
			if wasRunning {
				res, runErr := a.exec.Run(ctx, ExecSpec{
					Program: "systemctl",
					Args:    []string{"restart", unit},
					Env:     cLocaleEnv,
					Timeout: 30 * time.Second,
				})
				if _, err := requireSuccess(res, runErr, "重启 "+unit); err != nil {
					return err
				}
			}
			e.Report.Add("密码登录", "PASS", passDetail, "")
			return nil
		}()
		if err != nil {
			a.rollbackSshdAndRestart(ctx, e, unit, wasRunning)
			return true, err
		}
		return true, nil

	case "firewall":
		if err := requireAdmin(); err != nil {
			return true, err
		}
		e.Report.Meta.Set("needsAdmin", true)
		peers, err := parseFirewallPeersOption(o)
		if err != nil {
			return true, err
		}
		port, err := a.readConfiguredPort()
		if err != nil {
			return true, err
		}
		if port < 1 || port > 65535 {
			port = 22
		}
		detail, err := a.applyFirewallPeers(ctx, port, peers)
		if err != nil {
			return true, err
		}
		e.Report.Add("防火墙规则", "PASS", detail, "")
		return true, nil

	case "port":
		if err := requireAdmin(); err != nil {
			return true, err
		}
		e.Report.Meta.Set("needsAdmin", true)
		port, err := portOf(o)
		if err != nil {
			return true, err
		}
		cfgPath, err := a.sshdConfigPath()
		if err != nil {
			return true, err
		}
		cfgText, err := readTextOr(cfgPath, "")
		if err != nil {
			return true, err
		}
		oldPort := parseSshdPort(cfgText, 22)
		prevPeers := a.probeFirewall(ctx, oldPort).peers
		what := fmt.Sprintf("修改本机 SSH 端口为 %d", port)
		if err := e.begin("修改本机 SSH 端口", what); err != nil {
			return true, err
		}
		unit, installed := a.detectUnit(ctx)
		wasRunning := installed && a.isUnitActive(ctx, unit)
		err = func() error {
			if err := e.snap.track(cfgPath); err != nil {
				return err
			}
			updated := setSshdPort(dropStaleListen(cfgText, localIPs()), port)
			if err := a.validateAndWriteSshdConfig(ctx, cfgPath, updated); err != nil {
				return err
			}
			if _, err := a.applyFirewallPeers(ctx, port, prevPeers); err != nil {
				return err
			}
			if wasRunning {
				res, runErr := a.exec.Run(ctx, ExecSpec{
					Program: "systemctl",
					Args:    []string{"restart", unit},
					Env:     cLocaleEnv,
					Timeout: 30 * time.Second,
				})
				if _, err := requireSuccess(res, runErr, "重启 "+unit); err != nil {
					return err
				}
			}
			e.Report.Add("端口", "PASS", fmt.Sprintf("已切换到端口 %d", port), "")
			return nil
		}()
		if err != nil {
			a.rollbackSshdAndRestart(ctx, e, unit, wasRunning)
			return true, err
		}
		return true, nil

	case "setup":
		if isLocalKeyOnlySetup(o) {
			return true, a.applyAddKey(ctx, e, o)
		}
		return true, usage("Linux 上 accept setup 仅支持管理当前账号的授权钥匙（--public-key-file），不支持 --peer-ip / --user 跨账号配置。")

	case "revoke":
		return true, a.applyRevokeKey(ctx, e, o)
	}
	return false, nil
}

func (*linuxPlatformAdapter) PlanConnect(_ *Engine, o *Options) ([]string, bool, error) {
	if o.Action == "agent" {
		return nil, true, usage("connect agent 仅用于管理 Windows ssh-agent 系统服务；在 Linux 请直接在终端运行 ssh-add。")
	}
	return nil, false, nil
}

func (*linuxPlatformAdapter) ApplyConnect(_ *Engine, o *Options) (bool, error) {
	if o.Action == "agent" {
		return true, usage("connect agent 仅用于管理 Windows ssh-agent 系统服务；在 Linux 请直接在终端运行 ssh-add。")
	}
	return false, nil
}
