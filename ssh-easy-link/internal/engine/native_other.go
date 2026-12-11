//go:build !windows

package engine

import (
	"cmp"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

var (
	supported      = (runtime.GOOS == "linux" && runtime.GOARCH == "amd64") || (runtime.GOOS == "darwin" && runtime.GOARCH == "arm64")
	errUnsupported = errors.New("仅支持 Windows x64、Linux x64 与 macOS arm64。")
	posixSddlRe    = regexp.MustCompile(`^O:uid:(\d+)G:gid:(\d+)M:([0-7]{4})$`)
)

const posixModeModel = true

func fileAttributes(path string) (uint32, bool) {
	info, err := os.Lstat(path)
	if err != nil {
		return 0, false
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return reparsePoint, true
	}
	return 0, true
}

func invokingUserUIDGID() (int, int, bool) {
	if os.Geteuid() != 0 {
		return 0, 0, false
	}
	if u := lookupInvokingUnixUser(); u != nil && u.Uid != "" {
		uid, err1 := strconv.Atoi(u.Uid)
		gid, err2 := strconv.Atoi(u.Gid)
		if err1 == nil {
			if err2 != nil {
				gid = uid
			}
			return uid, gid, true
		}
	}
	for _, envName := range []string{"PKEXEC_UID", "SUDO_UID"} {
		if raw := strings.TrimSpace(os.Getenv(envName)); raw != "" {
			if uid, err := strconv.Atoi(raw); err == nil && uid >= 0 {
				gid := uid
				if rawGID := strings.TrimSpace(os.Getenv("SUDO_GID")); rawGID != "" {
					if g, gErr := strconv.Atoi(rawGID); gErr == nil && g >= 0 {
						gid = g
					}
				}
				return uid, gid, true
			}
		}
	}
	return 0, 0, false
}

func pathWithinDir(target, dir string) bool {
	if target == "" || dir == "" {
		return false
	}
	cleanTarget := filepath.Clean(absPath(target))
	cleanDir := filepath.Clean(absPath(dir))
	return cleanTarget == cleanDir || strings.HasPrefix(cleanTarget, cleanDir+string(filepath.Separator))
}

func pathInInvokingUserSpace(target string) bool {
	p := CurrentPaths()
	return pathWithinDir(target, p.Home) || pathWithinDir(target, p.Data)
}

func maybeLchownPosixFile(file, owner string) error {
	if os.Geteuid() != 0 {
		return nil
	}
	if uidText, ok := strings.CutPrefix(owner, "uid:"); ok {
		if uid, err := strconv.Atoi(uidText); err == nil && uid >= 0 {
			gid := uid
			if u, uErr := user.LookupId(uidText); uErr == nil && u != nil {
				if g, gErr := strconv.Atoi(u.Gid); gErr == nil && g >= 0 {
					gid = g
				}
			} else if invUID, invGID, ok := invokingUserUIDGID(); ok && invUID == uid {
				gid = invGID
			}
			return os.Lchown(file, uid, gid)
		}
	}
	if uid, gid, ok := invokingUserUIDGID(); ok && pathInInvokingUserSpace(file) {
		return os.Lchown(file, uid, gid)
	}
	return nil
}

func replaceFile(target, replacement string) error {
	if info, err := os.Lstat(target); err == nil {
		if info.Mode()&os.ModeSymlink != 0 {
			return fail("拒绝修改符号链接/联接：%s", target)
		}
		if err := os.Chmod(replacement, info.Mode().Perm()); err != nil {
			return err
		}
		if os.Geteuid() == 0 {
			if st, ok := info.Sys().(*syscall.Stat_t); ok && st != nil {
				if err := os.Lchown(replacement, int(st.Uid), int(st.Gid)); err != nil {
					return err
				}
			}
		}
	} else if errors.Is(err, os.ErrNotExist) {
		if uid, gid, ok := invokingUserUIDGID(); ok && pathInInvokingUserSpace(target) {
			if err := os.Lchown(replacement, uid, gid); err != nil {
				return err
			}
		}
	}
	return os.Rename(replacement, target)
}

func canonicalSid(text string) string { return text }

type invokingUserCacheKey struct {
	euid      int
	pkexecUID string
	sudoUID   string
	sudoUser  string
}

var (
	invokingUserMu     sync.Mutex
	invokingUserKey    invokingUserCacheKey
	invokingUserCached *user.User
	invokingUserValid  bool
)

func lookupInvokingUnixUser() *user.User {
	euid := os.Geteuid()
	if euid != 0 {
		return nil
	}
	key := invokingUserCacheKey{
		euid:      euid,
		pkexecUID: strings.TrimSpace(os.Getenv("PKEXEC_UID")),
		sudoUID:   strings.TrimSpace(os.Getenv("SUDO_UID")),
		sudoUser:  strings.TrimSpace(os.Getenv("SUDO_USER")),
	}
	invokingUserMu.Lock()
	if invokingUserValid && invokingUserKey == key {
		u := invokingUserCached
		invokingUserMu.Unlock()
		return u
	}
	invokingUserMu.Unlock()

	var resolved *user.User
	for _, raw := range []string{key.pkexecUID, key.sudoUID} {
		if raw != "" {
			if u, err := user.LookupId(raw); err == nil && u != nil {
				resolved = u
				break
			}
		}
	}
	if resolved == nil && key.sudoUser != "" && key.sudoUser != "root" {
		if u, err := user.Lookup(key.sudoUser); err == nil && u != nil {
			resolved = u
		}
	}

	invokingUserMu.Lock()
	invokingUserKey = key
	invokingUserCached = resolved
	invokingUserValid = true
	invokingUserMu.Unlock()
	return resolved
}

func currentUserSid() (string, error) {
	if u := lookupInvokingUnixUser(); u != nil && u.Uid != "" {
		return "uid:" + u.Uid, nil
	}
	if os.Geteuid() == 0 {
		for _, envName := range []string{"PKEXEC_UID", "SUDO_UID"} {
			if raw := strings.TrimSpace(os.Getenv(envName)); raw != "" && digits.MatchString(raw) {
				return "uid:" + raw, nil
			}
		}
	}
	return fmt.Sprintf("uid:%d", os.Geteuid()), nil
}

func realTokenIsElevated() bool { return os.Geteuid() == 0 }

func getSddl(path string) (string, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return "", err
	}
	uid, gid := os.Geteuid(), os.Getegid()
	if st, ok := info.Sys().(*syscall.Stat_t); ok && st != nil {
		uid = int(st.Uid)
		gid = int(st.Gid)
	}
	return fmt.Sprintf("O:uid:%dG:gid:%dM:%04o", uid, gid, info.Mode().Perm()), nil
}

