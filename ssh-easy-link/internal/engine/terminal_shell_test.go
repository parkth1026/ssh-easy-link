//go:build windows

package engine

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestTerminalPreferenceAndFallback(t *testing.T) {
	for _, tc := range []struct {
		pref      string
		available []string
		want      string
	}{
		{"auto", []string{"cmd", "gitbash", "powershell", "pwsh"}, "pwsh"},
		{"auto", []string{"cmd", "gitbash", "powershell"}, "powershell"},
		{"pwsh", []string{"cmd", "powershell"}, "powershell"},
		{"auto", []string{"cmd", "gitbash"}, "gitbash"},
		{"gitbash", []string{"pwsh", "gitbash"}, "gitbash"},
		{"cmd", []string{"cmd", "pwsh"}, "cmd"},
		{"auto", []string{"cmd"}, "cmd"},
		{"auto", nil, ""},
	} {
		files := map[string]string{}
		for _, name := range tc.available {
			files[name] = name + ".exe"
		}
		name, exe := selectLocalShell(tc.pref, func(s string) string { return files[s] })
		if name != tc.want || exe != files[tc.want] {
			t.Fatalf("pref %s available %v got %q %q want %q", tc.pref, tc.available, name, exe, tc.want)
		}
	}
	p := Paths{Data: t.TempDir()}
	for _, value := range []string{"default", "pwsh\nbad"} {
		if err := os.WriteFile(shellFile(p), []byte(value), 0600); err != nil {
			t.Fatal(err)
		}
		if shellPreference(p) != "auto" {
			t.Fatal("invalid or retired preference must fall back to auto")
		}
	}
}

func TestTerminalPreferenceRestore(t *testing.T) {
	setupM4Sandbox(t)
	p := CurrentPaths()
	save := func(name string) {
		t.Helper()
		res := WebTerminalPreference(map[string]any{"shell": name, "apply": true})
		if res.Status != 200 || shellPreference(p) != name {
			t.Fatalf("saving %s failed", name)
		}
	}
	save("pwsh")
	first := listBackups(p)
	if len(first) != 1 || first[0].Format != 2 {
		t.Fatal("expected one v2 backup of the missing preference")
	}
	save("cmd")
	both := listBackups(p)
	if len(both) != 2 {
		t.Fatal("expected two preference backups")
	}
	second := both[0]
	if second.ID == first[0].ID {
		second = both[1]
	}
	for _, tc := range []struct{ id, before, after string }{
		{second.ID, "cmd", "pwsh"},
		{first[0].ID, "pwsh", "auto"},
	} {
		plan := decodeWebJSON(t, WebRestoreBackup(context.Background(), tc.id, map[string]any{"apply": false}))
		meta, _ := plan["Meta"].(map[string]any)
		if meta["needsAdmin"] != false || plan["Executed"] != false || shellPreference(p) != tc.before {
			t.Fatal("terminal preference restore must preview without elevation or changes")
		}
		result := decodeWebJSON(t, WebRestoreBackup(context.Background(), tc.id, map[string]any{"apply": true}))
		if result["Success"] != true || shellPreference(p) != tc.after {
			t.Fatalf("restore failed to return to %s", tc.after)
		}
	}
	if _, err := os.Stat(shellFile(p)); !os.IsNotExist(err) {
		t.Fatal("restoring the initial preference must remove the file")
	}
}

func TestTerminalPreferenceRestoreRejectsSibling(t *testing.T) {
	setupM4Sandbox(t)
	p := CurrentPaths()
	sibling := shellFile(p) + ".other"
	snap, err := newSnapshot(p, "terminal-shell", "修改本机默认终端")
	if err != nil {
		t.Fatal(err)
	}
	if err := snap.track(sibling); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(sibling, []byte("untouched"), 0600); err != nil {
		t.Fatal(err)
	}
	res := WebRestoreBackup(context.Background(), filepath.Base(snap.directory), map[string]any{"apply": true})
	report := decodeWebJSON(t, res)
	if res.Status != 200 || report["Success"] != false || report["Executed"] != false || !exists(sibling) {
		t.Fatal("a neighboring file must remain outside managed restore paths")
	}
}
