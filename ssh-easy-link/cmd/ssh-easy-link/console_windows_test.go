//go:build windows

package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"unsafe"

	"golang.org/x/sys/windows"

	"ssh-easy-link/internal/engine"
)

var procReadConsoleOutputCharacterW = windows.NewLazySystemDLL("kernel32.dll").NewProc("ReadConsoleOutputCharacterW")

// TestAttachConsoleWritesToParentConsole verifies that the -H=windowsgui binary prints to an interactive parent
// console when launched without redirected standard handles (no STARTF_USESTDHANDLES).
func TestAttachConsoleWritesToParentConsole(t *testing.T) {
	if exe := os.Getenv("SSH_EASY_LINK_CONSOLE_HELPER_TARGET"); exe != "" {
		runInAllocatedConsole(exe, os.Getenv("SSH_EASY_LINK_CONSOLE_HELPER_OUT"))
		return
	}

	goBin, err := exec.LookPath("go")
	if err != nil {
		goBin = filepath.Join(os.Getenv("ProgramFiles"), "Go", "bin", "go.exe")
	}
	guiExe := filepath.Join(t.TempDir(), "ssh-easy-link.exe")
	build := exec.Command(goBin, "build", "-ldflags", "-s -w -H=windowsgui", "-o", guiExe, ".")
	if out, err := build.CombinedOutput(); err != nil {
		t.Fatalf("go build windowsgui failed: %v\n%s", err, out)
	}

	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	capture := filepath.Join(t.TempDir(), "screen.txt")
	cmdLine, err := windows.UTF16PtrFromString(`"` + self + `" -test.run=^TestAttachConsoleWritesToParentConsole$`)
	if err != nil {
		t.Fatal(err)
	}
	envBlock, err := makeEnvBlock(append(os.Environ(),
		"SSH_EASY_LINK_CONSOLE_HELPER_TARGET="+guiExe,
		"SSH_EASY_LINK_CONSOLE_HELPER_OUT="+capture,
	))
	if err != nil {
		t.Fatal(err)
	}
	var si windows.StartupInfo
	si.Cb = uint32(unsafe.Sizeof(si))
	si.Flags = windows.STARTF_USESHOWWINDOW
	si.ShowWindow = windows.SW_HIDE
	var pi windows.ProcessInformation
	if err := windows.CreateProcess(nil, cmdLine, nil, nil, false, windows.CREATE_NEW_CONSOLE|windows.CREATE_UNICODE_ENVIRONMENT, &envBlock[0], nil, &si, &pi); err != nil {
		t.Fatalf("CreateProcess helper console: %v", err)
	}
	defer windows.CloseHandle(pi.Process)
	defer windows.CloseHandle(pi.Thread)
	if _, err := windows.WaitForSingleObject(pi.Process, 15000); err != nil {
		t.Fatal(err)
	}

	got, err := os.ReadFile(capture)
	if err != nil {
		t.Fatalf("read console capture: %v", err)
	}
	want := engine.Product + " " + engine.Version
	if !strings.Contains(string(got), want) {
		t.Fatalf("interactive console screen buffer missed --version output %q; got %q", want, strings.TrimSpace(string(got)))
	}
}

func runInAllocatedConsole(guiExe, outPath string) {
	cmdLine, err := windows.UTF16PtrFromString(`"` + guiExe + `" --version`)
	if err != nil {
		_ = os.WriteFile(outPath, []byte("err:"+err.Error()), 0o600)
		return
	}
	var si windows.StartupInfo
	si.Cb = uint32(unsafe.Sizeof(si))
	var pi windows.ProcessInformation
	if err := windows.CreateProcess(nil, cmdLine, nil, nil, false, 0, nil, nil, &si, &pi); err != nil {
		_ = os.WriteFile(outPath, []byte("err:"+err.Error()), 0o600)
		return
	}
	_, _ = windows.WaitForSingleObject(pi.Process, 10000)
	windows.CloseHandle(pi.Process)
	windows.CloseHandle(pi.Thread)

	conout, err := os.OpenFile("CONOUT$", os.O_RDWR, 0)
	if err != nil {
		_ = os.WriteFile(outPath, []byte("err:"+err.Error()), 0o600)
		return
	}
	defer conout.Close()

	buf := make([]uint16, 240)
	var read uint32
	procReadConsoleOutputCharacterW.Call(conout.Fd(), uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)), 0, uintptr(unsafe.Pointer(&read)))
	_ = os.WriteFile(outPath, []byte(windows.UTF16ToString(buf[:read])), 0o600)
}

func makeEnvBlock(env []string) ([]uint16, error) {
	var block []uint16
	for _, entry := range env {
		u, err := windows.UTF16FromString(entry)
		if err != nil {
			return nil, err
		}
		block = append(block, u...)
	}
	return append(block, 0), nil
}
