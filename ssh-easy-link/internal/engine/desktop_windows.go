//go:build windows

package engine

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
)

func formatWindowsSSHCommand(sshPath string, sshArgs []string) string {
	parts := make([]string, 0, 1+len(sshArgs))
	parts = append(parts, `"`+sshPath+`"`)
	for _, a := range sshArgs {
		if strings.Contains(a, `"`) {
			parts = append(parts, a)
		} else {
			parts = append(parts, `"`+a+`"`)
		}
	}
	return strings.Join(parts, " ")
}

func buildWindowsTerminalCmdLine(cmdExe, sshPath string, sshArgs []string) string {
	return fmt.Sprintf(`"%s" /d /s /k "%s"`, cmdExe, formatWindowsSSHCommand(sshPath, sshArgs))
}

// Go's os/exec unconditionally sets STARTF_USESTDHANDLES and binds nil Stdin/Stdout/Stderr to NUL, which detaches
// cmd.exe and ssh.exe from the newly allocated console (isatty=0, immediate EOF on NUL). Call CreateProcessW
// directly without STARTF_USESTDHANDLES so Windows attaches CONIN$/CONOUT$ (and Win11 ConPTY/Windows Terminal).
func startNewConsoleProcess(appPath, cmdLine, workDir string, showWindow uint16) (uint32, error) {
	appPtr, err := windows.UTF16PtrFromString(appPath)
	if err != nil {
		return 0, err
	}
	cmdBuf, err := windows.UTF16FromString(cmdLine)
	if err != nil {
		return 0, err
	}
	var dirPtr *uint16
	if workDir != "" {
		if info, statErr := os.Stat(workDir); statErr == nil && info.IsDir() {
			dirPtr, _ = windows.UTF16PtrFromString(workDir)
		}
	}

	var si windows.StartupInfo
	si.Cb = uint32(unsafe.Sizeof(si))
	si.Flags = windows.STARTF_USESHOWWINDOW
	si.ShowWindow = showWindow

	baseFlags := uint32(windows.CREATE_NEW_CONSOLE | windows.CREATE_UNICODE_ENVIRONMENT)
	var pi windows.ProcessInformation
	err = windows.CreateProcess(
		appPtr,
		&cmdBuf[0],
		nil,
		nil,
		false,
		baseFlags|windows.CREATE_BREAKAWAY_FROM_JOB,
		nil,
		dirPtr,
		&si,
		&pi,
	)
	if err != nil {
		err = windows.CreateProcess(
			appPtr,
			&cmdBuf[0],
			nil,
			nil,
			false,
			baseFlags,
			nil,
			dirPtr,
			&si,
			&pi,
		)
	}
	if err != nil {
		return 0, err
	}
	_ = windows.CloseHandle(pi.Thread)
	_ = windows.CloseHandle(pi.Process)
	return pi.ProcessId, nil
}

func startDetachedTerminal(sshPath string, sshArgs ...string) error {
	cmdExe := filepath.Join(system32(), "cmd.exe")
	cmdLine := buildWindowsTerminalCmdLine(cmdExe, sshPath, sshArgs)
	showWindow := uint16(windows.SW_SHOWNORMAL)
	if os.Getenv("SSH_EASY_LINK_TERMINAL_HIDE") == "1" {
		showWindow = windows.SW_HIDE
	}
	_, err := startNewConsoleProcess(cmdExe, cmdLine, CurrentPaths().Home, showWindow)
	return err
}

// ShellExecuteW with verb "explore" opens target strictly as a folder view without passing through explorer.exe's
// command-line tokenizer (which treats ',' and '=' in directory names as option delimiters) and refuses to execute files.
func startDetachedExplorer(target string) error {
	verb, err := windows.UTF16PtrFromString("explore")
	if err != nil {
		return err
	}
	targetPtr, err := windows.UTF16PtrFromString(target)
	if err != nil {
		return err
	}
	return windows.ShellExecute(0, verb, targetPtr, nil, nil, windows.SW_SHOWNORMAL)
}

// ShellExecuteW dispatches the URL directly to the registered HTTP protocol handler without passing through
// explorer.exe's command-line tokenizer (which treats unquoted '=' in '#t=<token>' as an argument delimiter).
func openDefaultBrowserNative(rawURL string) error {
	verb, err := windows.UTF16PtrFromString("open")
	if err != nil {
		return err
	}
	target, err := windows.UTF16PtrFromString(rawURL)
	if err != nil {
		return err
	}
	return windows.ShellExecute(0, verb, target, nil, nil, windows.SW_SHOWNORMAL)
}
