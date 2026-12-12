//go:build windows

package engine

import (
	"encoding/base64"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

func formatWindowsSSHCommand(sshPath string, sshArgs []string) string {
	parts := make([]string, 0, 1+len(sshArgs))
	parts = append(parts, `"`+sshPath+`"`)
	for _, a := range sshArgs {
		if strings.HasPrefix(a, `"`) {
			parts = append(parts, syscall.EscapeArg(a))
		} else if strings.Contains(a, `"`) {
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

func localShellPath(shell string) string {
	programs := os.Getenv("ProgramFiles")
	var candidates []string
	switch shell {
	case "pwsh":
		candidates = append(candidates, filepath.Join(programs, "PowerShell", "7", "pwsh.exe"))
		if exe, err := exec.LookPath("pwsh.exe"); err == nil {
			candidates = append(candidates, exe)
		}
	case "powershell":
		candidates = []string{filepath.Join(system32(), "WindowsPowerShell", "v1.0", "powershell.exe")}
	case "gitbash":
		roots := []string{filepath.Join(programs, "Git"), filepath.Join(os.Getenv("LOCALAPPDATA"), "Programs", "Git")}
		if git, err := exec.LookPath("git.exe"); err == nil {
			roots = append(roots, filepath.Dir(filepath.Dir(git)))
		}
		for _, root := range roots {
			candidates = append(candidates, filepath.Join(root, "usr", "bin", "bash.exe"))
		}
	case "cmd":
		candidates = []string{filepath.Join(system32(), "cmd.exe")}
	}
	for _, exe := range candidates {
		if filepath.IsAbs(exe) && exists(exe) {
			return exe
		}
	}
	return ""
}

func selectLocalShell(preference string, lookup func(string) string) (string, string) {
	for _, name := range []string{preference, "pwsh", "powershell", "gitbash", "cmd"} {
		if exe := lookup(name); exe != "" {
			return name, exe
		}
	}
	return "", ""
}

// A remote prompt can clear the screen and replace the window title. Let
// the web page identify the local pwsh binary without running a second shell.
func localShellLabel(shell, exe string) string {
	label := shellLabels[shell]
	if shell != "pwsh" {
		return label
	}
	n, err := windows.GetFileVersionInfoSize(exe, nil)
	if err != nil || n == 0 || n > 1<<20 {
		return label
	}
	buf := make([]byte, n)
	block := unsafe.Pointer(&buf[0])
	if windows.GetFileVersionInfo(exe, 0, n, block) != nil {
		return label
	}
	var info *windows.VS_FIXEDFILEINFO
	var size uint32
	if windows.VerQueryValue(block, `\`, unsafe.Pointer(&info), &size) != nil || info == nil || uintptr(size) < unsafe.Sizeof(*info) {
		return label
	}
	return fmt.Sprintf("PowerShell %d.%d.%d", info.FileVersionMS>>16, info.FileVersionMS&0xffff, info.FileVersionLS>>16)
}

func windowsTerminalCommand(shell, exe, sshPath string, args []string, hidden bool) string {
	switch shell {
	case "pwsh", "powershell":
		// Preserve the Windows argument list verbatim, including quoted SSH paths.
		const run = `$v='PowerShell '+$PSVersionTable.PSVersion
[Console]::Title=$v+' - Local SSH'
[Console]::WriteLine('本机 '+$v+' · 正在连接，登录后使用远端默认环境。')
$p=[Diagnostics.ProcessStartInfo]::new()
$p.UseShellExecute=$false
$p.FileName=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('%s'))
$p.Arguments=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('%s'))
$child=[Diagnostics.Process]::Start($p)
$child.WaitForExit()
[Console]::Title=$v+' - Local'
[Console]::WriteLine('SSH 会话已结束，当前是本机 '+$v+'。')`
		script := fmt.Sprintf(run, base64.StdEncoding.EncodeToString([]byte(sshPath)), base64.StdEncoding.EncodeToString([]byte(windows.ComposeCommandLine(args))))
		flags := []string{exe, "-NoLogo", "-NoProfile"}
		if !hidden {
			flags = append(flags, "-NoExit")
		}
		return windows.ComposeCommandLine(append(flags, "-Command", script))
	case "gitbash":
		// Use Git's Bash directly. Pass the native client and its arguments as
		// positional parameters to avoid script interpolation and MSYS conversions.
		script := `echo '本机 Git Bash · 正在连接，登录后使用远端默认环境。'; MSYS2_ARG_CONV_EXCL='*' "$@"`
		if !hidden {
			script += `; echo 'SSH 会话已结束，当前是本机 Git Bash。'; exec /usr/bin/bash --login -i`
		}
		return windows.ComposeCommandLine(append([]string{exe, "--noprofile", "--norc", "-c", script, "ssh-easy-link", filepath.ToSlash(sshPath)}, args...))
	default:
		cmdLine := buildWindowsTerminalCmdLine(exe, sshPath, args)
		if hidden {
			return strings.Replace(cmdLine, " /k ", " /c ", 1)
		}
		return cmdLine
	}
}

func startDetachedTerminal(sshPath string, args []string, pref string) (string, error) {
	shell, app := selectLocalShell(pref, localShellPath)
	if app == "" {
		return "", fmt.Errorf("未找到本机终端")
	}
	showWindow := uint16(windows.SW_SHOWNORMAL)
	hidden := os.Getenv("SSH_EASY_LINK_TERMINAL_HIDE") == "1"
	if hidden {
		showWindow = windows.SW_HIDE
	}
	cmdLine := windowsTerminalCommand(shell, app, sshPath, args, hidden)
	_, err := startNewConsoleProcess(app, cmdLine, CurrentPaths().Home, showWindow)
	label := localShellLabel(shell, app)
	message := "本机使用 " + label
	if pref != "auto" && pref != shell {
		message = "本机未找到 " + shellLabels[pref] + "，已改用 " + label
	}
	return message + "，登录后使用远端默认环境", err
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
