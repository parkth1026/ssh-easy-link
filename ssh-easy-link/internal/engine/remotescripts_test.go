package engine

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
)

// The remote PowerShell runs on target machines next to scripts written by the C#/JS versions, so it must stay
// byte-identical. testdata/remote-scripts.golden.json was produced by the 3.0 JS reference (commit e6947a8).
func TestRemoteScriptsMatchReference(t *testing.T) {
	raw, err := os.ReadFile("testdata/remote-scripts.golden.json")
	if err != nil {
		t.Fatal(err)
	}
	var golden struct{ Line, Add, Revoke, Restore, Firewall string }
	if err := json.Unmarshal(raw, &golden); err != nil {
		t.Fatal(err)
	}
	fields := strings.Fields(golden.Line)
	key := &PublicKey{Line: golden.Line, Type: fields[0], Blob: fields[1]}
	for name, pair := range map[string][2]string{
		"add":      {encodedCommand(remoteScript(key)), golden.Add},
		"revoke":   {encodedCommand(revokeScript(key)), golden.Revoke},
		"restore":  {encodedCommand(restorePasswordScript), golden.Restore},
		"firewall": {encodePowerShell(firewallScript), golden.Firewall},
	} {
		if pair[0] != pair[1] {
			t.Errorf("%s script differs from the JS reference", name)
		}
	}
	// One-line bootstrap limits: cmd.exe 8191 characters.
	for _, cmd := range []string{golden.Add, golden.Revoke, golden.Restore, encodedCommand(safeRevokeScript(key))} {
		if len(cmd) > 8191 {
			t.Errorf("encoded command has %d characters, over the cmd.exe limit", len(cmd))
		}
	}
}
