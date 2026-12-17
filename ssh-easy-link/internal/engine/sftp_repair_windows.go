package engine

import (
	"encoding/binary"
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf16"
	"unsafe"
)

const environmentKey = `SYSTEM\CurrentControlSet\Control\Session Manager\Environment`

func readMachinePath(k registry.Key) (machinePath, error) {
	buf := make([]byte, 65534)
	n, kind, err := k.GetValue("Path", buf)
	if err == registry.ErrNotExist {
		return machinePath{}, nil
	}
	if err != nil || n < 2 || n%2 != 0 || kind != registry.SZ && kind != registry.EXPAND_SZ {
		return machinePath{}, usage(unsafePath).withCode("SFTP_PATH_UNSAFE")
	}
	units := make([]uint16, n/2)
	for i := range units {
		units[i] = binary.LittleEndian.Uint16(buf[i*2:])
	}
	raw := string(utf16.Decode(units[:len(units)-1]))
	if units[len(units)-1] != 0 || strings.ContainsAny(raw, "\x00\ufffd") {
		return machinePath{}, usage(unsafePath).withCode("SFTP_PATH_UNSAFE")
	}
	p := machinePath{true, "REG_SZ", raw}
	if kind == registry.EXPAND_SZ {
		p.Kind = "REG_EXPAND_SZ"
	}
	return p, nil
}

