package engine

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
)

type machinePath struct {
	Exists bool
	Kind   string
	Raw    string
}

type machinePathChange struct {
	Before, After machinePath
	Directory     string
}

func (p machinePath) appended(dir string) machinePath {
	if !p.Exists {
		p.Exists = true
		p.Kind = "REG_EXPAND_SZ"
	}
	if p.Raw != "" && !strings.HasSuffix(p.Raw, ";") {
		p.Raw += ";"
	}
	p.Raw += dir
	return p
}

func (c machinePathChange) valid() bool {
	a, b := c.Before, c.After
	if len(a.Raw) > len(b.Raw) {
		a, b = b, a
	}
	if c.Directory == "" || strings.ContainsAny(c.Directory, ";\x00%") || strings.ContainsRune(a.Raw, 0) || ExceedsUTF16Units(b.Raw, 32766) {
		return false
	}
	if a != (machinePath{}) && (!a.Exists || a.Kind != "REG_SZ" && a.Kind != "REG_EXPAND_SZ") {
		return false
	}
	return a.appended(c.Directory) == b
}

// machinePathBinding pins the exact before, after, and directory. Append is not one-to-one:
// "C:\\tools" and "C:\\tools;" both append to the same text.
func machinePathBinding(c machinePathChange) string {
	var b bytes.Buffer
	put := func(s string) {
		fmt.Fprintf(&b, "%d:", len(s))
		b.WriteString(s)
	}
	put(c.Before.Kind)
	put(c.Before.Raw)
	put(c.After.Kind)
	put(c.After.Raw)
	put(c.Directory)
	if c.Before.Exists {
		b.WriteByte(1)
	} else {
		b.WriteByte(0)
	}
	if c.After.Exists {
		b.WriteByte(1)
	} else {
		b.WriteByte(0)
	}
	return sha256Hex(b.Bytes())
}

const (
	unsupportedSFTP = "仅支持 Windows 的受信任 OpenSSH 服务。"
	unsafeSFTP      = "无法确认默认 SFTP 配置。请检查 Subsystem sftp、ForceCommand 和账号匹配规则。"
	unsafePath      = "无法安全追加系统 Path。请检查目录权限、冲突程序、变量和长度。"
	stalePath       = "系统 Path 或 OpenSSH 目录与备份不符，拒绝覆盖。"
	failedPath      = "系统 Path 更新或校验失败。请重新预览并核对备份。"
	pathPlan        = "系统 Path 缺少 OpenSSH 服务目录。先备份，再追加服务所在的 OpenSSH 目录。"
	pathRestore     = "先备份当前系统 Path，再撤销记录的 OpenSSH 目录变更。"
	pathDone        = "已校验系统 Path。未重启服务。请在新会话运行 connect test，握手不验证写入权限。"
	readonlySFTP    = "SFTP 使用 -R，只允许读取。"
	presentSFTP     = "系统 Path 已包含服务目录。未验证 SFTP 是否可用，请在发起端运行 connect test。"
)

type sftpConfig struct{ internal, readonly bool }

var sftpUmask = regexp.MustCompile("^[0-7]{3,4}$")

func parseSFTP(text string) (sftpConfig, bool) {
	var cfg sftpConfig
	found, force := false, false
	for line := range strings.SplitSeq(text, "\n") {
		f := strings.Fields(line)
		if len(f) == 0 {
			continue
		}
		if strings.EqualFold(f[0], "forcecommand") {
			if force || len(f) != 2 || f[1] != "none" {
				return cfg, false
			}
			force = true
		}
		if !strings.EqualFold(f[0], "subsystem") || len(f) < 2 || f[1] != "sftp" {
			continue
		}
		if found || len(f) < 3 {
			return cfg, false
		}
		found = true
		switch f[2] {
		case "internal-sftp":
			cfg.internal = true
		case "sftp-server", "sftp-server.exe":
		default:
			return cfg, false
		}
		for i := 3; i < len(f); i++ {
			switch f[i] {
			case "-R":
				cfg.readonly = true
			case "-e":
			case "-u":
				i++
				if i >= len(f) || !sftpUmask.MatchString(f[i]) {
					return cfg, false
				}
			default:
				return cfg, false
			}
		}
	}
	return cfg, found && force
}

type sftpState struct {
	Path                          machinePath
	Directory, Effective, Matched string
	Conflicts                     []string
}

func sftpSandbox() bool {
	return os.Getenv("SSH_EASY_LINK_HOME") != "" || os.Getenv("SSH_EASY_LINK_DATA") != "" || os.Getenv("SSH_EASY_LINK_LOCAL_SANDBOX") != ""
}

func sftpFixture() (string, sftpState, error) {
	var st sftpState
	dir := localSandboxDir()
	file := filepath.Join(dir, "sftp.json")
	if dir == "" || noLinks(file) != nil {
		return "", st, errors.New(unsupportedSFTP)
	}
	b, err := os.ReadFile(file)
	if err != nil || json.Unmarshal(b, &st) != nil || !strings.EqualFold(st.Directory, `C:\Program Files\OpenSSH`) && !strings.EqualFold(st.Directory, `C:\Windows\System32\OpenSSH`) {
		return "", st, errors.New(unsupportedSFTP)
	}
	return file, st, nil
}

