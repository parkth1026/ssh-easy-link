package engine

// Windows host adapter (C# WindowsHost): sshd service, local accounts, listeners, firewall, OpenSSH install.
// Read-only queries go through Win32; changes use the same system tools as the C# version (sc.exe, DISM, a fixed
// PowerShell firewall script).

import (
	"bytes"
	"cmp"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"
)

type serviceState struct{ state, pid uint32 }

type listener struct {
	firstOctet byte
	port       int
	pid        uint32
}

type localUserInfo struct {
	name, sid string
	flags     uint32
	groups    []string
}

const (
	serviceKey  = `SYSTEM\CurrentControlSet\Services\sshd`
	profileList = `SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList`
)

var percentVar = regexp.MustCompile(`%([^%]+)%`)

// expandEnv expands %NAME% with a case-insensitive environment lookup; unknown names stay as they are.
func expandEnv(text string) string {
	return percentVar.ReplaceAllStringFunc(text, func(whole string) string {
		if v, ok := os.LookupEnv(whole[1 : len(whole)-1]); ok {
			return v
		}
		return whole
	})
}

type windowsHost struct{ runner Runner }

func (h *windowsHost) adminKeysFile() string {
	return filepath.Join(programData(), "ssh", "administrators_authorized_keys")
}

type sshdService struct {
	exe, config       string
	state, pid, start uint32
}

var (
	imagePathShape = regexp.MustCompile(`(?i)^(?:"([^"]+)"|(.+?\.exe))(?:\s|$)`)
	configFlag     = regexp.MustCompile(`(?:^|\s)-f\s+(?:"([^"]+)"|(\S+))`)
)

// service describes the registered sshd service, or nil when it is not installed.
func (h *windowsHost) service() (*sshdService, error) {
	if !registryKeyExists(serviceKey) {
		return nil, nil
	}
	image, _ := registryString(serviceKey, "ImagePath")
	image = expandEnv(image)
	m := imagePathShape.FindStringSubmatch(image)
	if m == nil {
		return nil, errors.New("无法解析 sshd ImagePath。")
	}
	exe := cmp.Or(m[1], m[2])
	if !isAbsWindows(exe) || !exists(exe) {
		return nil, fail("sshd 服务程序不存在：%s", exe)
	}
	config := filepath.Join(programData(), "ssh", "sshd_config")
	if f := configFlag.FindStringSubmatch(image); f != nil {
		config = cmp.Or(f[1], f[2])
	}
	if !isAbsWindows(config) {
		return nil, errors.New("sshd 自定义配置必须是绝对路径。")
	}
	status, err := serviceStatus("sshd")
	if err != nil || status == nil {
		return nil, err
	}
	start, _ := registryDword(serviceKey, "Start")
	return &sshdService{exe: exe, config: config, state: status.state, pid: status.pid, start: start}, nil
}

func (h *windowsHost) mustService() (*sshdService, error) {
	s, err := h.service()
	if err == nil && s == nil {
		err = errors.New("未发现 sshd。")
	}
	return s, err
}

type localAccount struct {
	name, sid, profile string
	admin              bool
}

var localName = regexp.MustCompile(`^[\p{L}\p{N}_.-]+$`)