func validSddl(sddl string) bool {
	return posixSddlRe.MatchString(sddl)
}

func setSddl(path, sddl string, setOwner, setGroup bool) error {
	m := posixSddlRe.FindStringSubmatch(sddl)
	if m == nil {
		return errors.New("无法解析 POSIX 权限描述。")
	}
	uid, _ := strconv.Atoi(m[1])
	gid, _ := strconv.Atoi(m[2])
	perm64, _ := strconv.ParseUint(m[3], 8, 32)
	if err := os.Chmod(path, os.FileMode(perm64)); err != nil {
		return err
	}
	if os.Geteuid() == 0 && (setOwner || setGroup) {
		targetUID, targetGID := -1, -1
		if setOwner {
			targetUID = uid
		}
		if setGroup {
			targetGID = gid
		}
		if err := os.Chown(path, targetUID, targetGID); err != nil {
			return err
		}
	}
	return nil
}

func lookupAccountName(sidText string) (string, error) {
	if uid, ok := strings.CutPrefix(sidText, "uid:"); ok {
		if u, err := user.LookupId(uid); err == nil && u != nil {
			return u.Username, nil
		}
	}
	return "", errUnsupported
}

func tryAcquireMutex(string) (func(), error) {
	dataDir := CurrentPaths().Data
	if err := noLinks(dataDir); err != nil {
		return nil, err
	}
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return nil, err
	}
	_ = maybeLchownPosixFile(dataDir, "")
	lockPath := filepath.Join(dataDir, "mutation.lock")
	f, err := os.OpenFile(lockPath, os.O_CREATE|os.O_RDWR|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0o600)
	if err != nil {
		return nil, err
	}
	_ = f.Chmod(0o600)
	if uid, gid, ok := invokingUserUIDGID(); ok {
		_ = f.Chown(uid, gid)
	}
	info, err := f.Stat()
	if err != nil {
		_ = f.Close()
		return nil, err
	}
	if !info.Mode().IsRegular() {
		_ = f.Close()
		return nil, errors.New("互斥锁文件不是普通文件。")
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		_ = f.Close()
		if errors.Is(err, syscall.EWOULDBLOCK) || errors.Is(err, syscall.EAGAIN) {
			return nil, nil
		}
		return nil, err
	}
	released := false
	return func() {
		if released {
			return
		}
		released = true
		_ = syscall.Flock(int(f.Fd()), syscall.LOCK_UN)
		_ = f.Close()
	}, nil
}

