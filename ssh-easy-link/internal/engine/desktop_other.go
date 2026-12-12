//go:build !windows

package engine

import (
	"errors"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"syscall"
)

func escapeAppleScriptString(s string) string {
	s = strings.ReplaceAll(s, `\`, `\\`)
	return strings.ReplaceAll(s, `"`, `\"`)
}

func startDetachedCommand(bin string, args ...string) error {
	devNull, err := os.OpenFile(os.DevNull, os.O_WRONLY, 0)
	if err != nil {
		return err
	}
	defer devNull.Close()
	cmd := exec.Command(bin, args...)
	cmd.Stdout = devNull
	cmd.Stderr = devNull
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := cmd.Start(); err != nil {
		return err
	}
	go func() { _ = cmd.Wait() }()
	return nil
}

func startDetachedTerminal(sshPath string, sshArgs []string, _ string) (string, error) {
	return "", startSystemTerminal(sshPath, sshArgs)
}

func startSystemTerminal(sshPath string, sshArgs []string) error {
	quotedParts := make([]string, 0, 1+len(sshArgs))
	quotedParts = append(quotedParts, shSingleQuote(sshPath))
	for _, a := range sshArgs {
		quotedParts = append(quotedParts, shSingleQuote(a))
	}
	sshCmd := strings.Join(quotedParts, " ")
	if runtime.GOOS == "darwin" {
		script := `tell application "Terminal"` + "\n" +
			`activate` + "\n" +
			`do script "` + escapeAppleScriptString(sshCmd) + `"` + "\n" +
			`end tell`
		return startDetachedCommand("osascript", "-e", script)
	}

	type termSpec struct {
		prog string
		args []string
	}
	specs := []termSpec{
		{prog: "x-terminal-emulator", args: append([]string{"-e", sshPath}, sshArgs...)},
		{prog: "gnome-terminal", args: append([]string{"--", sshPath}, sshArgs...)},
		{prog: "konsole", args: append([]string{"-e", sshPath}, sshArgs...)},
		{prog: "xfce4-terminal", args: append([]string{"-x", sshPath}, sshArgs...)},
		{prog: "xterm", args: append([]string{"-e", sshPath}, sshArgs...)},
	}
	for _, spec := range specs {
		bin, err := exec.LookPath(spec.prog)
		if err != nil {
			continue
		}
		if err := startDetachedCommand(bin, spec.args...); err == nil {
			return nil
		}
	}
	return errors.New("未找到可用的图形终端程序。")
}

func startDetachedExplorer(target string) error {
	prog := "xdg-open"
	if runtime.GOOS == "darwin" {
		prog = "open"
	}
	bin, err := exec.LookPath(prog)
	if err != nil {
		return err
	}
	return startDetachedCommand(bin, target)
}

func openDefaultBrowserNative(rawURL string) error {
	return startDetachedExplorer(rawURL)
}