// account resolves a local account. Only local accounts are configured automatically.
func (h *windowsHost) account(user string) (*localAccount, error) {
	name := user
	if strings.Contains(user, `\`) {
		split := strings.Split(user, `\`)
		if len(split) != 2 || (split[0] != "." && !strings.EqualFold(split[0], os.Getenv("COMPUTERNAME"))) {
			return nil, errors.New("自动配置仅支持本地 Windows 账号。")
		}
		name = split[1]
	}
	if !localName.MatchString(name) {
		return nil, errors.New("本地用户名不支持。")
	}
	info, err := localUser(name)
	if err != nil {
		return nil, err
	}
	if info.flags&2 != 0 {
		return nil, errors.New("目标账号已禁用。")
	}
	adminGroup, err := lookupAccountName(sidAdmins)
	if err != nil {
		return nil, err
	}
	a := &localAccount{name: info.name, sid: info.sid}
	a.admin = slices.ContainsFunc(info.groups, func(g string) bool { return strings.EqualFold(g, adminGroup) })
	if raw, ok := registryString(profileList+`\`+info.sid, "ProfileImagePath"); ok && raw != "" {
		a.profile = expandEnv(raw)
	}
	if !a.admin && (a.profile == "" || !exists(a.profile)) {
		return nil, errors.New("普通账号无真实 profile；请先在本机用该账号登录一次。")
	}
	return a, nil
}

// profileKeyFiles lists authorized_keys paths of every local profile (restore accepts only files the tool could
// have written).
func (h *windowsHost) profileKeyFiles() []string {
	var files []string
	for _, sid := range registrySubkeys(profileList) {
		if profile, ok := registryString(profileList+`\`+sid, "ProfileImagePath"); ok && profile != "" {
			files = append(files, filepath.Join(expandEnv(profile), ".ssh", "authorized_keys"))
		}
	}
	return files
}

func (h *windowsHost) sc(args ...string) (Result, error) {
	return h.runner.Run(filepath.Join(system32(), "sc.exe"), args, 20*time.Second, nil)
}

func (h *windowsHost) start(restart, automatic bool) error {
	if err := requireAdmin(); err != nil {
		return err
	}
	if automatic {
		r, err := h.sc("config", "sshd", "start=", "auto")
		if _, err := requireSuccess(r, err, "sshd 启动类型"); err != nil {
			return err
		}
	}
	s, err := h.mustService()
	if err != nil {
		return err
	}
	if restart {
		if err := h.stop(); err != nil {
			return err
		}
	}
	if s, err = h.mustService(); err != nil {
		return err
	}
	if s.state != 4 {
		start, err := h.sc("start", "sshd")
		if err == nil && start.ExitCode != 0 && start.ExitCode != 1056 {
			_, err = requireSuccess(start, nil, "启动 sshd")
		}
		if err != nil {
			return err
		}
		return h.waitState(4)
	}
	return nil
}

func (h *windowsHost) stop() error {
	s, err := h.service()
	if err != nil || s == nil || s.state == 1 {
		return err
	}
	stop, err := h.sc("stop", "sshd")
	if err == nil && stop.ExitCode != 0 && stop.ExitCode != 1062 {
		_, err = requireSuccess(stop, nil, "停止 sshd")
	}
	if err != nil {
		return err
	}
	return h.waitState(1)
}

func (h *windowsHost) waitState(wanted uint32) error {
	deadline := time.Now().Add(25 * time.Second)
	for {
		s, err := serviceStatus("sshd")
		if err != nil {
			return err
		}
		if s == nil {
			return errors.New("未发现 sshd。")
		}
		if s.state == wanted {
			return nil
		}
		if time.Now().After(deadline) {
			return errors.New("sshd 状态转换超时。")
		}
		time.Sleep(250 * time.Millisecond)
	}
}

// listens requires an IPv4 listener on the port owned by the running service's PID (not just "something listens").
func (h *windowsHost) listens(s *sshdService, port int) bool {
	if s.state != 4 {
		return false
	}
	rows, err := tcpListeners()
	if err != nil {
		return false
	}
	return slices.ContainsFunc(rows, func(l listener) bool { return l.port == port && l.pid == s.pid && l.firstOctet != 127 })
}

func (h *windowsHost) install() error {
	if err := requireAdmin(); err != nil {
		return err
	}
	if _, err := findTool("sshd"); err == nil {
		return errors.New("已有独立版 sshd 但没有服务；先用对应安装包注册服务，避免叠装。")
	}
	r, err := h.runner.Run(filepath.Join(system32(), "dism.exe"), []string{"/Online", "/Add-Capability", "/CapabilityName:OpenSSH.Server~~~~0.0.1.0", "/NoRestart"},
		600*time.Second, nil)
	if err == nil && r.ExitCode == 3010 {
		return errors.New("Windows 功能安装需要重启，请重启后重跑；文件回退不会卸载该功能。")
	}
	_, err = requireSuccess(r, err, "OpenSSH Server 安装")
	return err
}

// firewall runs the fixed firewall adapter (C# WindowsHost.Firewall). Input arrives as JSON in an environment
// variable, never as code.
func (h *windowsHost) firewall(operation, name, ip string, port int) (string, error) {
	if operation != "list" && !firewallPattern.MatchString(name) {
		return "", errors.New("规则名不受本工具管理。")
	}
	input, _ := marshal(struct {
		Operation string
		Name      string
		Ip        string
		Port      int
	}{operation, name, ip, port})
	r, err := h.runner.Must("防火墙操作", filepath.Join(system32(), "WindowsPowerShell", "v1.0", "powershell.exe"),
		[]string{"-NoProfile", "-NonInteractive", "-EncodedCommand", encodePowerShell(firewallScript)}, 45*time.Second,
		map[string]string{"SSH_LINK_FIREWALL_INPUT": string(input)})
	if err != nil {
		return "", err
	}
	var compact bytes.Buffer
	if err := json.Compact(&compact, []byte(r.Stdout)); err != nil {
		return "", fail("防火墙脚本输出无法解析：%s", err.Error())
	}
	return compact.String(), nil
}

func (h *windowsHost) ensureRule(name, ip string, port int) (bool, error) {
	out, err := h.firewall("ensure", name, ip, port)
	if err != nil {
		return false, err
	}
	var result struct{ Created bool }
	_ = json.Unmarshal([]byte(out), &result)
	return result.Created, nil
}

func (h *windowsHost) removeRule(name string) error {
	_, err := h.firewall("remove", name, "", 0)
	return err
}

func (h *windowsHost) firewallSummary() (string, error) { return h.firewall("list", "", "", 0) }

func (h *windowsHost) sshAgentRegistered() bool {
	return registryKeyExists(`SYSTEM\CurrentControlSet\Services\ssh-agent`)
}

func (h *windowsHost) defaultShell() string {
	if shell, ok := registryString(`SOFTWARE\OpenSSH`, "DefaultShell"); ok {
		return shell
	}
	return "cmd.exe"
}
