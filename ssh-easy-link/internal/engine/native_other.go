//go:build !windows

package engine

import (
	"errors"
	"os"
	"os/exec"
	"time"
)

// Non-Windows builds compile (CI, cross-builds) but refuse to run: the CLI reports 需要 64 位 Windows。

const supported = false

var errUnsupported = errors.New("需要 64 位 Windows。")

func fileAttributes(string) (uint32, bool)         { return 0, false }
func replaceFile(string, string) error             { return errUnsupported }
func canonicalSid(text string) string              { return text }
func currentUserSid() (string, error)              { return "", errUnsupported }
func realTokenIsElevated() bool                     { return false }
func getSddl(string) (string, error)               { return "", errUnsupported }
func validSddl(string) bool                        { return false }
func setSddl(string, string, bool, bool) error     { return errUnsupported }
func lookupAccountName(string) (string, error)     { return "", errUnsupported }
func tryAcquireMutex(string) (func(), error)       { return nil, errUnsupported }
func registryKeyExists(string) bool                { return false }
func registryString(string, string) (string, bool) { return "", false }
func registryDword(string, string) (uint32, bool)  { return 0, false }
func registrySubkeys(string) []string              { return nil }
func serviceStatus(string) (*serviceState, error)  { return nil, errUnsupported }
func tcpListeners() ([]listener, error)            { return nil, errUnsupported }
func localUser(string) (*localUserInfo, error)     { return nil, errUnsupported }
func birthTime(os.FileInfo) (time.Time, bool)      { return time.Time{}, false }
func hideWindow(*exec.Cmd)                         {}
func saveConsoleModes() func()                     { return func() {} }
func firewallRulePeers(string, int) ([]string, bool) { return nil, false }

type plainProcess struct{ cmd *exec.Cmd }

func (p plainProcess) kill()  { _ = p.cmd.Process.Kill() }
func (p plainProcess) close() {}

func startGroup(cmd *exec.Cmd) (procGroup, error) {
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	return plainProcess{cmd}, nil
}
