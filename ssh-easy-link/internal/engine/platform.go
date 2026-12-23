package engine

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
)

var cLocaleEnv = map[string]string{"LC_ALL": "C", "LANG": "C"}

type ExecSpec struct {
	Program string
	Args    []string
	Env     map[string]string
	Timeout time.Duration
}

type CommandExecutor interface {
	LookPath(name string) (string, error)
	Run(ctx context.Context, spec ExecSpec) (Result, error)
}

type realCommandExecutor struct {
	runner Runner
}

func (realCommandExecutor) LookPath(name string) (string, error) {
	if strings.ContainsAny(name, `/\`) {
		if exists(name) {
			return name, nil
		}
		return "", os.ErrNotExist
	}
	if found, err := exec.LookPath(name); err == nil {
		return found, nil
	}
	for _, dir := range []string{"/usr/sbin", "/sbin"} {
		candidate := filepath.Join(dir, name+toolExeSuffix())
		if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
			return candidate, nil
		}
	}
	return "", os.ErrNotExist
}

func (r realCommandExecutor) Run(ctx context.Context, spec ExecSpec) (Result, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	timeout := spec.Timeout
	if timeout <= 0 {
		timeout = 45 * time.Second
	}
	return r.runner.RunContext(ctx, spec.Program, spec.Args, timeout, spec.Env)
}

type PlatformAdapter interface {
	Name() string
	Status(e *Engine) (LocalStatusPayload, error)
	LocalCheck(e *Engine) WebResponse
	OpenSystemSettings() WebResponse
	NeedsAdminForWeb(action string) bool
	RunElevatedCLI(ctx context.Context, args []string, role, action string) WebResponse
	ManagedRestorePaths(e *Engine) (adminPaths []string, userPaths []string, err error)
	InboundAuthPaths(e *Engine) (sshdConfigPath string, authKeysPath string, err error)
	AfterRestore(e *Engine, m *manifest) (handled bool, err error)
	PlanAccept(e *Engine, o *Options) (steps []string, handled bool, err error)
	ApplyAccept(e *Engine, o *Options) (handled bool, err error)
	PlanConnect(e *Engine, o *Options) (steps []string, handled bool, err error)
	ApplyConnect(e *Engine, o *Options) (handled bool, err error)
}

func sandboxPlatformOverride() string {
	if localSandboxDir() == "" {
		return ""
	}
	switch strings.ToLower(strings.TrimSpace(os.Getenv("SSH_EASY_LINK_SANDBOX_PLATFORM"))) {
	case "linux":
		return "linux"
	case "macos":
		return "macos"
	case "windows":
		return "windows"
	default:
		return ""
	}
}

func currentPlatformAdapter(paths Paths) PlatformAdapter {
	sandboxDir := localSandboxDir()
	switch sandboxPlatformOverride() {
	case "linux":
		return newLinuxPlatformAdapter(newFakeCommandExecutor(sandboxDir, "linux"), sandboxDir, paths)
	case "macos":
		return newMacOSPlatformAdapter(newFakeCommandExecutor(sandboxDir, "macos"), sandboxDir, paths)
	case "windows":
		return windowsPlatformAdapter{}
	}
	if sandboxDir != "" {
		return windowsPlatformAdapter{}
	}
	switch defaultPlatformName() {
	case "linux":
		return newLinuxPlatformAdapter(realCommandExecutor{}, "", paths)
	case "macos":
		return newMacOSPlatformAdapter(realCommandExecutor{}, "", paths)
	default:
		return windowsPlatformAdapter{}
	}
}

func unixSandboxAuthorizedKeysPath(sandboxDir string, paths Paths) string {
	if strings.TrimSpace(os.Getenv("SSH_EASY_LINK_HOME")) != "" {
		return filepath.Join(paths.SSHDir(), "authorized_keys")
	}
	if sandboxDir != "" {
		return filepath.Join(sandboxDir, ".ssh", "authorized_keys")
	}
	return filepath.Join(paths.SSHDir(), "authorized_keys")
}

func isLocalKeyOnlySetup(o *Options) bool {
	return o.Role == "accept" && o.Action == "setup" && !o.Has("peer-ip") && !o.Has("user") && o.Has("public-key-file")
}

func copyLocalCheckToReport(resp WebResponse, dst *Report) error {
	if resp.Status != 200 {
		return errors.New("本机状态自检失败。")
	}
	var parsed struct {
		Rows []Row `json:"Rows"`
	}
	if err := json.Unmarshal(resp.Body, &parsed); err != nil {
		return err
	}
	dst.Rows = append(dst.Rows, parsed.Rows...)
	return nil
}

type unixPlatformBase struct {
	exec         CommandExecutor
	sandboxDir   string
	paths        Paths
	platformName string
}

func (b *unixPlatformBase) sshdConfigPath() (string, error) {
	if b.sandboxDir != "" {
		return ensureUnixSandboxSshdConfig(b.sandboxDir)
	}
	return "/etc/ssh/sshd_config", nil
}

func (b *unixPlatformBase) readConfiguredPort() (int, error) {
	cfgPath, err := b.sshdConfigPath()
	if err != nil {
		return 22, err
	}
	cfgText, cfgErr := readTextOr(cfgPath, "")
	if cfgErr != nil && !errors.Is(cfgErr, os.ErrPermission) {
		return 22, cfgErr
	}
	return parseSshdPort(cfgText, 22), nil
}

func (b *unixPlatformBase) authorizedKeysPath() string {
	if b.sandboxDir != "" {
		return unixSandboxAuthorizedKeysPath(b.sandboxDir, b.paths)
	}
	return filepath.Join(b.paths.SSHDir(), "authorized_keys")
}

func (b *unixPlatformBase) InboundAuthPaths(*Engine) (string, string, error) {
	cfgPath, err := b.sshdConfigPath()
	if err != nil {
		return "", "", err
	}
	return cfgPath, b.authorizedKeysPath(), nil
}

func (b *unixPlatformBase) isPasswordLoginEnabled() (bool, error) {
	cfgPath, err := b.sshdConfigPath()
	if err != nil {
		return false, err
	}
	cfgText, cfgErr := readTextOr(cfgPath, "")
	if cfgErr != nil && !errors.Is(cfgErr, os.ErrPermission) {
		return false, cfgErr
	}
	return parseSshdPasswordLogin(cfgText), nil
}

func (b *unixPlatformBase) chmodFile(ctx context.Context, mode, target string) error {
	perm, parseErr := strconv.ParseUint(mode, 8, 32)
	if parseErr != nil {
		return parseErr
	}
	if b.sandboxDir != "" {
		if posixModeModel {
			if err := os.Chmod(target, os.FileMode(perm)); err != nil {
				return err
			}
		}
		if chmodBin, err := b.exec.LookPath("chmod"); err == nil && chmodBin != "" {
			res, runErr := b.exec.Run(ctx, ExecSpec{Program: chmodBin, Args: []string{mode, target}, Timeout: 10 * time.Second})
			_, checkErr := requireSuccess(res, runErr, "chmod "+mode)
			return checkErr
		}
		return nil
	}
	if err := os.Chmod(target, os.FileMode(perm)); err != nil {
		return err
	}
	return maybeLchownPosixFile(target, "")
}

func (b *unixPlatformBase) loadAuthorizedKeys(e *Engine) []LocalKey {
	keyPath := b.authorizedKeysPath()
	if !exists(keyPath) {
		return []LocalKey{}
	}
	keysText, err := readTextOr(keyPath, "")
	if err != nil {
		return []LocalKey{}
	}
	return parseAuthorizedKeysList(keysText, filepath.Base(keyPath), loadProdKeyMeta(e.paths), fileDateOrToday(keyPath))
}

func (b *unixPlatformBase) addPortAndKeyCheckRows(r *Report, port int, listenOK bool, addFirewallRow func(*Report)) {
	if b.sandboxDir == "" && listenOK {
		listenOK = tcp("127.0.0.1", port, 2*time.Second).ok
	}
	if listenOK {
		r.Add("端口监听", "PASS", fmt.Sprintf("TCP %d", port), "")
	} else {
		r.Add("端口监听", "FAIL", fmt.Sprintf("TCP %d 未在监听", port), "")
	}

	if addFirewallRow != nil {
		addFirewallRow(r)
	}

	keyPath := b.authorizedKeysPath()
	sshDir := filepath.Dir(keyPath)
	baseKeyFile := filepath.Base(keyPath)
	keysOK := true
	keysDetail := baseKeyFile
	if b.sandboxDir != "" {
		if fakeSt, fErr := loadFakePlatformState(b.sandboxDir, b.platformName); fErr == nil {
			if exists(sshDir) {
				if mode, hasMode := fakeSt.FileModes[absPath(sshDir)]; hasMode {
					if perm, pErr := strconv.ParseUint(mode, 8, 32); pErr == nil && perm&0o022 != 0 {
						keysOK = false
						keysDetail = filepath.Base(sshDir) + " 目录权限过宽"
					}
				}
			}
			if keysOK && exists(keyPath) {
				if mode, hasMode := fakeSt.FileModes[absPath(keyPath)]; hasMode && mode != "600" && mode != "0600" {
					keysOK = false
					keysDetail = baseKeyFile + " 权限过宽"
				}
			}
		}
	} else {
		var problems []string
		if posixModeModel && exists(sshDir) {
			if info, sErr := os.Lstat(sshDir); sErr == nil && info.Mode().Perm()&0o022 != 0 {
				problems = append(problems, filepath.Base(sshDir)+" 目录权限过宽")
			}
		}
		if exists(keyPath) {
			if p, pErr := aclIssues(keyPath, nil, nil); pErr == nil && len(p) > 0 {
				problems = append(problems, p...)
			}
		}
		if len(problems) > 0 {
			keysOK = false
			keysDetail = strings.Join(problems, "；")
		}
	}
	r.Add("钥匙文件权限", passFail(keysOK), keysDetail, "")
}

func (b *unixPlatformBase) syncRestoredAuthorizedKeys(ctx context.Context, e *Engine, m *manifest) {
	keyPath := b.authorizedKeysPath()
	if slices.ContainsFunc(m.Files, func(f manifestFile) bool { return samePath(f.Path, keyPath) }) {
		e.syncProdKeyMetaFromFile(keyPath, "", LocalKey{})
		if exists(keyPath) {
			_ = b.chmodFile(ctx, "600", keyPath)
		}
	}
}

func (b *unixPlatformBase) planUnixKeySetup(e *Engine, o *Options) ([]string, error) {
	e.needsAdmin = false
	if _, err := e.readPublicKey(o); err != nil {
		return nil, usage("请输入有效的 OpenSSH 公钥（一整行）。").withField("publicKey")
	}
	targetFile := b.authorizedKeysPath()
	return []string{fmt.Sprintf("追加到 %s 并设为 0600 权限（先备份）", filepath.Base(targetFile))}, nil
}

func (b *unixPlatformBase) planUnixKeyRevoke(e *Engine, o *Options) ([]string, error) {
	e.needsAdmin = false
	fp, err := o.Need("fingerprint")
	if err != nil {
		return nil, err
	}
	fp = strings.TrimSpace(fp)
	if !ValidRevokeFingerprint(fp) {
		return nil, usage("无效的公钥指纹。").withField("fingerprint")
	}
	targetFile := b.authorizedKeysPath()
	existing, err := readTextOr(targetFile, "")
	if err != nil {
		return nil, err
	}
	if updated, _, found := removeKeyByFingerprint(existing, fp); found {
		if len(parseAuthorizedKeysList(updated, filepath.Base(targetFile), nil, "")) == 0 {
			pwLogin, pwErr := b.isPasswordLoginEnabled()
			if pwErr != nil {
				return nil, pwErr
			}
			if !pwLogin {
				e.Report.Add("授权钥匙", "FAIL", revokeLastKeyLockoutMessage, "")
				e.Report.Meta.Set("needsAdmin", false)
				e.Report.Meta.Set("reason", "NO_AUTHORIZED_KEYS")
				return nil, nil
			}
		}
		return []string{fmt.Sprintf("从 %s 删除并设为 0600 权限（先备份）", filepath.Base(targetFile))}, nil
	}
	return nil, usage("找不到这把授权钥匙。").withCode("NOT_FOUND").withField("fingerprint")
}

func (b *unixPlatformBase) applyAddKey(ctx context.Context, e *Engine, o *Options) error {
	e.Report.Meta.Set("needsAdmin", false)
	pub, err := e.readPublicKey(o)
	if err != nil {
		return usage("请输入有效的 OpenSSH 公钥（一整行）。").withField("publicKey")
	}
	targetFile := b.authorizedKeysPath()
	sshDir := filepath.Dir(targetFile)
	label := cmp.Or(pub.Comment, pub.Fingerprint)
	if err := e.begin("添加授权公钥", "添加授权钥匙 "+label); err != nil {
		return err
	}
	entry := newManualLocalKey(pub, targetFile)
	if err := e.guarded(false, func() error {
		if err := os.MkdirAll(sshDir, 0o700); err != nil {
			return err
		}
		if err := b.chmodFile(ctx, "700", sshDir); err != nil {
			return err
		}
		if err := e.snap.track(targetFile); err != nil {
			return err
		}
		existing, err := readTextOr(targetFile, "")
		if err != nil {
			return err
		}
		if err := atomicWrite(targetFile, mergeKey(existing, pub)); err != nil {
			return err
		}
		return b.chmodFile(ctx, "600", targetFile)
	}); err != nil {
		return err
	}
	e.syncProdKeyMetaFromFile(targetFile, pub.Fingerprint, entry)
	e.Report.Meta.Set("fingerprint", pub.Fingerprint)
	e.Report.Add("授权钥匙", "PASS", fmt.Sprintf("已添加 %s 并设为 0600 权限", label), "")
	return nil
}

func (b *unixPlatformBase) applyRevokeKey(ctx context.Context, e *Engine, o *Options) error {
	e.Report.Meta.Set("needsAdmin", false)
	fp, err := o.Need("fingerprint")
	if err != nil {
		return err
	}
	fp = strings.TrimSpace(fp)
	if !ValidRevokeFingerprint(fp) {
		return usage("无效的公钥指纹。").withField("fingerprint")
	}
	targetFile := b.authorizedKeysPath()
	existing, err := readTextOr(targetFile, "")
	if err != nil {
		return err
	}
	updated, removed, found := removeKeyByFingerprint(existing, fp)
	if !found {
		return usage("找不到这把授权钥匙。").withCode("NOT_FOUND").withField("fingerprint")
	}
	if len(parseAuthorizedKeysList(updated, filepath.Base(targetFile), nil, "")) == 0 {
		pwLogin, pwErr := b.isPasswordLoginEnabled()
		if pwErr != nil {
			return pwErr
		}
		if !pwLogin {
			e.Report.Add("授权钥匙", "FAIL", revokeLastKeyLockoutMessage, "")
			e.Report.Meta.Set("reason", "NO_AUTHORIZED_KEYS")
			return nil
		}
	}
	label := cmp.Or(removed.Comment, fp)
	if err := e.begin("删除授权公钥", "删除授权钥匙 "+label); err != nil {
		return err
	}
	if err := e.guarded(false, func() error {
		if err := e.snap.track(targetFile); err != nil {
			return err
		}
		if err := atomicWrite(targetFile, updated); err != nil {
			return err
		}
		return b.chmodFile(ctx, "600", targetFile)
	}); err != nil {
		return err
	}
	e.syncProdKeyMetaFromFile(targetFile, "", LocalKey{})
	e.Report.Add("授权钥匙", "PASS", fmt.Sprintf("已删除 %s 并设为 0600 权限", label), "")
	return nil
}