func fixedDirectory(dir string) bool {
	root, err := windows.UTF16PtrFromString(filepath.VolumeName(dir) + `\`)
	return err == nil && len(filepath.VolumeName(dir)) == 2 && windows.GetDriveType(root) == windows.DRIVE_FIXED
}

func conflictingSFTP(dir string) bool {
	if !fixedDirectory(dir) || noLinks(dir) != nil {
		return true
	}
	for _, name := range []string{"sftp-server.exe", "sftp-server", "sftp-server.com", "sftp-server.bat", "sftp-server.cmd"} {
		if _, err := os.Lstat(filepath.Join(dir, name)); !os.IsNotExist(err) {
			return true
		}
	}
	return false
}

func protectedOpenSSH(path string, dir bool) bool {
	info, err := os.Lstat(path)
	if err != nil || dir != info.IsDir() || !dir && !info.Mode().IsRegular() || noLinks(path) != nil {
		return false
	}
	sd, err := windows.GetNamedSecurityInfo(path, windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION)
	if err != nil {
		return false
	}
	trusted := func(sid *windows.SID) bool {
		switch sid.String() {
		case sidSystem, sidAdmins, "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464":
			return true
		}
		return false
	}
	owner, _, err := sd.Owner()
	if err != nil || owner == nil || !trusted(owner) {
		return false
	}
	acl, _, err := sd.DACL()
	if err != nil || acl == nil {
		return false
	}
	for i := uint32(0); i < uint32(acl.AceCount); i++ {
		var a *windows.ACCESS_ALLOWED_ACE
		if windows.GetAce(acl, i, &a) != nil {
			return false
		}
		if a.Header.AceFlags&windows.INHERIT_ONLY_ACE != 0 || a.Header.AceType == windows.ACCESS_DENIED_ACE_TYPE {
			continue
		}
		if a.Header.AceType != windows.ACCESS_ALLOWED_ACE_TYPE {
			return false
		}
		const write = windows.GENERIC_ALL | windows.GENERIC_WRITE | windows.WRITE_DAC | windows.WRITE_OWNER | windows.DELETE | windows.FILE_WRITE_DATA | windows.FILE_APPEND_DATA | windows.FILE_WRITE_EA | windows.FILE_WRITE_ATTRIBUTES | 0x40
		if a.Mask&write != 0 && !trusted((*windows.SID)(unsafe.Pointer(&a.SidStart))) {
			return false
		}
	}
	return true
}

func trustedService(s *sshdService) bool {
	image, ok := registryString(serviceKey, "ImagePath")
	argv, err := windows.DecomposeCommandLine(image)
	if !ok || err != nil || len(argv) != 1 && len(argv) != 3 || !strings.EqualFold(argv[0], s.exe) {
		return false
	}
	if len(argv) == 3 && (argv[1] != "-f" || argv[2] != s.config) {
		return false
	}
	if len(argv) == 1 {
		data, err := windows.KnownFolderPath(windows.FOLDERID_ProgramData, 0)
		if err != nil || !strings.EqualFold(filepath.Join(data, "ssh", "sshd_config"), s.config) {
			return false
		}
	}
	sys, err := windows.GetSystemDirectory()
	if err != nil {
		return false
	}
	programs, err := windows.KnownFolderPath(windows.FOLDERID_ProgramFiles, 0)
	if err != nil {
		return false
	}
	for _, base := range []string{sys, programs} {
		for _, name := range []string{"OpenSSH", "OpenSSH-Win64"} {
			dir := filepath.Join(base, name)
			if strings.EqualFold(s.exe, filepath.Join(dir, "sshd.exe")) {
				return fixedDirectory(dir) && protectedOpenSSH(base, true) && protectedOpenSSH(dir, true) && protectedOpenSSH(s.exe, false) && protectedOpenSSH(filepath.Join(dir, "sftp-server.exe"), false)
			}
		}
	}
	return false
}

func (e *Engine) windowsSFTP(o *Options) (sftpState, error) {
	var st sftpState
	s, err := e.host.mustService()
	if err != nil || !trustedService(s) {
		return st, usage(unsupportedSFTP).withCode("SFTP_UNTRUSTED")
	}
	st.Directory = filepath.Dir(s.exe)
	if o != nil {
		if !fixedDirectory(s.config) || noLinks(s.config) != nil {
			return st, usage(unsafeSFTP).withCode("SFTP_CONFIG_UNSAFE")
		}
		args := []string{"-T", "-f", s.config}
		for _, target := range []*string{&st.Effective, &st.Matched} {
			if target == &st.Matched {
				if !o.Has("user") {
					break
				}
				ip := o.Get("peer-ip", "")
				args = append(args, "-C", "user="+o.Get("user", "")+",addr="+ip+",host="+ip)
			}
			result, err := e.runner.Run(s.exe, args, 20*time.Second, nil)
			if err != nil || result.ExitCode != 0 {
				return st, usage(unsafeSFTP).withCode("SFTP_CONFIG_UNSAFE")
			}
			*target = result.Stdout
		}
	}
	key, err := registry.OpenKey(registry.LOCAL_MACHINE, environmentKey, registry.QUERY_VALUE)
	if err != nil {
		return st, usage(unsafePath).withCode("SFTP_PATH_READ")
	}
	defer key.Close()
	st.Path, err = readMachinePath(key)
	return st, err
}

func writeMachinePath(c machinePathChange) error {
	if sftpSandbox() || !realTokenIsElevated() {
		return usage(NeedAdminMessage).withCode("NEEDS_ADMIN")
	}
	failure := usage(failedPath).withCode("SFTP_PATH_WRITE")
	ktm := windows.NewLazySystemDLL("KtmW32.dll")
	create, commit := ktm.NewProc("CreateTransaction"), ktm.NewProc("CommitTransaction")
	open := windows.NewLazySystemDLL("advapi32.dll").NewProc("RegOpenKeyTransactedW")
	if create.Find() != nil || commit.Find() != nil || open.Find() != nil {
		return failure
	}
	tx, _, _ := create.Call(0, 0, 0, 0, 0, 0, 0)
	if windows.Handle(tx) == windows.InvalidHandle || tx == 0 {
		return failure
	}
	// Closing an uncommitted transaction aborts the staged registry update.
	defer windows.CloseHandle(windows.Handle(tx))
	subkey, _ := windows.UTF16PtrFromString(environmentKey)
	var key registry.Key
	status, _, _ := open.Call(uintptr(registry.LOCAL_MACHINE), uintptr(unsafe.Pointer(subkey)), 0, registry.QUERY_VALUE|registry.SET_VALUE, uintptr(unsafe.Pointer(&key)), tx, 0)
	if status != 0 {
		return failure
	}
	defer key.Close()
	if current, err := readMachinePath(key); err != nil || current != c.Before {
		return usage(stalePath).withCode("SFTP_PATH_DRIFT")
	}
	var err error
	switch {
	case !c.After.Exists:
		err = key.DeleteValue("Path")
	case c.After.Kind == "REG_EXPAND_SZ":
		err = key.SetExpandStringValue("Path", c.After.Raw)
	default:
		err = key.SetStringValue("Path", c.After.Raw)
	}
	if err != nil {
		return failure
	}
	if got, err := readMachinePath(key); err != nil || got != c.After {
		return failure
	}
	if ok, _, _ := commit.Call(tx); ok == 0 {
		return failure
	}
	return nil
}
