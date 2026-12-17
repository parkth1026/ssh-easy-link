package engine

import (
	"golang.org/x/sys/windows"
	"os"
	"path/filepath"
	"testing"
)

func TestSFTPProtectedSystemClient(t *testing.T) {
	sys, err := windows.GetSystemDirectory()
	if err != nil {
		t.Fatal("system directory unavailable")
	}
	dir := filepath.Join(sys, "OpenSSH")
	exe := filepath.Join(dir, "ssh.exe")
	if _, err := os.Stat(exe); os.IsNotExist(err) {
		t.Skip("Windows OpenSSH client absent")
	}
	if !fixedDirectory(dir) || !protectedOpenSSH(sys, true) || !protectedOpenSSH(dir, true) || !protectedOpenSSH(exe, false) {
		t.Fatal("system OpenSSH client trust check failed")
	}
	if protectedOpenSSH(t.TempDir(), true) {
		t.Fatal("operator-writable directory trusted")
	}
}
