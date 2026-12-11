//go:build windows

package engine

import (
	"fmt"
	"os/exec"
	"path/filepath"
	"runtime"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

const hwndMessage = ^uintptr(2) // HWND_MESSAGE = (HWND)-3

var (
	user32                       = windows.NewLazySystemDLL("user32.dll")
	procCreateWindowExW          = user32.NewProc("CreateWindowExW")
	procDestroyWindow            = user32.NewProc("DestroyWindow")
	procRegisterClipboardFormatW = user32.NewProc("RegisterClipboardFormatW")
	procOpenClipboard            = user32.NewProc("OpenClipboard")
	procCloseClipboard           = user32.NewProc("CloseClipboard")
	procEmptyClipboard           = user32.NewProc("EmptyClipboard")
	procSetClipboardData         = user32.NewProc("SetClipboardData")
	procGetOpenClipboardWindow   = user32.NewProc("GetOpenClipboardWindow")
	procGetWindowThreadProcessId = user32.NewProc("GetWindowThreadProcessId")

	procGlobalAlloc   = kernel32.NewProc("GlobalAlloc")
	procGlobalLock    = kernel32.NewProc("GlobalLock")
	procGlobalUnlock  = kernel32.NewProc("GlobalUnlock")
	procGlobalFree    = kernel32.NewProc("GlobalFree")
	procRtlMoveMemory = kernel32.NewProc("RtlMoveMemory")
)

type win32Clipboard struct{}

// EmptyClipboard assigns clipboard ownership to the HWND passed to OpenClipboard; HWND 0 cannot own multi-format
// publication reliably, so we create a transient message-only STATIC window on this locked OS thread.
func (win32Clipboard) CreateWindow() uintptr {
	cls, err := windows.UTF16PtrFromString("STATIC")
	if err != nil {
		return 0
	}
	empty, err := windows.UTF16PtrFromString("")
	if err != nil {
		return 0
	}
	hwnd, _, _ := procCreateWindowExW.Call(
		0,
		uintptr(unsafe.Pointer(cls)),
		uintptr(unsafe.Pointer(empty)),
		0, 0, 0, 0, 0,
		hwndMessage,
		0, 0, 0,
	)
	runtime.KeepAlive(cls)
	runtime.KeepAlive(empty)
	return hwnd
}

func (win32Clipboard) DestroyWindow(hwnd uintptr) {
	_, _, _ = procDestroyWindow.Call(hwnd)
}

func (win32Clipboard) Register(name string) uint32 {
	ptr, err := windows.UTF16PtrFromString(name)
	if err != nil {
		return 0
	}
	id, _, _ := procRegisterClipboardFormatW.Call(uintptr(unsafe.Pointer(ptr)))
	runtime.KeepAlive(ptr)
	return uint32(id)
}

func (win32Clipboard) Alloc(bytes int) uintptr {
	mem, _, _ := procGlobalAlloc.Call(ghnd, uintptr(bytes))
	return mem
}

func (win32Clipboard) Lock(memory uintptr) uintptr {
	ptr, _, _ := procGlobalLock.Call(memory)
	return ptr
}

func (win32Clipboard) Unlock(memory uintptr) {
	_, _, _ = procGlobalUnlock.Call(memory)
}

func (win32Clipboard) Copy(dest uintptr, bytes []byte) {
	if len(bytes) == 0 {
		return
	}
	_, _, _ = procRtlMoveMemory.Call(dest, uintptr(unsafe.Pointer(&bytes[0])), uintptr(len(bytes)))
	runtime.KeepAlive(bytes)
}

func (win32Clipboard) Free(memory uintptr) {
	_, _, _ = procGlobalFree.Call(memory)
}

func (win32Clipboard) Open(hwnd uintptr) bool {
	r, _, _ := procOpenClipboard.Call(hwnd)
	return r != 0
}

func (win32Clipboard) Empty() bool {
	r, _, _ := procEmptyClipboard.Call()
	return r != 0
}

func (win32Clipboard) Set(format uint32, memory uintptr) bool {
	r, _, _ := procSetClipboardData.Call(uintptr(format), memory)
	return r != 0
}

func (win32Clipboard) Close() {
	_, _, _ = procCloseClipboard.Call()
}
func (win32Clipboard) OwnerProcessName() string {
	hwnd, _, _ := procGetOpenClipboardWindow.Call()
	if hwnd == 0 {
		return ""
	}
	var pid uint32
	_, _, _ = procGetWindowThreadProcessId.Call(hwnd, uintptr(unsafe.Pointer(&pid)))
	if pid == 0 {
		return ""
	}
	hProc, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
	if err != nil || hProc == 0 {
		return ""
	}
	defer windows.CloseHandle(hProc)
	buf := make([]uint16, windows.MAX_PATH*4)
	size := uint32(len(buf))
	if err := windows.QueryFullProcessImageName(hProc, 0, &buf[0], &size); err != nil || size == 0 {
		return ""
	}
	return filepath.Base(windows.UTF16ToString(buf[:size]))
}

func newClipboardNative() (ClipboardNative, error) {
	return win32Clipboard{}, nil
}

// Win32 HWND ownership and OpenClipboard/CloseClipboard affinity are per OS thread.
func writeClipboardFormatsOnOSThread(text string, formats []string, makeNative func() (ClipboardNative, error)) (bool, bool, string) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	native, err := makeNative()
	if err != nil || native == nil {
		return false, false, ""
	}
	return WriteClipboardToNative(text, formats, native, time.Sleep)
}

// cmd.exe does not understand Go EscapeArg's backslash-escaped quotes; pass a raw /d /s /k command line and
// allocate CREATE_NEW_CONSOLE because the parent binary uses the windowsgui subsystem.
func startDetachedTerminal(sshPath, alias string) error {
	cmdExe := filepath.Join(system32(), "cmd.exe")
	cmd := exec.Command(cmdExe)
	cmd.SysProcAttr = &syscall.SysProcAttr{
		CreationFlags: windows.CREATE_NEW_CONSOLE,
		CmdLine:       fmt.Sprintf(`"%s" /d /s /k ""%s" %s"`, cmdExe, sshPath, alias),
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	_ = cmd.Process.Release()
	return nil
}

func startDetachedExplorer(target string) error {
	cmd := exec.Command(filepath.Join(systemRoot(), "explorer.exe"), target)
	if err := cmd.Start(); err != nil {
		return err
	}
	_ = cmd.Process.Release()
	return nil
}
