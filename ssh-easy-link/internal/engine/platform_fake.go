package engine

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

const defaultUnixSandboxSshdConfig = "Port 22\nPubkeyAuthentication yes\nPasswordAuthentication yes\n"

var fakePlatformMu sync.Mutex

type fakePlatformState struct {
	Computer        string            `json:"computer"`
	User            string            `json:"user"`
	IPs             []LocalIP         `json:"ips,omitempty"`
	Tools           []string          `json:"tools,omitempty"`
	Unit            string            `json:"unit,omitempty"`
	Installed       *bool             `json:"installed,omitempty"`
	Running         bool              `json:"running"`
	Autostart       bool              `json:"autostart"`
	FirewallBackend string            `json:"firewallBackend,omitempty"`
	FirewallActive  *bool             `json:"firewallActive,omitempty"`
	Peers           []string          `json:"peers,omitempty"`
	Display         *bool             `json:"display,omitempty"`
	Elevate         string            `json:"elevate,omitempty"`
	FileModes       map[string]string `json:"fileModes,omitempty"`
	FailCommands    map[string]string `json:"failCommands,omitempty"`
}

type fakeCommandLogEntry struct {
	Program string            `json:"program"`
	Args    []string          `json:"args"`
	Env     map[string]string `json:"env,omitempty"`
}

type fakeCommandExecutor struct {
	sandboxDir string
	platform   string
}

func newFakeCommandExecutor(sandboxDir, platform string) *fakeCommandExecutor {
	return &fakeCommandExecutor{sandboxDir: sandboxDir, platform: platform}
}

func fakePlatformStateFile(sandboxDir string) string {
	return filepath.Join(sandboxDir, "fake-platform.json")
}

func ensureUnixSandboxSshdConfig(sandboxDir string) (string, error) {
	if err := noLinks(sandboxDir); err != nil {
		return "", err
	}
	if err := os.MkdirAll(sandboxDir, 0o755); err != nil {
		return "", err
	}
	cfgPath := filepath.Join(sandboxDir, "sshd_config")
	if !exists(cfgPath) {
		if err := createNew(cfgPath, defaultUnixSandboxSshdConfig); err != nil && !errors.Is(err, os.ErrExist) {
			return "", err
		}
	}
	return cfgPath, nil
}

func readFakePlatformStateRawLocked(sandboxDir, platform string) (*fakePlatformState, bool, error) {
	statePath := fakePlatformStateFile(sandboxDir)
	if exists(statePath) {
		text, err := readText(statePath)
		if err != nil {
			return nil, true, err
		}
		var st fakePlatformState
		if err := json.Unmarshal([]byte(text), &st); err != nil {
			return nil, true, fail("假平台状态无法解析：%s", err.Error())
		}
		return &st, true, nil
	}
	inst := true
	st := fakePlatformState{
		Computer:  machineName(),
		User:      userName(),
		IPs:       classifyLocalIPs(),
		Installed: &inst,
		Peers:     []string{},
	}
	if platform == "linux" {
		fw := true
		disp := true
		st.Tools = []string{"systemctl", "pkexec", "sudo", "ufw", "chmod", "sshd"}
		st.Unit = "sshd"
		st.FirewallBackend = "ufw"
		st.FirewallActive = &fw
		st.Display = &disp
		st.Elevate = "allow"
	} else {
		st.Tools = []string{"launchctl", "open", "chmod"}
	}
	return &st, false, nil
}
func loadFakePlatformStateLocked(sandboxDir, platform string) (*fakePlatformState, error) {
	if _, err := ensureUnixSandboxSshdConfig(sandboxDir); err != nil {
		return nil, err
	}
	rawSt, existed, err := readFakePlatformStateRawLocked(sandboxDir, platform)
	if err != nil {
		return nil, err
	}
	if !existed {
		if err := createNew(fakePlatformStateFile(sandboxDir), Encode(rawSt)); err != nil && !errors.Is(err, os.ErrExist) {
			return nil, err
		}
	}
	st := *rawSt
	if st.Computer == "" {
		st.Computer = machineName()
	}
	if st.User == "" {
		st.User = userName()
	}
	if st.Unit == "" && platform == "linux" {
		st.Unit = "sshd"
	}
	if st.Installed == nil {
		v := true
		st.Installed = &v
	}
	if platform == "linux" {
		if st.FirewallBackend == "" {
			st.FirewallBackend = "ufw"
		}
		if st.FirewallActive == nil {
			v := st.FirewallBackend != "none"
			st.FirewallActive = &v
		}
		if st.Display == nil {
			v := true
			st.Display = &v
		}
		if st.Elevate == "" {
			st.Elevate = "allow"
		}
	}
	if st.Peers == nil {
		st.Peers = []string{}
	}
	if st.FileModes == nil {
		st.FileModes = map[string]string{}
	}
	return &st, nil
}


