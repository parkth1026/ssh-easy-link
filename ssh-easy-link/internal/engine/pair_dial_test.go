package engine

import (
	"context"
	"slices"
	"strings"
	"testing"
)

func TestWebDialKeepsLogicalHostKey(t *testing.T) {
	target := newTarget("sel-lab", "192.0.2.20", 2222, "sel_nonexistent_probe_user")
	t.Setenv("SSH_EASY_LINK_TEST_DIAL_HOST", "")
	if len(webDialOptions(target)) != 0 {
		t.Fatal("ordinary connections must use the saved alias unchanged")
	}
	t.Setenv("SSH_EASY_LINK_TEST_DIAL_HOST", "127.0.0.1")
	args := webDialOptions(target)
	if !slices.Contains(args, "HostName=127.0.0.1") || !slices.Contains(args, "HostKeyAlias=[192.0.2.20]:2222") {
		t.Fatal("loopback must still check the saved host and port")
	}
}

func TestUnconfirmedInstall(t *testing.T) {
	target := newTarget("sel-lab", "192.0.2.20", 2222, "sel_nonexistent_probe_user")
	for _, tc := range []struct {
		name, stderr, stage, retry string
		served                     bool
		err                        error
	}{
		{"login refused", "sel_nonexistent_probe_user@127.0.0.1: Permission denied (publickey,password).", "密码认证", "password", true, nil},
		{"connection dropped", "Connection reset", "公钥放置", "all", true, nil},
		{"timed out", "", "公钥放置", "all", true, context.DeadlineExceeded},
		{"remote file denied", "authorized_keys: Permission denied", "公钥放置", "all", true, nil},
		{"no confirmation", "", "公钥放置", "all", true, nil},
		{"host key mismatch", "Host key verification failed.", "主机校验", "all", false, nil},
		{"offline", "Connection refused", "TCP", "bootstrap", false, nil},
		{"no password sent", "Permission denied (publickey).", "密码认证", "all", false, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := NewReport()
			reportUnconfirmedInstall(r, target, askpassSSHRun{
				served: tc.served, err: tc.err, result: Result{ExitCode: 255, Stderr: tc.stderr},
			})
			row := r.FirstFail()
			if row == nil || row.Stage != tc.stage || r.Meta.String("retry") != tc.retry {
				t.Fatal("wrong failure stage or retry")
			}
			if tc.stage == "公钥放置" && (!strings.Contains(row.Detail, "公钥") || !strings.Contains(row.Detail, "临时密码登录") ||
				row.Remedy == nil || !strings.Contains(*row.Remedy, "检查") || r.Meta.values["rolledBack"] != nil) {
				t.Fatal("uncertain remote state requires a manual check")
			}
		})
	}
}
