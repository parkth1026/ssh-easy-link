//go:build windows

package engine

import (
	"cmp"
	"errors"
	"fmt"
	"os"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

// Thin Win32 layer. Everything here is side-effect free unless the name says so.

const (
	supported      = true
	posixModeModel = false
)

var errUnsupported = errors.New("仅支持 Windows x64、Linux x64 与 macOS arm64。")

var (
	kernel32              = windows.NewLazySystemDLL("kernel32.dll")
	procReplaceFileW      = kernel32.NewProc("ReplaceFileW")
	iphlpapi              = windows.NewLazySystemDLL("iphlpapi.dll")
	procGetExtendedTcp    = iphlpapi.NewProc("GetExtendedTcpTable")
	netapi32              = windows.NewLazySystemDLL("netapi32.dll")
	procNetUserLocalGroup = netapi32.NewProc("NetUserGetLocalGroups")
)

func win32Error(what string, err error) error {
	var errno windows.Errno
	if errors.As(err, &errno) {
		return fmt.Errorf("%s失败（Win32 错误 %d）。", what, uint32(errno))
	}
	return fmt.Errorf("%s失败（%v）。", what, err)
}

func fileAttributes(path string) (uint32, bool) {
	p, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return 0, false
	}
	a, err := windows.GetFileAttributes(p)
	if err != nil {
		return 0, false
	}
	return a, true
}

// replaceFile swaps in the replacement with ReplaceFileW, which keeps the replaced file's DACL and attributes (a plain
// rename would lose them); falls back to os.Rename when the target does not exist yet.
func replaceFile(target, replacement string) error {
	t, _ := windows.UTF16PtrFromString(target)
	r, _ := windows.UTF16PtrFromString(replacement)
	ok, _, err := procReplaceFileW.Call(uintptr(unsafe.Pointer(t)), uintptr(unsafe.Pointer(r)), 0, 0, 0, 0)
	if ok == 0 {
		if errors.Is(err, windows.ERROR_FILE_NOT_FOUND) {
			return os.Rename(replacement, target)
		}
		return win32Error("替换文件", err)
	}
	return nil
}

// canonicalSid gives the S-1-… form for a SID string or SDDL alias (BA, SY, LA …); the input when Windows does not
// know it.
func canonicalSid(text string) string {
	sid, err := windows.StringToSid(text)
	if err != nil {
		return text
	}
	return sid.String()
}

var currentUserSid = sync.OnceValues(func() (string, error) {
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return "", win32Error("读取令牌用户", err)
	}
	return user.User.Sid.String(), nil
})

func realTokenIsElevated() bool { return windows.GetCurrentProcessToken().IsElevated() }

const securityInfo = windows.OWNER_SECURITY_INFORMATION | windows.GROUP_SECURITY_INFORMATION | windows.DACL_SECURITY_INFORMATION

func getSddl(path string) (string, error) {
	sd, err := windows.GetNamedSecurityInfo(path, windows.SE_FILE_OBJECT, securityInfo)
	if err != nil {
		return "", win32Error("读取文件权限", err)
	}
	return sd.String(), nil
}

func validSddl(sddl string) bool {
	_, err := windows.SecurityDescriptorFromString(sddl)
	return err == nil
}

// setSddl applies owner/group/DACL from an SDDL string. Owner and group are only written when asked (callers pass
// them only when they differ, so no restore privilege is needed). Protection follows the SDDL's own P flag, like .NET.
func setSddl(path, sddl string, owner, group bool) error {
	sd, err := windows.SecurityDescriptorFromString(sddl)
	if err != nil {
		return win32Error("解析权限描述", err)
	}
	control, _, _ := sd.Control()
	var info windows.SECURITY_INFORMATION = windows.DACL_SECURITY_INFORMATION
	if control&windows.SE_DACL_PROTECTED != 0 {
		info |= windows.PROTECTED_DACL_SECURITY_INFORMATION
	} else {
		info |= windows.UNPROTECTED_DACL_SECURITY_INFORMATION
	}
	var ownerSid, groupSid *windows.SID
	if s, _, err := sd.Owner(); owner && err == nil && s != nil {
		ownerSid, info = s, info|windows.OWNER_SECURITY_INFORMATION
	}
	if s, _, err := sd.Group(); group && err == nil && s != nil {
		groupSid, info = s, info|windows.GROUP_SECURITY_INFORMATION
	}
	dacl, _, _ := sd.DACL()
	if err := windows.SetNamedSecurityInfo(path, windows.SE_FILE_OBJECT, info, ownerSid, groupSid, dacl, nil); err != nil {
		return win32Error("写入文件权限", err)
	}
	return nil
}

