//go:build windows

package engine

import (
	"context"
	"errors"
	"runtime"
	"strings"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

const (
	seeMaskNoCloseProcess = 0x00000040
	seeMaskNoAsync        = 0x00000100
	swHide                = 0
)

var (
	shell32             = windows.NewLazySystemDLL("shell32.dll")
	procShellExecuteExW = shell32.NewProc("ShellExecuteExW")
)

type shellExecuteInfoW struct {
	cbSize       uint32
	fMask        uint32
	hwnd         uintptr
	lpVerb       *uint16
	lpFile       *uint16
	lpParameters *uint16
	lpDirectory  *uint16
	nShow        int32
	hInstApp     uintptr
	lpIDList     uintptr
	lpClass      *uint16
	hkeyClass    uintptr
	dwHotKey     uint32
	hIconMonitor uintptr
	hProcess     windows.Handle
}

func joinWindowsArgs(args []string) string {
	quoted := make([]string, len(args))
	for i, a := range args {
		quoted[i] = syscall.EscapeArg(a)
	}
	return strings.Join(quoted, " ")
}

func runShellExecuteElevated(ctx context.Context, exePath string, args []string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	verbPtr, err := windows.UTF16PtrFromString("runas")
	if err != nil {
		return err
	}
	filePtr, err := windows.UTF16PtrFromString(exePath)
	if err != nil {
		return err
	}
	paramsPtr, err := windows.UTF16PtrFromString(joinWindowsArgs(args))
	if err != nil {
		return err
	}

	var sei shellExecuteInfoW
	sei.cbSize = uint32(unsafe.Sizeof(sei))
	sei.fMask = seeMaskNoCloseProcess | seeMaskNoAsync
	sei.lpVerb = verbPtr
	sei.lpFile = filePtr
	sei.lpParameters = paramsPtr
	sei.nShow = swHide

	ret, _, callErr := procShellExecuteExW.Call(uintptr(unsafe.Pointer(&sei)))
	runtime.KeepAlive(verbPtr)
	runtime.KeepAlive(filePtr)
	runtime.KeepAlive(paramsPtr)
	runtime.KeepAlive(&sei)

	if ret == 0 {
		if errors.Is(callErr, windows.ERROR_CANCELLED) {
			return errElevationCancelled
		}
		return win32Error("请求管理员权限", callErr)
	}
	if sei.hProcess == 0 {
		return nil
	}
	defer windows.CloseHandle(sei.hProcess)

	cancelEvent, err := windows.CreateEvent(nil, 1, 0, nil)
	if err != nil {
		_ = windows.TerminateProcess(sei.hProcess, 1)
		return win32Error("创建取消事件", err)
	}
	defer windows.CloseHandle(cancelEvent)

	stop := context.AfterFunc(ctx, func() { _ = windows.SetEvent(cancelEvent) })
	defer stop()

	ev, waitErr := windows.WaitForMultipleObjects([]windows.Handle{sei.hProcess, cancelEvent}, false, windows.INFINITE)
	if ev == windows.WAIT_OBJECT_0+1 {
		_ = windows.TerminateProcess(sei.hProcess, 1)
		return ctx.Err()
	}
	return waitErr
}
