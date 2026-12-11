package engine

import (
	"cmp"
	"context"
	"errors"
	"os"
	"slices"
	"strings"
	"time"
)

const macSystemSettingsURL = "x-apple.systempreferences:com.apple.Sharing-Settings.extension"

type macosPlatformAdapter struct {
	unixPlatformBase
}

func newMacOSPlatformAdapter(exec CommandExecutor, sandboxDir string, paths Paths) *macosPlatformAdapter {
	return &macosPlatformAdapter{
		unixPlatformBase: unixPlatformBase{
			exec:         exec,
			sandboxDir:   sandboxDir,
			paths:        paths,
			platformName: "macos",
		},
	}
}

func (*macosPlatformAdapter) Name() string { return "macos" }

func (a *macosPlatformAdapter) isRemoteLoginRunning(ctx context.Context) bool {
	res, err := a.exec.Run(ctx, ExecSpec{
		Program: "launchctl",
		Args:    []string{"print", "system/com.openssh.sshd"},
		Env:     cLocaleEnv,
		Timeout: 10 * time.Second,
	})
	if err != nil || res.ExitCode != 0 {
		return false
	}
	for _, line := range strings.Split(res.Stdout, "\n") {
		if strings.TrimSpace(line) == "state = running" {
			return true
		}
	}
	return false
}

func (a *macosPlatformAdapter) Status(e *Engine) (LocalStatusPayload, error) {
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
	running := a.isRemoteLoginRunning(ctx)

	computer := machineName()
	user := userName()
	ips := classifyLocalIPs()
	installed := true
	if a.sandboxDir != "" {
		if st, sErr := loadFakePlatformState(a.sandboxDir, "macos"); sErr == nil {
			computer = cmp.Or(st.Computer, computer)
			user = cmp.Or(st.User, user)
			if len(st.IPs) > 0 {
				ips = slices.Clone(st.IPs)
			}
			if st.Installed != nil {
				installed = *st.Installed
			}
		}
	}
	if ips == nil {
		ips = []LocalIP{}
	}

	return LocalStatusPayload{
		Platform: "macos",
		Computer: computer,
		User:     user,
		IPs:      ips,
		Service: LocalService{
			Installed: installed,
			Running:   running,
			Port:      port,
			ManagedBy: "system-settings",
		},
		PasswordLogin: passwordLogin,
		Peers:         []string{},
		Keys:          a.loadAuthorizedKeys(e),
	}, nil
}

func (a *macosPlatformAdapter) LocalCheck(e *Engine) WebResponse {
	ctx := context.Background()
	r := NewReport()
	r.Role = "accept"
	r.Action = "check"
	r.Executed = true

	port, err := a.readConfiguredPort()
	if err != nil {
		return WebError(500, "INTERNAL", "本机服务暂时无法处理此请求。", nil)
	}
	running := a.isRemoteLoginRunning(ctx)
	if running {
		r.Add("SSH 服务", "PASS", "远程登录已开启（系统设置托管）", "")
	} else {
		r.Add("SSH 服务", "FAIL", "远程登录未开启（请在系统设置 → 共享中打开）", "")
	}

	a.addPortAndKeyCheckRows(r, port, running, func(rep *Report) {
		rep.Add("防火墙规则", "PASS", "由 macOS 系统设置托管", "")
	})
	return WebJSON(200, r)
}

func (a *macosPlatformAdapter) OpenSystemSettings() WebResponse {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	openBin := "open"
	if found, err := a.exec.LookPath("open"); err == nil && found != "" {
		openBin = found
	}
	res, err := a.exec.Run(ctx, ExecSpec{
		Program: openBin,
		Args:    []string{macSystemSettingsURL},
		Timeout: 10 * time.Second,
	})
	if err != nil || res.ExitCode != 0 {
		return WebError(500, "INTERNAL", "本机服务暂时无法处理此请求。", nil)
	}
	return WebJSON(200, ActionAck{OK: true})
}

