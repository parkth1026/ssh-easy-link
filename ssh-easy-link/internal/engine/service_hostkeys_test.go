package engine

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestServiceHostKeysExport(t *testing.T) {
	root := t.TempDir()
	t.Setenv("ProgramData", root)
	t.Setenv("SSH_EASY_LINK_SSH_KEYGEN", "")
	if runtime.GOOS == "windows" {
		t.Setenv("SSH_EASY_LINK_SSH_KEYGEN", filepath.Join(system32(), "OpenSSH", "ssh-keygen.exe"))
	}
	keygen, err := findTool("ssh-keygen")
	if err != nil {
		t.Fatal(err)
	}
	write := func(path, text string) {
		t.Helper()
		if err := os.WriteFile(path, []byte(text), 0600); err != nil {
			t.Fatal(err)
		}
	}
	var paths, lines []string
	for _, algo := range []string{"rsa", "ecdsa", "ed25519"} {
		path := filepath.Join(root, "host key "+algo)
		args := []string{"-q", "-t", algo, "-N", "", "-C", "export-test", "-f", path}
		if algo == "ecdsa" {
			args = append(args, "-b", "384")
		}
		if _, err := (Runner{}).Must("generate isolated test key", keygen, args, 20*time.Second, nil); err != nil {
			t.Fatal(err)
		}
		raw, err := os.ReadFile(path + ".pub")
		if err != nil {
			t.Fatal(err)
		}
		paths = append(paths, "__PROGRAMDATA__/"+filepath.Base(path))
		lines = append(lines, strings.TrimSpace(string(raw)))
	}
	hybrid := filepath.Join(root, "hybrid key")
	write(hybrid+".pub", "ssh-mldsa44-ed25519@openssh.com AAAA export-test\n")
	bad := filepath.Join(root, "invalid key")
	write(bad+".pub", "ssh-ed25519 AAAA\n")
	truncated := filepath.Join(root, "truncated key")
	write(truncated+".pub", "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AA==\n")
	for _, tc := range []struct {
		name, output string
		want         int
	}{
		{"capitalized", "HostKey " + paths[0] + "\r\nHostKey " + paths[1] + "\r\nHostKey " + paths[2] + "\r\nHostKey " + hybrid, 3},
		{"mixed whitespace", "  HOSTKEY\t\"" + paths[0] + "\"\r\n\thOsTkEy  " + paths[1] + "\nhostkey\t" + paths[2], 3},
		{"hybrid alongside supported", "hostkey " + paths[0] + "\nhostkey " + hybrid, 1},
		{"hybrid only", "HostKey " + hybrid, 0},
		{"no keys", "hostkeyalgorithms ssh-ed25519\nHostKey " + filepath.Join(root, "missing"), 0},
		{"malformed supported", "HostKey " + paths[0] + "\nHostKey " + bad, 0},
		{"OpenSSH rejects supported", "HostKey " + paths[0] + "\nHostKey " + truncated, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			stub := filepath.Join(root, "sshd.mjs")
			raw, _ := json.Marshal(tc.output)
			write(stub, "process.stdout.write("+string(raw)+");")
			keys, err := (&Engine{}).serviceHostKeys(&sshdService{exe: stub, config: filepath.Join(root, "sshd_config")})
			if tc.want == 0 {
				if err == nil || len(keys) != 0 {
					t.Fatalf("expected closed failure, got %d keys, error %v", len(keys), err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if len(keys) != tc.want {
				t.Fatalf("got %d keys, want %d", len(keys), tc.want)
			}
			for i, key := range keys {
				if key.Line != lines[i] || !strings.HasPrefix(key.Fingerprint, "SHA256:") {
					t.Fatalf("unexpected exported key %d", i)
				}
			}
		})
	}
	if _, err := parsePublicKey("ssh-mldsa44-ed25519@openssh.com AAAA"); err == nil {
		t.Fatal("client trust accepted unsupported hybrid")
	}
}
