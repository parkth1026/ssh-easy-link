//go:build windows

package engine

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

type terminalConsoleProbeResult struct {
	Parent          string   `json:"parent"`
	StdinIsConsole  bool     `json:"stdinIsConsole"`
	StdoutIsConsole bool     `json:"stdoutIsConsole"`
	StderrIsConsole bool     `json:"stderrIsConsole"`
	Args            []string `json:"args"`
}

func isConsoleHandle(stdID uint32) bool {
	h, err := windows.GetStdHandle(stdID)
	if err != nil || h == 0 || h == windows.InvalidHandle {
		return false
	}
	var mode uint32
	return windows.GetConsoleMode(h, &mode) == nil
}

func TestDetachedTerminalProbeHelper(t *testing.T) {
	outPath := os.Getenv("SSH_EASY_LINK_TERMINAL_PROBE_OUT")
	if outPath == "" {
		return
	}
	res := terminalConsoleProbeResult{
		StdinIsConsole:  isConsoleHandle(windows.STD_INPUT_HANDLE),
		StdoutIsConsole: isConsoleHandle(windows.STD_OUTPUT_HANDLE),
		StderrIsConsole: isConsoleHandle(windows.STD_ERROR_HANDLE),
		Args:            os.Args[1:],
	}
	if h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(os.Getppid())); err == nil {
		var buf [1024]uint16
		size := uint32(len(buf))
		if windows.QueryFullProcessImageName(h, 0, &buf[0], &size) == nil {
			res.Parent = filepath.Base(windows.UTF16ToString(buf[:size]))
		}
		windows.CloseHandle(h)
	}
	raw, _ := json.Marshal(res)
	_ = os.WriteFile(outPath, raw, 0o600)

}

func TestStartDetachedTerminalAttachesInteractiveConsoleTTY(t *testing.T) {
	for _, shell := range []string{"cmd", "pwsh", "powershell", "gitbash"} {
		t.Run(shell, func(t *testing.T) {
			if localShellPath(shell) == "" {
				t.Skip("Local shell unavailable")
			}
			checkTerminalConsole(t, shell)
		})
	}
}

func checkTerminalConsole(t *testing.T, shell string) {
	t.Setenv("SSH_EASY_LINK_FAKE_TERMINAL", "")
	testExe, err := os.Executable()
	if err != nil {
		t.Fatalf("os.Executable: %v", err)
	}
	outFile := filepath.Join(t.TempDir(), "console-probe.json")
	t.Setenv("SSH_EASY_LINK_TERMINAL_PROBE_OUT", outFile)
	t.Setenv("SSH_EASY_LINK_TERMINAL_HIDE", "1")

	wantArgs := []string{"-test.run=^TestDetachedTerminalProbeHelper$", "--", "-t", "办公室电脑", `"C:/Program Files/Git/bin/bash.exe"`, "--login -i"}
	message, err := startDetachedTerminal(testExe, wantArgs, shell)
	if err != nil {
		t.Fatalf("startDetachedTerminal failed: %v", err)
	}
	if shell == "pwsh" && !strings.Contains(message, "本机使用 PowerShell 7.") {
		t.Fatalf("missing local PowerShell version in %q", message)
	}

	deadline := time.Now().Add(5 * time.Second)
	var raw []byte
	for time.Now().Before(deadline) {
		if b, readErr := os.ReadFile(outFile); readErr == nil && len(b) > 0 {
			raw = b
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	if len(raw) == 0 {
		t.Fatalf("timed out waiting for detached terminal child to write %s", outFile)
	}

	var got terminalConsoleProbeResult
	if err := json.Unmarshal(raw, &got); err != nil {
		t.Fatalf("invalid probe json %q: %v", string(raw), err)
	}
	if !strings.EqualFold(got.Parent, filepath.Base(localShellPath(shell))) {
		t.Fatalf("unexpected terminal parent %q for %s", got.Parent, shell)
	}
	if !got.StdinIsConsole || !got.StdoutIsConsole || !got.StderrIsConsole {
		t.Fatalf("detached terminal child handles are not attached to an interactive console TTY (STARTF_USESTDHANDLES NUL leak): %+v", got)
	}
	if len(got.Args) != len(wantArgs) {
		t.Fatalf("args mismatch: got %v, want %v", got.Args, wantArgs)
	}
	for i, w := range wantArgs {
		if got.Args[i] != w {
			t.Fatalf("arg[%d] mismatch: got %q, want %q", i, got.Args[i], w)
		}
	}
}

func TestUnmockedDesktopAndAdminBoundaries(t *testing.T) {
	t.Setenv("SSH_EASY_LINK_FAKE_EXPLORER", "")
	t.Setenv("SSH_EASY_LINK_FAKE_BROWSER", "")
	t.Setenv("SSH_EASY_LINK_FAKE_ADMIN", "")

	_ = isElevated()

	emptyHome := t.TempDir()
	t.Setenv("SSH_EASY_LINK_HOME", emptyHome)
	t.Setenv("SSH_EASY_LINK_DATA", filepath.Join(emptyHome, "data"))
	missingRes := WebOpenSSHFolder()
	if missingRes.Status != 200 || !strings.Contains(string(missingRes.Body), `"ok":false`) {
		t.Fatalf("expected 200 ok:false for missing .ssh, got status=%d body=%s", missingRes.Status, string(missingRes.Body))
	}

	juncHome := t.TempDir()
	realTarget := filepath.Join(juncHome, "real-dir")
	if err := os.MkdirAll(realTarget, 0o700); err != nil {
		t.Fatalf("mkdir realTarget: %v", err)
	}
	juncSSH := filepath.Join(juncHome, ".ssh")
	mkJunc := exec.Command("cmd.exe", "/c", "mklink", "/J", juncSSH, realTarget)
	if out, err := mkJunc.CombinedOutput(); err != nil {
		t.Fatalf("mklink /J failed: %v (%s)", err, string(out))
	}
	t.Setenv("SSH_EASY_LINK_HOME", juncHome)
	juncRes := WebOpenSSHFolder()
	if juncRes.Status != 500 {
		t.Fatalf("expected 500 INTERNAL blocking NTFS junction .ssh, got status=%d body=%s", juncRes.Status, string(juncRes.Body))
	}

	missingDirWithDelims := filepath.Join(t.TempDir(), "missing=folder,with,commas")
	err := startDetachedExplorer(missingDirWithDelims)
	if err == nil {
		t.Fatal("expected startDetachedExplorer on non-existent directory to return Win32 error")
	}
	sanitized := sanitizeDesktopLaunchError("打开 SSH 目录", fmt.Errorf("secret-path C:\\Users\\secret: %w", err))
	if strings.Contains(sanitized, "secret") || !strings.Contains(sanitized, "系统错误码 ") {
		t.Fatalf("expected sanitized numeric OS error code without path leak, got %q", sanitized)
	}

	if err := OpenDefaultBrowser("https://example.com/#t=abc"); err == nil {
		t.Fatal("expected OpenDefaultBrowser to reject external origin")
	}
	if err := OpenDefaultBrowser("http://127.0.0.1:8080/"); err == nil {
		t.Fatal("expected OpenDefaultBrowser to reject missing #t= fragment")
	}
}
