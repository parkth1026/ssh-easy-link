package engine

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestSFTPPathFV(t *testing.T) {
	root := t.TempDir()
	t.Setenv("SSH_EASY_LINK_HOME", filepath.Join(root, "home"))
	t.Setenv("SSH_EASY_LINK_DATA", filepath.Join(root, "data"))
	t.Setenv("SSH_EASY_LINK_LOCAL_SANDBOX", root)
	t.Setenv("SSH_EASY_LINK_SANDBOX_PLATFORM", "windows")
	t.Setenv("SSH_EASY_LINK_FAKE_ADMIN", "1")
	file := filepath.Join(root, "sftp.json")
	if !sftpSandbox() || localSandboxDir() != root || !CurrentPaths().sandbox {
		t.Fatal("sandbox unavailable")
	}
	write := func(name string, v any) {
		data, err := json.Marshal(v)
		if err != nil || os.WriteFile(name, data, 0600) != nil {
			t.Fatal("fixture write failed")
		}
	}
	read := func(name string, v any) {
		data, err := os.ReadFile(name)
		if err != nil || json.Unmarshal(data, v) != nil {
			t.Fatal("fixture read failed")
		}
	}
	run := func(args ...string) (int, string) {
		var out bytes.Buffer
		cmd := append([]string{"accept"}, args...)
		code := RunCommand(append(cmd, "--json"), &out)
		var report struct{ Backup string }
		if json.Unmarshal(out.Bytes(), &report) != nil {
			t.Fatal("invalid report")
		}
		return code, report.Backup
	}

	bases := []machinePath{{}}
	for _, kind := range []string{"REG_SZ", "REG_EXPAND_SZ"} {
		for _, raw := range []string{"", `C:\tools`, `C:\tools;`, `C:\tools;;`, `C:\工具;D:\bin`} {
			bases = append(bases, machinePath{true, kind, raw})
		}
	}
	dirs := []string{`C:\Program Files\OpenSSH`, `C:\Windows\System32\OpenSSH`}
	var rounds, drift, changed, violations int
	for index, dir := range dirs {
		current := append([]machinePath{}, bases...)
		for _, kind := range []string{"REG_SZ", "REG_EXPAND_SZ"} {
			for _, prefix := range []string{"", `C:\tools;`, `C:\tools;;`, `C:\工具;D:\bin;`} {
				current = append(current, machinePath{true, kind, prefix + dir})
			}
		}
		for _, before := range bases {
			state := sftpState{Directory: dir, Path: before, Effective: "forcecommand none\nsubsystem sftp sftp-server.exe"}
			write(file, state)
			check := func(want machinePath, stage string) {
				var got sftpState
				read(file, &got)
				if got.Path != want || got.Directory != state.Directory {
					t.Fatalf("PROPERTY %s before=%+v want=%+v got=%+v", stage, before, want, got.Path)
				}
			}
			if code, b := run("repair-sftp"); code != 2 || b != "" {
				t.Fatal("repair preview failed")
			}
			check(before, "preview")
			code, b := run("repair-sftp", "--apply")
			if code != 0 || b == "" {
				t.Fatal("repair failed")
			}
			after := machinePath{true, before.Kind, dir}
			if !before.Exists {
				after.Kind = "REG_EXPAND_SZ"
			}
			switch before.Raw {
			case `C:\tools`, `C:\工具;D:\bin`:
				after.Raw = before.Raw + ";" + dir
			default:
				after.Raw = before.Raw + dir
			}
			check(after, "append")
			if code, b := run("repair-sftp", "--apply"); code != 0 || b != "" {
				t.Fatal("PROPERTY retry")
			}
			check(after, "retry")
			name := filepath.Join(b, "manifest.json")
			var m manifest
			read(name, &m)
			if m.MachinePath == nil || *m.MachinePath != (machinePathChange{before, after, dir}) {
				t.Fatal("PROPERTY snapshot")
			}
			restore := func(path string) (int, string) { return run("restore", "--manifest", path, "--apply") }
			for _, live := range current {
				if live == after {
					continue
				}
				state.Path = live
				write(file, state)
				if code, b := restore(name); code != 1 || b != "" {
					t.Fatalf("PROPERTY drift live=%+v recorded=%+v", live, after)
				}
				check(live, "drift")
				drift++
			}
			state.Directory = dirs[1-index]
			state.Path = after
			write(file, state)
			if code, b := restore(name); code != 1 || b != "" {
				t.Fatal("PROPERTY directory drift")
			}
			check(after, "directory drift")
			drift++
			state.Directory = dir
			write(file, state)
			code, undo := restore(name)
			if code != 0 || undo == "" {
				t.Fatal("restore failed")
			}
			check(before, "restore")
			if code, _ := restore(filepath.Join(undo, "manifest.json")); code != 0 {
				t.Fatal("inverse restore failed")
			}
			check(after, "inverse")
			rounds++

			for _, other := range bases {
				if other == before {
					continue
				}
				write(file, state)
				m.MachinePath.Before = other
				write(name, m)
				code, b := restore(name)
				var got sftpState
				read(file, &got)
				if code != 1 || b != "" || got.Path != after {
					violations++
					if violations <= 3 {
						t.Logf("PROPERTY backup changed original=%+v substituted=%+v exit=%d resulting=%+v", before, other, code, got.Path)
					}
				}
				changed++
			}
		}
	}
	t.Logf("roundtrips=%d drift=%d altered=%d violations=%d", rounds, drift, changed, violations)
	if violations != 0 {
		t.Error("PROPERTY backup changed")
	}
}