func lookupAccountName(sidText string) (string, error) {
	sid, err := windows.StringToSid(sidText)
	if err != nil {
		return "", win32Error("解析 SID", err)
	}
	name, _, _, err := sid.LookupAccount("")
	if err != nil {
		return "", win32Error("查找账号", err)
	}
	return name, nil
}

// tryAcquireMutex takes the named global mutex shared with the C# version (Global\WindowsSshWizardMutation). It
// returns a release function, or nil when another instance holds it. A Windows mutex belongs to a thread, so the
// caller must stay on one OS thread (runtime.LockOSThread) until it releases.
func tryAcquireMutex(name string) (func(), error) {
	p, _ := windows.UTF16PtrFromString(name)
	handle, err := windows.CreateMutex(nil, false, p)
	if handle == 0 {
		return nil, win32Error("创建互斥锁", err)
	}
	wait, _ := windows.WaitForSingleObject(handle, 0)
	if wait != windows.WAIT_OBJECT_0 && wait != windows.WAIT_ABANDONED {
		windows.CloseHandle(handle)
		return nil, nil
	}
	return func() { _ = windows.ReleaseMutex(handle); windows.CloseHandle(handle) }, nil
}

func registryKeyExists(subkey string) bool {
	k, err := registry.OpenKey(registry.LOCAL_MACHINE, subkey, registry.READ)
	if err != nil {
		return false
	}
	k.Close()
	return true
}

// registryString reads REG_SZ / REG_EXPAND_SZ (expanded) under HKLM; ok=false when missing.
func registryString(subkey, value string) (string, bool) {
	k, err := registry.OpenKey(registry.LOCAL_MACHINE, subkey, registry.QUERY_VALUE)
	if err != nil {
		return "", false
	}
	defer k.Close()
	text, kind, err := k.GetStringValue(value)
	if err != nil {
		return "", false
	}
	if kind == registry.EXPAND_SZ {
		if expanded, err := registry.ExpandString(text); err == nil {
			text = expanded
		}
	}
	return text, true
}

func registryDword(subkey, value string) (uint32, bool) {
	k, err := registry.OpenKey(registry.LOCAL_MACHINE, subkey, registry.QUERY_VALUE)
	if err != nil {
		return 0, false
	}
	defer k.Close()
	v, kind, err := k.GetIntegerValue(value)
	if err != nil || kind != registry.DWORD {
		return 0, false
	}
	return uint32(v), true
}

func registrySubkeys(subkey string) []string {
	k, err := registry.OpenKey(registry.LOCAL_MACHINE, subkey, registry.ENUMERATE_SUB_KEYS)
	if err != nil {
		return nil
	}
	defer k.Close()
	names, _ := k.ReadSubKeyNames(-1)
	return names
}

// serviceStatus is SERVICE_STATUS_PROCESS for a service; nil when it is not installed.
func serviceStatus(name string) (*serviceState, error) {
	manager, err := windows.OpenSCManager(nil, nil, windows.SC_MANAGER_CONNECT)
	if err != nil {
		return nil, win32Error("打开服务管理器", err)
	}
	defer windows.CloseServiceHandle(manager)
	p, _ := windows.UTF16PtrFromString(name)
	service, err := windows.OpenService(manager, p, windows.SERVICE_QUERY_STATUS)
	if err != nil {
		if errors.Is(err, windows.ERROR_SERVICE_DOES_NOT_EXIST) {
			return nil, nil
		}
		return nil, win32Error("打开服务", err)
	}
	defer windows.CloseServiceHandle(service)
	var status windows.SERVICE_STATUS_PROCESS
	var needed uint32
	if err := windows.QueryServiceStatusEx(service, windows.SC_STATUS_PROCESS_INFO, (*byte)(unsafe.Pointer(&status)),
		uint32(unsafe.Sizeof(status)), &needed); err != nil {
		return nil, win32Error("查询服务状态", err)
	}
	return &serviceState{state: status.CurrentState, pid: status.ProcessId}, nil
}

// tcpListeners lists IPv4 TCP listeners with owning PIDs (MIB_TCPROW_OWNER_PID).
func tcpListeners() ([]listener, error) {
	const afInet, tcpTableOwnerPidListener = 2, 3
	var size uint32
	code, _, _ := procGetExtendedTcp.Call(0, uintptr(unsafe.Pointer(&size)), 0, afInet, tcpTableOwnerPidListener, 0)
	if code != 0 && code != uintptr(windows.ERROR_INSUFFICIENT_BUFFER) {
		return nil, win32Error("读取 TCP 监听表", windows.Errno(code))
	}
	size += 4096
	table := make([]byte, size)
	code, _, _ = procGetExtendedTcp.Call(uintptr(unsafe.Pointer(&table[0])), uintptr(unsafe.Pointer(&size)), 0, afInet, tcpTableOwnerPidListener, 0)
	if code != 0 {
		return nil, win32Error("读取 TCP 监听表", windows.Errno(code))
	}
	u32 := func(at int) uint32 { return *(*uint32)(unsafe.Pointer(&table[at])) }
	count := int(u32(0))
	rows := make([]listener, 0, count)
	for i := 0; i < count; i++ {
		at := 4 + i*24
		raw := u32(at + 8)
		rows = append(rows, listener{firstOctet: table[at+4], port: int(raw&255)<<8 | int(raw>>8&255), pid: u32(at + 20)})
	}
	return rows, nil
}