func loadFakePlatformState(sandboxDir, platform string) (*fakePlatformState, error) {
	fakePlatformMu.Lock()
	defer fakePlatformMu.Unlock()
	return loadFakePlatformStateLocked(sandboxDir, platform)
}


func (st *fakePlatformState) effectiveDisplay() bool {
	switch strings.TrimSpace(os.Getenv("SSH_EASY_LINK_FAKE_DISPLAY")) {
	case "1", "true":
		return true
	case "0", "false":
		return false
	}
	return st.Display != nil && *st.Display
}

func (st *fakePlatformState) effectiveElevate() string {
	if raw := strings.ToLower(strings.TrimSpace(os.Getenv("SSH_EASY_LINK_FAKE_ELEVATE"))); raw != "" {
		return raw
	}
	return cmp.Or(strings.ToLower(strings.TrimSpace(st.Elevate)), "allow")
}

func fakeBaseProgram(program string) string {
	base := filepath.Base(strings.ReplaceAll(program, `\`, "/"))
	return strings.TrimSuffix(base, ".exe")
}

func (f *fakeCommandExecutor) LookPath(name string) (string, error) {
	if localSandboxDir() == "" {
		return "", errors.New("fakeCommandExecutor requires SSH_EASY_LINK_LOCAL_SANDBOX")
	}
	base := fakeBaseProgram(name)
	st, err := loadFakePlatformState(f.sandboxDir, f.platform)
	if err != nil {
		return "", err
	}
	if len(st.Tools) > 0 {
		if slices.Contains(st.Tools, base) {
			return base, nil
		}
		return "", os.ErrNotExist
	}
	return base, nil
}

func logFakeCommand(spec ExecSpec) {
	if localSandboxDir() == "" {
		return
	}
	logPath := strings.TrimSpace(os.Getenv("SSH_EASY_LINK_COMMAND_LOG"))
	if logPath == "" {
		return
	}
	args := spec.Args
	if args == nil {
		args = []string{}
	}
	entry := fakeCommandLogEntry{
		Program: fakeBaseProgram(spec.Program),
		Args:    args,
		Env:     spec.Env,
	}
	if line, err := Marshal(entry); err == nil {
		_ = appendLineFile(logPath, append(line, '\n'))
	}
}

func (f *fakeCommandExecutor) Run(ctx context.Context, spec ExecSpec) (Result, error) {
	if localSandboxDir() == "" {
		return Result{}, errors.New("fakeCommandExecutor requires SSH_EASY_LINK_LOCAL_SANDBOX")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	logFakeCommand(spec)
	prog := fakeBaseProgram(spec.Program)

	st, err := loadFakePlatformState(f.sandboxDir, f.platform)
	if err != nil {
		return Result{}, err
	}
	if st.FailCommands != nil {
		keyWithArgs := strings.TrimSpace(prog + " " + strings.Join(spec.Args, " "))
		if msg, ok := st.FailCommands[keyWithArgs]; ok {
			return Result{ExitCode: 1, Stderr: msg}, nil
		}
		if msg, ok := st.FailCommands[prog]; ok {
			return Result{ExitCode: 1, Stderr: msg}, nil
		}
	}

	switch prog {
	case "pkexec":
		return f.runFakeElevate(ctx, st, "pkexec", spec.Args)
	case "sudo":
		return f.runFakeElevate(ctx, st, "sudo", spec.Args)
	case "systemctl":
		return f.runFakeSystemctl(st, spec.Args)
	case "sshd":
		return f.runFakeSshd(spec.Args)
	case "ufw":
		return f.runFakeUfw(spec.Args)
	case "firewall-cmd":
		return f.runFakeFirewallCmd(spec.Args)
	case "chmod":
		return f.runFakeChmod(spec.Args)
	case "launchctl":
		return f.runFakeLaunchctl(st, spec.Args)
	case "open":
		return Result{ExitCode: 0}, nil
	default:
		return Result{ExitCode: 127, Stderr: "unknown fake command: " + prog}, nil
	}
}


func (f *fakeCommandExecutor) runFakeElevate(ctx context.Context, st *fakePlatformState, tool string, args []string) (Result, error) {
	mode := st.effectiveElevate()
	if mode == "deny" || mode == "cancel" {
		if tool == "pkexec" {
			return Result{ExitCode: 126, Stderr: "Request dismissed"}, nil
		}
		return Result{ExitCode: 1, Stderr: "sudo: a password is required"}, nil
	}
	if mode != "allow" {
		return Result{ExitCode: 1, Stderr: "elevation failed"}, nil
	}

	rest := args
	if tool == "sudo" {
		for len(rest) > 0 {
			switch rest[0] {
			case "-n", "--non-interactive":
				rest = rest[1:]
			case "--":
				rest = rest[1:]
				goto foundTarget
			default:
				if strings.HasPrefix(rest[0], "-") {
					rest = rest[1:]
					continue
				}
				goto foundTarget
			}
		}
	}
foundTarget:
	if len(rest) == 0 {
		return Result{ExitCode: 1, Stderr: "missing target command"}, nil
	}
	exePath := rest[0]
	childArgs := rest[1:]
	cmd := exec.Command(exePath, childArgs...)
	hideWindow(cmd)
	cmd.Env = elevatedChildEnv(os.Environ())
	return collectContext(ctx, cmd, exePath, 2*time.Minute)
}

func normalizeUnitName(raw string) string {
	return strings.TrimSuffix(strings.TrimSpace(raw), ".service")
}

func (f *fakeCommandExecutor) runFakeSystemctl(fallback *fakePlatformState, args []string) (Result, error) {
	if len(args) < 2 {
		return Result{ExitCode: 1, Stderr: "missing systemctl subcommand"}, nil
	}
	sub := args[0]
	unit := normalizeUnitName(args[1])

	fakePlatformMu.Lock()
	defer fakePlatformMu.Unlock()
	rawSt, existed, err := readFakePlatformStateRawLocked(f.sandboxDir, f.platform)
	if err != nil {
		return Result{}, err
	}
	st := rawSt
	if !existed && fallback != nil {
		cp := *fallback
		st = &cp
	}
	installed := st.Installed == nil || *st.Installed
	wantUnit := normalizeUnitName(cmp.Or(st.Unit, "sshd"))
	if !installed || unit != wantUnit {
		switch sub {
		case "is-active":
			return Result{ExitCode: 3, Stdout: "inactive"}, nil
		case "is-enabled":
			return Result{ExitCode: 1, Stdout: "not-found"}, nil
		default:
			return Result{ExitCode: 1, Stderr: "Unit " + unit + ".service could not be found."}, nil
		}
	}

	switch sub {
	case "cat":
		return Result{ExitCode: 0, Stdout: "[Unit]\nDescription=OpenSSH Daemon"}, nil
	case "is-active":
		if st.Running {
			return Result{ExitCode: 0, Stdout: "active"}, nil
		}
		return Result{ExitCode: 3, Stdout: "inactive"}, nil
	case "is-enabled":
		if st.Autostart {
			return Result{ExitCode: 0, Stdout: "enabled"}, nil
		}
		return Result{ExitCode: 1, Stdout: "disabled"}, nil
	case "start", "restart", "reload-or-restart":
		st.Running = true
		return Result{ExitCode: 0}, atomicWrite(fakePlatformStateFile(f.sandboxDir), Encode(st))
	case "stop":
		st.Running = false
		return Result{ExitCode: 0}, atomicWrite(fakePlatformStateFile(f.sandboxDir), Encode(st))
	case "enable":
		st.Autostart = true
		return Result{ExitCode: 0}, atomicWrite(fakePlatformStateFile(f.sandboxDir), Encode(st))
	case "disable":
		st.Autostart = false
		return Result{ExitCode: 0}, atomicWrite(fakePlatformStateFile(f.sandboxDir), Encode(st))
	default:
		return Result{ExitCode: 1, Stderr: "unsupported systemctl subcommand: " + sub}, nil
	}
}

func (f *fakeCommandExecutor) runFakeSshd(args []string) (Result, error) {
	checkMode := false
	cfgPath := ""
	for i := 0; i < len(args); i++ {
		switch args[i] {
		case "-t":
			checkMode = true
		case "-f":
			if i+1 < len(args) {
				cfgPath = args[i+1]
				i++
			}
		}
	}
	if !checkMode || cfgPath == "" || !exists(cfgPath) {
		return Result{ExitCode: 255, Stderr: "missing or unreadable sshd_config"}, nil
	}
	text, err := readText(cfgPath)
	if err != nil {
		return Result{ExitCode: 255, Stderr: err.Error()}, nil
	}
	for _, raw := range strings.Split(text, "\n") {
		line := strings.TrimSpace(strings.TrimSuffix(raw, "\r"))
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if matchLine.MatchString(line) {
			break
		}
		fields := strings.Fields(stripSshdInlineComment(line))
		if len(fields) >= 2 && strings.EqualFold(fields[0], "Port") {
			p, convErr := strconv.Atoi(fields[1])
			if convErr != nil || p < 1 || p > 65535 {
				return Result{ExitCode: 255, Stderr: "Bad port '" + fields[1] + "'"}, nil
			}
		}
	}
	return Result{ExitCode: 0}, nil
}

func (f *fakeCommandExecutor) runFakeUfw(args []string) (Result, error) {
	if len(args) == 0 {
		return Result{ExitCode: 1}, nil
	}
	fakePlatformMu.Lock()
	defer fakePlatformMu.Unlock()
	rawSt, _, err := readFakePlatformStateRawLocked(f.sandboxDir, f.platform)
	if err != nil {
		return Result{}, err
	}
	if args[0] == "status" {
		active := rawSt.FirewallActive == nil || *rawSt.FirewallActive
		if !active {
			return Result{ExitCode: 0, Stdout: "Status: inactive"}, nil
		}
		cfgText, _ := readTextOr(filepath.Join(f.sandboxDir, "sshd_config"), "")
		port := strconv.Itoa(parseSshdPort(cfgText, 22))
		lines := []string{"Status: active", "", "To                         Action      From", "--                         ------      ----"}
		if len(rawSt.Peers) > 0 {
			for _, ip := range rawSt.Peers {
				lines = append(lines, port+"/tcp                     ALLOW       "+ip)
			}
		} else {
			lines = append(lines, port+"/tcp                     ALLOW       Anywhere")
		}
		return Result{ExitCode: 0, Stdout: strings.Join(lines, "\n")}, nil
	}

	isDelete := false
	rest := args
	if rest[0] == "delete" {
		isDelete = true
		rest = rest[1:]
	}
	if len(rest) == 0 || rest[0] != "allow" {
		return Result{ExitCode: 0}, nil
	}
	rest = rest[1:]

	fromIP := ""
	for i := range rest {
		if rest[i] == "from" && i+1 < len(rest) {
			fromIP = rest[i+1]
			break
		}
	}
	if isDelete {
		if fromIP != "" {
			rawSt.Peers = slices.DeleteFunc(rawSt.Peers, func(p string) bool { return p == fromIP })
		}
	} else if fromIP != "" {
		if !slices.Contains(rawSt.Peers, fromIP) {
			rawSt.Peers = append(rawSt.Peers, fromIP)
		}
	} else if rawSt.Peers == nil {
		rawSt.Peers = []string{}
	}
	if err := atomicWrite(fakePlatformStateFile(f.sandboxDir), Encode(rawSt)); err != nil {
		return Result{}, err
	}
	return Result{ExitCode: 0, Stdout: "Rules updated"}, nil
}

var richRuleAddrRe = regexp.MustCompile(`source\s+address="([^"]+)"`)

func (f *fakeCommandExecutor) runFakeFirewallCmd(args []string) (Result, error) {
	fakePlatformMu.Lock()
	defer fakePlatformMu.Unlock()
	rawSt, _, err := readFakePlatformStateRawLocked(f.sandboxDir, f.platform)
	if err != nil {
		return Result{}, err
	}
	if slices.Contains(args, "--state") {
		active := rawSt.FirewallActive == nil || *rawSt.FirewallActive
		if active {
			return Result{ExitCode: 0, Stdout: "running"}, nil
		}
		return Result{ExitCode: 252, Stdout: "not running"}, nil
	}
	if slices.Contains(args, "--list-rich-rules") {
		var lines []string
		cfgText, _ := readTextOr(filepath.Join(f.sandboxDir, "sshd_config"), "")
		port := parseSshdPort(cfgText, 22)
		for _, ip := range rawSt.Peers {
			lines = append(lines, `rule family="ipv4" source address="`+ip+`" port port="`+strconv.Itoa(port)+`" protocol="tcp" accept`)
		}
		return Result{ExitCode: 0, Stdout: strings.Join(lines, "\n")}, nil
	}
	if slices.ContainsFunc(args, func(a string) bool { return strings.HasPrefix(a, "--query-port=") || strings.HasPrefix(a, "--query-service=") }) {
		return Result{ExitCode: 0, Stdout: "yes"}, nil
	}
	if slices.Contains(args, "--reload") {
		return Result{ExitCode: 0, Stdout: "success"}, nil
	}

	changed := false
	for _, a := range args {
		switch {
		case strings.HasPrefix(a, "--add-port="):
			if rawSt.Peers == nil {
				rawSt.Peers = []string{}
			}
			changed = true
		case strings.HasPrefix(a, "--remove-port="):
			changed = true
		case strings.HasPrefix(a, "--add-rich-rule="):
			if m := richRuleAddrRe.FindStringSubmatch(a); m != nil && isV4(m[1]) {
				if !slices.Contains(rawSt.Peers, m[1]) {
					rawSt.Peers = append(rawSt.Peers, m[1])
				}
				changed = true
			}
		case strings.HasPrefix(a, "--remove-rich-rule="):
			if m := richRuleAddrRe.FindStringSubmatch(a); m != nil {
				rawSt.Peers = slices.DeleteFunc(rawSt.Peers, func(p string) bool { return p == m[1] })
				changed = true
			}
		}
	}
	if changed {
		if err := atomicWrite(fakePlatformStateFile(f.sandboxDir), Encode(rawSt)); err != nil {
			return Result{}, err
		}
	}
	return Result{ExitCode: 0, Stdout: "success"}, nil
}

func (f *fakeCommandExecutor) runFakeChmod(args []string) (Result, error) {
	if len(args) < 2 {
		return Result{ExitCode: 1, Stderr: "missing chmod operands"}, nil
	}
	mode := args[len(args)-2]
	target := absPath(args[len(args)-1])
	fakePlatformMu.Lock()
	defer fakePlatformMu.Unlock()
	rawSt, _, err := readFakePlatformStateRawLocked(f.sandboxDir, f.platform)
	if err != nil {
		return Result{}, err
	}
	if rawSt.FileModes == nil {
		rawSt.FileModes = map[string]string{}
	}
	rawSt.FileModes[target] = mode
	if err := atomicWrite(fakePlatformStateFile(f.sandboxDir), Encode(rawSt)); err != nil {
		return Result{}, err
	}
	return Result{ExitCode: 0}, nil
}

func (f *fakeCommandExecutor) runFakeLaunchctl(st *fakePlatformState, args []string) (Result, error) {
	if len(args) == 0 {
		return Result{ExitCode: 1}, nil
	}
	switch args[0] {
	case "load", "unload", "enable", "disable", "bootstrap", "bootout", "kickstart", "start", "stop":
		return Result{ExitCode: 1, Stderr: "forbidden mutating launchctl call"}, nil
	case "print":
		if st != nil && st.Running {
			return Result{ExitCode: 0, Stdout: "system/com.openssh.sshd = {\n\tstate = running\n}"}, nil
		}
		return Result{ExitCode: 0, Stdout: "system/com.openssh.sshd = {\n\tstate = waiting\n}"}, nil
	default:
		return Result{ExitCode: 1, Stderr: "unsupported launchctl subcommand"}, nil
	}
}

