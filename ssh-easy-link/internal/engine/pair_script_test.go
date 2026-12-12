package engine

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestLinuxPairInstallTwiceThenRevoke(t *testing.T) {
	sh, err := exec.LookPath("sh")
	if err != nil {
		t.Skip("sh not available")
	}
	home := t.TempDir()
	if err := os.Mkdir(filepath.Join(home, ".ssh"), 0o700); err != nil {
		t.Fatal(err)
	}
	keys := filepath.Join(home, ".ssh", "authorized_keys")
	existing := testPubKeyA + "\n"
	if err := os.WriteFile(keys, []byte(existing), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, "sshd_config"), []byte("# ssh-link temp-password: auto\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	pub, err := parsePublicKey(testPubKeyB)
	if err != nil {
		t.Fatal(err)
	}

	const stubs = `
HOME=.
id() { case "$1" in -u) echo 1001 ;; -un) echo sel_nonexistent_probe_user ;; *) return 1 ;; esac; }
hostname() { echo sel-lab-linux; }
whoami() { return 1; }
uname() { return 1; }
sudo() { return 1; }
`
	run := func(command, wantKeys string) map[string]any {
		t.Helper()
		script, ok := strings.CutPrefix(command, "sh -c '")
		if !ok || !strings.HasSuffix(script, "'") {
			t.Fatal("expected a quoted sh command")
		}
		script = strings.ReplaceAll(strings.TrimSuffix(script, "'"), `'"'"'`, "'")
		script = strings.ReplaceAll(script, "/etc/ssh/sshd_config", "./sshd_config")
		cmd := exec.Command(sh, "-c", stubs+script)
		cmd.Dir = home
		cmd.Env = []string{"HOME=.", "PATH=/usr/bin:/bin"}
		out, err := cmd.Output()
		if err != nil {
			t.Fatalf("pair script failed: %v", err)
		}
		result, err := remoteResult(string(out))
		if err != nil || result.result == nil || result.hasError {
			t.Fatal("missing or invalid SSH-LINK-RESULT")
		}
		got, err := os.ReadFile(keys)
		if err != nil || string(got) != wantKeys {
			t.Fatal("unexpected authorized_keys contents")
		}
		return result.result
	}

	install := remoteInstallCommand("linux", pub)
	for _, added := range []bool{true, false} {
		result := run(install, existing+pub.Line+"\n")
		if result["Added"] != added {
			t.Fatalf("expected Added=%t", added)
		}
		if result["User"] != "sel_nonexistent_probe_user" || result["Computer"] != "sel-lab-linux" ||
			result["Admin"] != false || result["TempPassword"] != true {
			t.Fatal("install did not report the isolated account and password policy")
		}
	}
	if run(remoteRevokeCommand("linux", pub), existing)["Removed"] != float64(1) {
		t.Fatal("expected one revoked key")
	}
}