func registryKeyExists(string) bool                { return false }
func registryString(string, string) (string, bool) { return "", false }
func registryDword(string, string) (uint32, bool)  { return 0, false }
func registrySubkeys(string) []string              { return nil }
func serviceStatus(string) (*serviceState, error)  { return nil, errUnsupported }
func tcpListeners() ([]listener, error)            { return nil, errUnsupported }
func localUser(string) (*localUserInfo, error)     { return nil, errUnsupported }
func birthTime(os.FileInfo) (time.Time, bool)      { return time.Time{}, false }
func hideWindow(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
}
func saveConsoleModes() func()                     { return func() {} }
func firewallRulePeers(string, int) ([]string, bool) {
	return nil, false
}

type plainProcess struct{ cmd *exec.Cmd }

func (p plainProcess) kill() {
	if p.cmd == nil || p.cmd.Process == nil {
		return
	}
	if p.cmd.SysProcAttr != nil && p.cmd.SysProcAttr.Setpgid && p.cmd.Process.Pid > 0 {
		if err := syscall.Kill(-p.cmd.Process.Pid, syscall.SIGKILL); err == nil {
			return
		}
	}
	_ = p.cmd.Process.Kill()
}
func (p plainProcess) close() {}

func startGroup(cmd *exec.Cmd) (procGroup, error) {
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	return plainProcess{cmd}, nil
}

func defaultPlatformName() string {
	if runtime.GOOS == "darwin" {
		return "macos"
	}
	return "linux"
}

func defaultUserHome() string {
	if u := lookupInvokingUnixUser(); u != nil && u.HomeDir != "" {
		return u.HomeDir
	}
	home, _ := os.UserHomeDir()
	return home
}

func defaultUserName() string {
	if os.Geteuid() == 0 {
		if u := lookupInvokingUnixUser(); u != nil && u.Username != "" {
			return lastSegment(u.Username)
		}
		if sudoUser := strings.TrimSpace(os.Getenv("SUDO_USER")); sudoUser != "" && sudoUser != "root" {
			return lastSegment(sudoUser)
		}
	}
	if name := os.Getenv("USERNAME"); name != "" && (os.Geteuid() != 0 || name != "root") {
		return name
	}
	if name := os.Getenv("USER"); name != "" && os.Geteuid() != 0 {
		return name
	}
	if u, err := user.Current(); err == nil && u.Username != "" {
		return lastSegment(u.Username)
	}
	return cmp.Or(os.Getenv("USER"), os.Getenv("USERNAME"), "")
}

func defaultDataDir(userHome string) string {
	if runtime.GOOS == "darwin" {
		return filepath.Join(userHome, "Library", "Application Support", "ssh-easy-link")
	}
	base := os.Getenv("XDG_DATA_HOME")
	if !filepath.IsAbs(base) || (os.Geteuid() == 0 && (lookupInvokingUnixUser() != nil || strings.TrimSpace(os.Getenv("PKEXEC_UID")) != "" || strings.TrimSpace(os.Getenv("SUDO_UID")) != "" || strings.TrimSpace(os.Getenv("SUDO_USER")) != "")) {
		base = ""
	}
	return filepath.Join(cmp.Or(base, filepath.Join(userHome, ".local", "share")), "ssh-easy-link")
}

func toolSearchDirs() []string {
	return []string{"/usr/bin", "/bin", "/usr/local/bin", "/opt/homebrew/bin"}
}

func toolExeSuffix() string { return "" }

