package main

import (
	"os"

	"golang.org/x/sys/windows"
)

// The exe is linked as a GUI program (-H=windowsgui) so a double-click opens no console window. Started from a
// terminal without redirection it has no standard handles; it then borrows the parent's console. Pipes and files
// handed over by the caller are kept as they are.
func attachConsole() {
	hasOut, hasErr, hasIn := usable(windows.STD_OUTPUT_HANDLE), usable(windows.STD_ERROR_HANDLE), usable(windows.STD_INPUT_HANDLE)
	defer enableColors()
	if hasOut && hasErr && hasIn {
		return
	}
	const attachParentProcess = ^uint32(0)
	if ok, _, _ := procAttachConsole.Call(uintptr(attachParentProcess)); ok == 0 {
		return
	}
	reopen := func(had bool, id uint32, name string, target **os.File) {
		if had {
			return
		}
		f, err := os.OpenFile(name, os.O_RDWR, 0)
		if err != nil {
			return
		}
		_ = windows.SetStdHandle(id, windows.Handle(f.Fd()))
		*target = f
	}
	reopen(hasOut, windows.STD_OUTPUT_HANDLE, "CONOUT$", &os.Stdout)
	reopen(hasErr, windows.STD_ERROR_HANDLE, "CONOUT$", &os.Stderr)
	reopen(hasIn, windows.STD_INPUT_HANDLE, "CONIN$", &os.Stdin)
}

// enableColors turns on ANSI escape handling for console output (legacy conhost has it off; Bun/libuv used to turn
// it on). Where Windows refuses, colors are switched off instead of printing raw escape codes.
func enableColors() {
	for _, id := range []uint32{windows.STD_OUTPUT_HANDLE, windows.STD_ERROR_HANDLE} {
		h, err := windows.GetStdHandle(id)
		var mode uint32
		if err != nil || windows.GetConsoleMode(h, &mode) != nil {
			continue // not a console: pipe or file, no colors are printed there
		}
		if windows.SetConsoleMode(h, mode|windows.ENABLE_VIRTUAL_TERMINAL_PROCESSING) != nil {
			_ = os.Setenv("NO_COLOR", "1")
		}
	}
}

var procAttachConsole = windows.NewLazySystemDLL("kernel32.dll").NewProc("AttachConsole")

func usable(id uint32) bool {
	h, err := windows.GetStdHandle(id)
	return err == nil && h != 0 && h != windows.InvalidHandle
}