func (e *Engine) sftpState(o *Options) (sftpState, error) {
	if _, ok := e.platform.(windowsPlatformAdapter); !ok || runtime.GOOS != "windows" {
		return sftpState{}, usage(unsupportedSFTP).withCode("UNSUPPORTED_PLATFORM")
	}
	if sftpSandbox() {
		_, st, err := sftpFixture()
		if err != nil {
			return st, usage(unsupportedSFTP).withCode("SFTP_UNAVAILABLE")
		}
		return st, nil
	}
	return e.windowsSFTP(o)
}

func (s sftpState) contains(p machinePath) (bool, error) {
	var dirs []string
	unsafe := false
	for entry := range strings.SplitSeq(p.Raw, ";") {
		if entry == "" {
			continue
		}
		entry = strings.TrimSpace(entry)
		if len(entry) >= 2 && entry[0] == '"' && entry[len(entry)-1] == '"' {
			entry = entry[1 : len(entry)-1]
		}
		if p.Kind == "REG_EXPAND_SZ" {
			entry = expandEnv(entry)
		}
		if strings.ContainsAny(entry, "%;\"\x00") || len(filepath.VolumeName(entry)) != 2 || !filepath.IsAbs(entry) {
			unsafe = true
			continue
		}
		dir := filepath.Clean(entry)
		if strings.EqualFold(dir, s.Directory) {
			return true, nil
		}
		dirs = append(dirs, dir)
	}
	if unsafe {
		return false, usage(unsafePath).withCode("SFTP_PATH_UNSAFE")
	}
	for _, dir := range dirs {
		if sftpSandbox() {
			for _, other := range s.Conflicts {
				if strings.EqualFold(dir, other) {
					return false, usage(unsafePath).withCode("SFTP_PATH_CONFLICT")
				}
			}
		} else if conflictingSFTP(dir) {
			return false, usage(unsafePath).withCode("SFTP_PATH_CONFLICT")
		}
	}
	return false, nil
}

func (e *Engine) repairSFTP(o *Options, apply bool) ([]string, error) {
	user := o.Get("user", "")
	if o.Has("peer-ip") != o.Has("user") || o.Has("user") && (!ValidPairUser(user) || strings.ContainsAny(user, ",=")) {
		return nil, usage("请同时提供有效的 --user 和 --peer-ip。").withField("user")
	}
	st, err := e.sftpState(o)
	if err != nil {
		return nil, err
	}
	cfg, ok := parseSFTP(st.Effective)
	if user != "" {
		matched, valid := parseSFTP(st.Matched)
		ok = ok && valid && matched.internal == cfg.internal
		cfg.readonly = cfg.readonly || matched.readonly
	}
	if !ok {
		return nil, usage(unsafeSFTP).withCode("SFTP_CONFIG_UNSAFE")
	}
	if cfg.readonly && apply == o.Has("apply") {
		e.Report.Add("SFTP 子系统", "WARN", readonlySFTP, "")
	}
	present, err := st.contains(st.Path)
	if err != nil {
		return nil, err
	}
	if present {
		if apply {
			e.Report.Add("系统 Path", "INFO", presentSFTP, "")
		}
		return []string{presentSFTP}, nil
	}
	change := machinePathChange{st.Path, st.Path.appended(st.Directory), st.Directory}
	if !change.valid() {
		return nil, usage(unsafePath).withCode("SFTP_PATH_UNSAFE")
	}
	return e.changePath(change, pathPlan, apply)
}

func (e *Engine) restoreMachinePath(o *Options, c *machinePathChange, apply bool) ([]string, error) {
	if o.Role != "accept" {
		return nil, usage("请使用 accept restore 恢复系统 Path。").withField("manifest")
	}
	st, err := e.sftpState(nil)
	if err != nil {
		return nil, err
	}
	if st.Path != c.After || st.Directory != c.Directory {
		return nil, usage(stalePath).withCode("SFTP_PATH_DRIFT")
	}
	base := c.Before
	if len(base.Raw) > len(c.After.Raw) {
		base = c.After
	}
	present, err := st.contains(base)
	if err != nil || present {
		return nil, usage(unsafePath).withCode("SFTP_PATH_UNSAFE")
	}
	return e.changePath(machinePathChange{c.After, c.Before, c.Directory}, pathRestore, apply)
}

func (e *Engine) changePath(c machinePathChange, plan string, apply bool) ([]string, error) {
	e.needsAdmin = true
	if !apply {
		return []string{plan}, nil
	}
	if err := requireAdmin(); err != nil {
		return nil, err
	}
	if err := e.begin("repair-sftp", plan); err != nil {
		return nil, err
	}
	e.snap.manifest.MachinePath = &c
	e.snap.manifest.PathCheck = machinePathBinding(c)
	if err := e.snap.save(); err != nil {
		return nil, err
	}
	if sftpSandbox() {
		file, st, err := sftpFixture()
		if err != nil || st.Path != c.Before || st.Directory != c.Directory {
			return nil, usage(stalePath).withCode("SFTP_PATH_DRIFT")
		}
		st.Path = c.After
		if atomicWrite(file, Encode(st)) != nil {
			return nil, usage(failedPath).withCode("SFTP_PATH_WRITE")
		}
		_, got, err := sftpFixture()
		if err != nil || got.Path != c.After {
			return nil, usage(failedPath).withCode("SFTP_PATH_WRITE")
		}
	} else if err := writeMachinePath(c); err != nil {
		return nil, err
	}
	e.Report.Add("SFTP 子系统", "PASS", pathDone, "")
	return nil, nil
}