func (*macosPlatformAdapter) NeedsAdminForWeb(string) bool {
	return false
}

func (*macosPlatformAdapter) RunElevatedCLI(_ context.Context, args []string, _, _ string) WebResponse {
	return runCommandJSON(append(slices.Clone(args), "--apply", "--json"))
}

func (a *macosPlatformAdapter) ManagedRestorePaths(*Engine) ([]string, []string, error) {
	return nil, []string{a.authorizedKeysPath()}, nil
}

func (a *macosPlatformAdapter) AfterRestore(e *Engine, m *manifest) (bool, error) {
	a.syncRestoredAuthorizedKeys(context.Background(), e, m)
	return true, nil
}

func populateMacSystemSettingsGuidance(e *Engine) {
	e.needsAdmin = false
	e.Report.Executed = false
	e.Report.Meta.Set("managedBy", "system-settings")
	e.Report.Meta.Set("needsAdmin", false)
	e.Report.Add(
		"系统设置引导",
		"FAIL",
		"macOS 不允许第三方程序直接修改远程登录或系统服务设置，请打开「系统设置 → 通用 → 共享 → 远程登录」手动操作。",
		"打开「系统设置 → 通用 → 共享 → 远程登录」",
	)
}

func validateMacGuidedActionInputs(o *Options) error {
	switch o.Action {
	case "autostart", "password-login":
		_, err := boolOption(o, "enabled")
		return err
	case "firewall":
		_, err := parseFirewallPeersOption(o)
		return err
	case "port":
		if !o.Has("port") {
			return usage("端口范围 1–65535。").withField("port")
		}
		_, err := portOf(o)
		return err
	case "setup":
		for _, k := range []string{"peer-ip", "user"} {
			if _, err := o.Need(k); err != nil {
				return err
			}
		}
		return nil
	}
	return nil
}

func (a *macosPlatformAdapter) PlanAccept(e *Engine, o *Options) ([]string, bool, error) {
	switch o.Action {
	case "status", "check":
		return nil, true, nil
	case "export":
		return nil, true, usage("accept export 仅适用于 Windows 被连接端。")
	case "serve", "stop", "autostart", "password-login", "firewall", "port":
		if err := validateMacGuidedActionInputs(o); err != nil {
			return nil, true, err
		}
		populateMacSystemSettingsGuidance(e)
		return nil, true, nil
	case "setup":
		if isLocalKeyOnlySetup(o) {
			steps, err := a.planUnixKeySetup(e, o)
			return steps, true, err
		}
		if err := validateMacGuidedActionInputs(o); err != nil {
			return nil, true, err
		}
		populateMacSystemSettingsGuidance(e)
		return nil, true, nil
	case "revoke":
		steps, err := a.planUnixKeyRevoke(e, o)
		return steps, true, err
	}
	return nil, false, nil
}

func (a *macosPlatformAdapter) ApplyAccept(e *Engine, o *Options) (bool, error) {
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
	case "serve", "stop", "autostart", "password-login", "firewall", "port":
		populateMacSystemSettingsGuidance(e)
		return true, nil
	case "setup":
		if isLocalKeyOnlySetup(o) {
			return true, a.applyAddKey(ctx, e, o)
		}
		populateMacSystemSettingsGuidance(e)
		return true, nil
	case "revoke":
		return true, a.applyRevokeKey(ctx, e, o)
	}
	return false, nil
}

func (*macosPlatformAdapter) PlanConnect(_ *Engine, o *Options) ([]string, bool, error) {
	if o.Action == "agent" {
		return nil, true, usage("connect agent 仅用于管理 Windows ssh-agent 系统服务；在 macOS 请直接在终端运行 ssh-add。")
	}
	return nil, false, nil
}

func (*macosPlatformAdapter) ApplyConnect(_ *Engine, o *Options) (bool, error) {
	if o.Action == "agent" {
		return true, usage("connect agent 仅用于管理 Windows ssh-agent 系统服务；在 macOS 请直接在终端运行 ssh-add。")
	}
	return false, nil
}
