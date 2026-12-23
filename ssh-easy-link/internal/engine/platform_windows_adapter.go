package engine

import (
	"context"
	"slices"
	"time"
)

type windowsPlatformAdapter struct{}

func (windowsPlatformAdapter) Name() string { return "windows" }

func (windowsPlatformAdapter) Status(e *Engine) (LocalStatusPayload, error) {
	return e.windowsLocalStatus()
}

func (windowsPlatformAdapter) LocalCheck(e *Engine) WebResponse {
	return e.windowsLocalCheck()
}

func (windowsPlatformAdapter) OpenSystemSettings() WebResponse {
	return WebJSON(200, ActionAck{OK: true})
}

func (windowsPlatformAdapter) NeedsAdminForWeb(string) bool {
	return true
}

func (windowsPlatformAdapter) RunElevatedCLI(ctx context.Context, args []string, role, action string) WebResponse {
	return RunElevatedCLI(ctx, args, role, action)
}

func (windowsPlatformAdapter) ManagedRestorePaths(e *Engine) ([]string, []string, error) {
	if sandboxDir := localSandboxDir(); sandboxDir != "" {
		st, err := loadOrInitSandboxState(sandboxDir)
		if err != nil {
			return nil, nil, err
		}
		return []string{st.SshdConfigPath, st.AdminKeysPath}, nil, nil
	}
	adminPaths := []string{e.host.adminKeysFile()}
	service, err := e.host.service()
	if err != nil {
		return nil, nil, err
	}
	if service != nil && service.config != "" {
		adminPaths = append(adminPaths, service.config)
	}
	adminPaths = append(adminPaths, e.host.profileKeyFiles()...)
	return adminPaths, nil, nil
}

func (windowsPlatformAdapter) InboundAuthPaths(e *Engine) (string, string, error) {
	if sandboxDir := localSandboxDir(); sandboxDir != "" {
		st, err := loadOrInitSandboxState(sandboxDir)
		if err != nil {
			return "", "", err
		}
		return st.SshdConfigPath, st.AdminKeysPath, nil
	}
	service, err := e.host.service()
	if err != nil {
		service = nil
	}
	cfgPath := ""
	if service != nil {
		cfgPath = service.config
	}
	return cfgPath, e.prodAuthorizedKeysPath(), nil
}

func (windowsPlatformAdapter) AfterRestore(e *Engine, m *manifest) (bool, error) {
	if sandboxDir := localSandboxDir(); sandboxDir != "" {
		st, err := loadOrInitSandboxState(sandboxDir)
		if err != nil {
			return true, err
		}
		if slices.ContainsFunc(m.Files, func(f manifestFile) bool { return samePath(f.Path, st.SshdConfigPath) }) {
			if cfgText, err := readTextOr(st.SshdConfigPath, ""); err == nil {
				st.Port = parseSshdPort(cfgText, st.Port)
				_ = saveSandboxState(sandboxDir, st)
			}
		}
		if slices.ContainsFunc(m.Files, func(f manifestFile) bool { return samePath(f.Path, st.AdminKeysPath) }) {
			e.syncSandboxKeyMetaFromFile(sandboxDir, st)
		}
		return true, nil
	}
	if prodKeys := e.prodAuthorizedKeysPath(); slices.ContainsFunc(m.Files, func(f manifestFile) bool { return samePath(f.Path, prodKeys) }) {
		e.syncProdKeyMetaFromFile(prodKeys, "", LocalKey{})
	}
	for _, rule := range m.CreatedRules {
		if err := e.host.removeRule(rule); err != nil {
			return true, err
		}
	}
	service, err := e.host.service()
	if err != nil {
		return true, err
	}
	if service != nil && slices.ContainsFunc(m.Files, func(f manifestFile) bool { return samePath(f.Path, service.config) }) {
		if _, err := e.runner.Must("已恢复文件，但 sshd 配置校验失败", service.exe, []string{"-t", "-f", service.config}, 20*time.Second, nil); err != nil {
			return true, err
		}
		if err := e.host.start(true, false); err != nil {
			return true, err
		}
	}
	return true, nil
}

func (windowsPlatformAdapter) PlanAccept(*Engine, *Options) ([]string, bool, error) {
	return nil, false, nil
}

func (windowsPlatformAdapter) ApplyAccept(*Engine, *Options) (bool, error) {
	return false, nil
}

func (windowsPlatformAdapter) PlanConnect(*Engine, *Options) ([]string, bool, error) {
	return nil, false, nil
}

func (windowsPlatformAdapter) ApplyConnect(*Engine, *Options) (bool, error) {
	return false, nil
}