type userInfo23 struct {
	Name, FullName, Comment *uint16
	Flags                   uint32
	Sid                     *windows.SID
}

func localUser(name string) (*localUserInfo, error) {
	p, _ := windows.UTF16PtrFromString(name)
	var buffer *byte
	if err := windows.NetUserGetInfo(nil, p, 23, &buffer); err != nil {
		return nil, win32Error("读取本地账号", err)
	}
	u := (*userInfo23)(unsafe.Pointer(buffer))
	info := &localUserInfo{name: windows.UTF16PtrToString(u.Name), flags: u.Flags, sid: u.Sid.String()}
	windows.NetApiBufferFree(buffer)

	var groups *byte
	var got, total uint32
	n, _ := windows.UTF16PtrFromString(info.name)
	code, _, _ := procNetUserLocalGroup.Call(0, uintptr(unsafe.Pointer(n)), 0, 0, uintptr(unsafe.Pointer(&groups)), 0xFFFFFFFF,
		uintptr(unsafe.Pointer(&got)), uintptr(unsafe.Pointer(&total)))
	if groups != nil {
		defer windows.NetApiBufferFree(groups)
	}
	if code != 0 {
		return nil, win32Error("读取本地组", windows.Errno(code))
	}
	for _, g := range unsafe.Slice((**uint16)(unsafe.Pointer(groups)), got) {
		info.groups = append(info.groups, windows.UTF16PtrToString(g))
	}
	return info, nil
}

// birthTime is the file's creation time (NTFS keeps it with 100 ns precision).
func birthTime(info os.FileInfo) (time.Time, bool) {
	data, ok := info.Sys().(*syscall.Win32FileAttributeData)
	if !ok {
		return time.Time{}, false
	}
	return time.Unix(0, data.CreationTime.Nanoseconds()), true
}

const firewallRulesKey = `SYSTEM\CurrentControlSet\Services\SharedAccess\Parameters\FirewallPolicy\FirewallRules`

func firewallRulePeers(name string, port int) ([]string, bool) {
	raw, ok := registryString(firewallRulesKey, name)
	if !ok || raw == "" {
		return nil, false
	}
	wantPort := strconv.Itoa(port)
	active, allow, inbound, tcpProto, portMatch := false, false, false, false, false
	var peers []string
	for _, part := range strings.Split(raw, "|") {
		k, v, hasEq := strings.Cut(part, "=")
		if !hasEq {
			continue
		}
		switch strings.ToUpper(k) {
		case "ACTIVE":
			active = strings.EqualFold(v, "TRUE")
		case "ACTION":
			allow = strings.EqualFold(v, "Allow")
		case "DIR":
			inbound = strings.EqualFold(v, "In")
		case "PROTOCOL":
			tcpProto = v == "6" || strings.EqualFold(v, "TCP")
		case "LPORT":
			portMatch = v == wantPort
		case "RA4":
			addr := strings.TrimSpace(v)
			if slash := strings.IndexByte(addr, '/'); slash >= 0 {
				mask := addr[slash+1:]
				if mask == "32" || mask == "255.255.255.255" {
					addr = addr[:slash]
				}
			}
			if isV4(addr) {
				peers = append(peers, addr)
			}
		}
	}
	if !active || !allow || !inbound || !tcpProto || !portMatch {
		return nil, false
	}
	return peers, true
}

func defaultPlatformName() string { return "windows" }

func defaultUserHome() string {
	home, _ := os.UserHomeDir()
	return home
}

func defaultUserName() string {
	if name := os.Getenv("USERNAME"); name != "" {
		return name
	}
	if u, err := user.Current(); err == nil {
		return lastSegment(u.Username)
	}
	return ""
}

func defaultDataDir(userHome string) string {
	local := cmp.Or(os.Getenv("LOCALAPPDATA"), filepath.Join(userHome, "AppData", "Local"))
	return filepath.Join(local, "WindowsSshLink")
}

func toolSearchDirs() []string {
	return []string{
		filepath.Join(system32(), "OpenSSH"),
		filepath.Join(cmp.Or(os.Getenv("ProgramFiles"), `C:\Program Files`), "OpenSSH"),
	}
}

func toolExeSuffix() string { return ".exe" }

func maybeLchownPosixFile(string, string) error { return nil }
func finishReportFile(*os.File, string) error   { return nil }
