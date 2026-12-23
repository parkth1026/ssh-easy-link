package engine

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func setupM5Sandbox(t *testing.T, platform string, seed fakePlatformState) (string, string, string, string) {
	t.Helper()
	root := t.TempDir()
	home := filepath.Join(root, "home")
	data := filepath.Join(root, "data")
	sandboxDir := filepath.Join(root, "sandbox-"+platform)
	cmdLog := filepath.Join(root, "commands-"+platform+".jsonl")
	if err := os.MkdirAll(filepath.Join(home, ".ssh"), 0o700); err != nil {
		t.Fatalf("mkdir home: %v", err)
	}
	if err := os.MkdirAll(data, 0o700); err != nil {
		t.Fatalf("mkdir data: %v", err)
	}
	if err := os.MkdirAll(sandboxDir, 0o700); err != nil {
		t.Fatalf("mkdir sandbox: %v", err)
	}
	if err := os.WriteFile(filepath.Join(sandboxDir, "fake-platform.json"), []byte(Encode(seed)), 0o600); err != nil {
		t.Fatalf("write fake-platform.json: %v", err)
	}
	t.Setenv("SSH_EASY_LINK_HOME", home)
	t.Setenv("SSH_EASY_LINK_DATA", data)
	t.Setenv("SSH_EASY_LINK_LOCAL_SANDBOX", sandboxDir)
	t.Setenv("SSH_EASY_LINK_SANDBOX_PLATFORM", platform)
	t.Setenv("SSH_EASY_LINK_COMMAND_LOG", cmdLog)
	return home, data, sandboxDir, cmdLog
}

func readFakeCmdLog(t *testing.T, cmdLog string) []fakeCommandLogEntry {
	t.Helper()
	raw, err := os.ReadFile(cmdLog)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		t.Fatalf("read cmdLog: %v", err)
	}
	var entries []fakeCommandLogEntry
	for _, line := range strings.Split(strings.TrimSpace(string(raw)), "\n") {
		if strings.TrimSpace(line) == "" {
			continue
		}
		var e fakeCommandLogEntry
		if err := json.Unmarshal([]byte(line), &e); err != nil {
			t.Fatalf("unmarshal cmdLog line %q: %v", line, err)
		}
		entries = append(entries, e)
	}
	return entries
}

func TestM5LinuxAdapterUfwFirewalldChmodAndDenyZeroChange(t *testing.T) {
	inst := true
	disp := true
	fwActive := true
	_, dataDir, sandboxDir, cmdLog := setupM5Sandbox(t, "linux", fakePlatformState{
		Computer:        "linux-box",
		User:            "xiaoming",
		IPs:             []LocalIP{{Addr: "192.168.1.27", Label: "局域网 · 推荐", Preferred: true}},
		Tools:           []string{"systemctl", "pkexec", "sudo", "ufw", "chmod", "sshd"},
		Unit:            "sshd",
		Installed:       &inst,
		Running:         false,
		Autostart:       false,
		FirewallBackend: "ufw",
		FirewallActive:  &fwActive,
		Display:         &disp,
		Elevate:         "allow",
	})

	t.Setenv("SSH_EASY_LINK_FAKE_ADMIN", "1")
	if code, res, _ := runCLIJSON(t, "accept", "serve", "--apply"); code != 0 || res["Success"] != true {
		t.Fatalf("linux accept serve failed: code=%d res=%v", code, res)
	}
	if code, res, _ := runCLIJSON(t, "accept", "autostart", "--enabled", "true", "--apply"); code != 0 || res["Success"] != true {
		t.Fatalf("linux accept autostart failed: code=%d res=%v", code, res)
	}
	if code, res, _ := runCLIJSON(t, "accept", "port", "--port", "2222", "--apply"); code != 0 || res["Success"] != true {
		t.Fatalf("linux accept port failed: code=%d res=%v", code, res)
	}
	if code, res, _ := runCLIJSON(t, "accept", "firewall", "--peer-ip", "192.168.1.27", "--apply"); code != 0 || res["Success"] != true {
		t.Fatalf("linux accept firewall failed: code=%d res=%v", code, res)
	}

	t.Setenv("SSH_EASY_LINK_FAKE_ADMIN", "0")
	addRes := WebLocalAddKey(context.Background(), map[string]any{
		"publicKey": testPubKeyA,
		"apply":     true,
	})
	if addRes.Status != 200 || decodeWebJSON(t, addRes)["Success"] != true {
		t.Fatalf("linux WebLocalAddKey failed: status=%d body=%s", addRes.Status, string(addRes.Body))
	}

	statusRes := WebGetLocal()
	var st LocalStatusPayload
	if err := json.Unmarshal(statusRes.Body, &st); err != nil {
		t.Fatalf("unmarshal Linux LocalStatusPayload: %v", err)
	}
	if st.Platform != "linux" || !st.Service.Running || st.Service.Autostart == nil || !*st.Service.Autostart || st.Service.Port != 2222 {
		t.Fatalf("unexpected Linux status: %+v", st)
	}
	if !slices.Equal(st.Peers, []string{"192.168.1.27"}) || len(st.Keys) != 1 {
		t.Fatalf("unexpected Linux peers/keys: %+v", st)
	}

	checkRes := WebLocalCheck()
	if checkRes.Status != 200 || decodeWebJSON(t, checkRes)["Success"] != true {
		t.Fatalf("linux WebLocalCheck failed: status=%d body=%s", checkRes.Status, string(checkRes.Body))
	}

	logs := readFakeCmdLog(t, cmdLog)
	hasStart := slices.ContainsFunc(logs, func(c fakeCommandLogEntry) bool {
		return c.Program == "systemctl" && slices.Equal(c.Args, []string{"start", "sshd"})
	})
	hasEnable := slices.ContainsFunc(logs, func(c fakeCommandLogEntry) bool {
		return c.Program == "systemctl" && slices.Equal(c.Args, []string{"enable", "sshd"})
	})
	hasSshdCheck := slices.ContainsFunc(logs, func(c fakeCommandLogEntry) bool {
		return c.Program == "sshd" && slices.Contains(c.Args, "-t")
	})
	hasUfwPeer := slices.ContainsFunc(logs, func(c fakeCommandLogEntry) bool {
		return c.Program == "ufw" && slices.Contains(c.Args, "192.168.1.27") && slices.Contains(c.Args, "2222")
	})
	hasChmod600 := slices.ContainsFunc(logs, func(c fakeCommandLogEntry) bool {
		return c.Program == "chmod" && len(c.Args) == 2 && c.Args[0] == "600" && strings.HasSuffix(c.Args[1], "authorized_keys")
	})
	if !hasStart || !hasEnable || !hasSshdCheck || !hasUfwPeer || !hasChmod600 {
		t.Fatalf("missing expected Linux commands: start=%v enable=%v sshd=%v ufw=%v chmod=%v", hasStart, hasEnable, hasSshdCheck, hasUfwPeer, hasChmod600)
	}

	delRes := WebLocalRemoveKey(context.Background(), st.Keys[0].Fingerprint, map[string]any{"apply": true})
	if delRes.Status != 200 || decodeWebJSON(t, delRes)["Success"] != true {
		t.Fatalf("linux WebLocalRemoveKey failed: status=%d body=%s", delRes.Status, string(delRes.Body))
	}

	t.Setenv("SSH_EASY_LINK_FAKE_ELEVATE", "deny")
	cfgBefore, _ := os.ReadFile(filepath.Join(sandboxDir, "sshd_config"))
	stateBefore, _ := os.ReadFile(filepath.Join(sandboxDir, "fake-platform.json"))
	backupsBefore, _ := os.ReadDir(filepath.Join(dataDir, "backups"))
	beforeLogCount := len(readFakeCmdLog(t, cmdLog))

	denyRes := WebLocalPort(context.Background(), map[string]any{"port": 2299, "apply": true})
	denyJSON := decodeWebJSON(t, denyRes)
	if denyRes.Status != 200 || denyJSON["Executed"] != false || denyJSON["Success"] != false {
		t.Fatalf("linux pkexec deny mismatch: status=%d body=%s", denyRes.Status, string(denyRes.Body))
	}
	denySlice := readFakeCmdLog(t, cmdLog)[beforeLogCount:]
	if !slices.ContainsFunc(denySlice, func(c fakeCommandLogEntry) bool { return c.Program == "pkexec" }) {
		t.Fatalf("expected pkexec in deny log, got %+v", denySlice)
	}
	cfgAfter, _ := os.ReadFile(filepath.Join(sandboxDir, "sshd_config"))
	stateAfter, _ := os.ReadFile(filepath.Join(sandboxDir, "fake-platform.json"))
	backupsAfter, _ := os.ReadDir(filepath.Join(dataDir, "backups"))
	if string(cfgBefore) != string(cfgAfter) || string(stateBefore) != string(stateAfter) || len(backupsBefore) != len(backupsAfter) {
		t.Fatal("denied pkexec elevation mutated config, fake state, or backups")
	}

	t.Setenv("SSH_EASY_LINK_FAKE_DISPLAY", "0")
	beforeSudoCount := len(readFakeCmdLog(t, cmdLog))
	sudoDenyRes := WebLocalService(context.Background(), map[string]any{"enabled": false, "apply": true})
	sudoDenyJSON := decodeWebJSON(t, sudoDenyRes)
	if sudoDenyRes.Status != 200 || sudoDenyJSON["Executed"] != false || sudoDenyJSON["Success"] != false {
		t.Fatalf("linux sudo deny mismatch: status=%d body=%s", sudoDenyRes.Status, string(sudoDenyRes.Body))
	}
	sudoSlice := readFakeCmdLog(t, cmdLog)[beforeSudoCount:]
	if !slices.ContainsFunc(sudoSlice, func(c fakeCommandLogEntry) bool { return c.Program == "sudo" }) {
		t.Fatalf("expected sudo in headless deny log, got %+v", sudoSlice)
	}

	noDisp := false
	_, _, _, fwdLog := setupM5Sandbox(t, "linux", fakePlatformState{
		Computer:        "ubuntu-box",
		User:            "xiaoming",
		Tools:           []string{"systemctl", "sudo", "firewall-cmd", "chmod", "sshd"},
		Unit:            "ssh",
		Installed:       &inst,
		Running:         true,
		FirewallBackend: "firewalld",
		FirewallActive:  &fwActive,
		Display:         &noDisp,
		Elevate:         "allow",
	})
	t.Setenv("SSH_EASY_LINK_FAKE_ELEVATE", "")
	t.Setenv("SSH_EASY_LINK_FAKE_ADMIN", "1")
	if code, res, _ := runCLIJSON(t, "accept", "firewall", "--peer-ip", "192.0.2.10", "--apply"); code != 0 || res["Success"] != true {
		t.Fatalf("firewalld firewall apply failed: code=%d res=%v", code, res)
	}
	if code, res, _ := runCLIJSON(t, "accept", "port", "--port", "2200", "--apply"); code != 0 || res["Success"] != true {
		t.Fatalf("ubuntu unit port apply failed: code=%d res=%v", code, res)
	}
	fwdEntries := readFakeCmdLog(t, fwdLog)
	hasFwdRich := slices.ContainsFunc(fwdEntries, func(c fakeCommandLogEntry) bool {
		return c.Program == "firewall-cmd" && slices.ContainsFunc(c.Args, func(a string) bool { return strings.Contains(a, "192.0.2.10") })
	})
	hasRestartSSH := slices.ContainsFunc(fwdEntries, func(c fakeCommandLogEntry) bool {
		return c.Program == "systemctl" && slices.Equal(c.Args, []string{"restart", "ssh"})
	})
	if !hasFwdRich || !hasRestartSSH {
		t.Fatalf("firewalld / ubuntu ssh unit commands missing: rich=%v restart=%v", hasFwdRich, hasRestartSSH)
	}
}

func TestM5MacOSAdapterReadOnlySystemSettingsGuidance(t *testing.T) {
	inst := true
	_, _, _, cmdLog := setupM5Sandbox(t, "macos", fakePlatformState{
		Computer:  "MacBook-Pro",
		User:      "xiaoming",
		IPs:       []LocalIP{{Addr: "192.168.1.27", Label: "局域网 · 推荐", Preferred: true}},
		Tools:     []string{"launchctl", "open", "chmod"},
		Installed: &inst,
		Running:   false,
	})
	t.Setenv("SSH_EASY_LINK_FAKE_ADMIN", "0")

	statusRes := WebGetLocal()
	var st LocalStatusPayload
	if err := json.Unmarshal(statusRes.Body, &st); err != nil {
		t.Fatalf("unmarshal macOS status: %v", err)
	}
	if st.Platform != "macos" || st.Service.ManagedBy != "system-settings" || st.Service.Running {
		t.Fatalf("unexpected macOS status: %+v", st)
	}

	guidedCalls := []func() WebResponse{
		func() WebResponse {
			return WebLocalService(context.Background(), map[string]any{"enabled": true, "apply": false})
		},
		func() WebResponse {
			return WebLocalService(context.Background(), map[string]any{"enabled": true, "apply": true})
		},
		func() WebResponse {
			return WebLocalAutostart(context.Background(), map[string]any{"enabled": true, "apply": true})
		},
		func() WebResponse {
			return WebLocalPasswordLogin(context.Background(), map[string]any{"enabled": false, "apply": true})
		},
		func() WebResponse {
			return WebLocalPeers(context.Background(), map[string]any{"peers": []string{"192.168.1.27"}, "apply": true})
		},
		func() WebResponse {
			return WebLocalPort(context.Background(), map[string]any{"port": 2222, "apply": true})
		},
	}

	for i, fn := range guidedCalls {
		before := len(readFakeCmdLog(t, cmdLog))
		res := fn()
		parsed := decodeWebJSON(t, res)
		meta, _ := parsed["Meta"].(map[string]any)
		if res.Status != 200 || parsed["Executed"] != false || meta["managedBy"] != "system-settings" {
			t.Fatalf("guided call #%d mismatch: status=%d body=%s", i, res.Status, string(res.Body))
		}
		if after := len(readFakeCmdLog(t, cmdLog)); after != before {
			t.Fatalf("guided call #%d executed %d commands, want 0", i, after-before)
		}
	}

	openRes := WebOpenSystemSettings()
	if openRes.Status != 200 || decodeWebJSON(t, openRes)["ok"] != true {
		t.Fatalf("WebOpenSystemSettings failed: status=%d body=%s", openRes.Status, string(openRes.Body))
	}

	addKeyRes := WebLocalAddKey(context.Background(), map[string]any{
		"publicKey": testPubKeyA,
		"apply":     true,
	})
	if addKeyRes.Status != 200 || decodeWebJSON(t, addKeyRes)["Success"] != true {
		t.Fatalf("macOS WebLocalAddKey failed: status=%d body=%s", addKeyRes.Status, string(addKeyRes.Body))
	}

	forbidden := []string{"systemsetup", "pfctl", "defaults", "dscl", "scutil", "sudo", "pkexec", "osascript"}
	entries := readFakeCmdLog(t, cmdLog)
	hasOpen := false
	for _, entry := range entries {
		if slices.Contains(forbidden, entry.Program) {
			t.Fatalf("forbidden macOS command invoked: %+v", entry)
		}
		if entry.Program == "launchctl" && (len(entry.Args) == 0 || entry.Args[0] != "print") {
			t.Fatalf("forbidden launchctl subcommand: %+v", entry)
		}
		if entry.Program == "open" && slices.Contains(entry.Args, macSystemSettingsURL) {
			hasOpen = true
		}
	}
	if !hasOpen {
		t.Fatalf("expected open %s in command log: %+v", macSystemSettingsURL, entries)
	}
}

func TestM5UfwLocaleEnvPeerResetAndUnixAcceptCheck(t *testing.T) {
	inst := true
	disp := true
	fwActive := true
	_, _, _, cmdLog := setupM5Sandbox(t, "linux", fakePlatformState{
		Computer:        "linux-check-box",
		User:            "xiaoming",
		IPs:             []LocalIP{{Addr: "192.168.1.27", Label: "局域网 · 推荐", Preferred: true}},
		Tools:           []string{"systemctl", "pkexec", "sudo", "ufw", "chmod", "sshd"},
		Unit:            "sshd",
		Installed:       &inst,
		Running:         true,
		Autostart:       true,
		FirewallBackend: "ufw",
		FirewallActive:  &fwActive,
		Display:         &disp,
		Elevate:         "allow",
	})

	t.Setenv("SSH_EASY_LINK_FAKE_ADMIN", "1")
	if code, res, _ := runCLIJSON(t, "accept", "firewall", "--peer-ip", "192.168.1.27", "--apply"); code != 0 || res["Success"] != true {
		t.Fatalf("linux set peer failed: code=%d res=%v", code, res)
	}
	beforeReset := len(readFakeCmdLog(t, cmdLog))
	if code, res, _ := runCLIJSON(t, "accept", "firewall", "--apply"); code != 0 || res["Success"] != true {
		t.Fatalf("linux reset peers to [] failed: code=%d res=%v", code, res)
	}

	resetEntries := readFakeCmdLog(t, cmdLog)[beforeReset:]
	hasDeleteOldPeer := slices.ContainsFunc(resetEntries, func(c fakeCommandLogEntry) bool {
		return c.Program == "ufw" &&
			c.Env["LC_ALL"] == "C" &&
			c.Env["LANG"] == "C" &&
			slices.Equal(c.Args, []string{"delete", "allow", "from", "192.168.1.27", "to", "any", "port", "22", "proto", "tcp"})
	})
	hasAllowAny := slices.ContainsFunc(resetEntries, func(c fakeCommandLogEntry) bool {
		return c.Program == "ufw" &&
			c.Env["LC_ALL"] == "C" &&
			slices.Equal(c.Args, []string{"allow", "22/tcp"})
	})
	if !hasDeleteOldPeer || !hasAllowAny {
		t.Fatalf("ufw reset peers commands mismatch: deleteOld=%v allowAny=%v entries=%+v", hasDeleteOldPeer, hasAllowAny, resetEntries)
	}

	statusRes := WebGetLocal()
	var st LocalStatusPayload
	if err := json.Unmarshal(statusRes.Body, &st); err != nil {
		t.Fatalf("unmarshal Linux status after reset: %v", err)
	}
	if len(st.Peers) != 0 {
		t.Fatalf("expected peers=[] after ufw reset, got %+v", st.Peers)
	}

	t.Setenv("SSH_EASY_LINK_FAKE_ADMIN", "0")
	code, linuxCheck, _ := runCLIJSON(t, "accept", "check")
	if code != 0 || linuxCheck["Executed"] != true || linuxCheck["Success"] != true {
		t.Fatalf("linux accept check failed: code=%d res=%v", code, linuxCheck)
	}
	if agentCode, agentRes, _ := runCLIJSON(t, "connect", "agent"); agentCode != 1 || agentRes["Success"] != false {
		t.Fatalf("expected connect agent usage error on linux, got code=%d res=%v", agentCode, agentRes)
	}

	setupM5Sandbox(t, "macos", fakePlatformState{
		Computer:  "mac-check-box",
		User:      "xiaoming",
		Tools:     []string{"launchctl", "open", "chmod"},
		Installed: &inst,
		Running:   true,
	})
	macCode, macCheck, _ := runCLIJSON(t, "accept", "check")
	if macCode != 0 || macCheck["Executed"] != true || macCheck["Success"] != true {
		t.Fatalf("macos accept check failed: code=%d res=%v", macCode, macCheck)
	}
}

func TestM5UnixRevokeAndRestoreLockoutGuards(t *testing.T) {
	inst := true
	parsedA, err := parsePublicKey(testPubKeyA)
	if err != nil {
		t.Fatalf("parsePublicKey A: %v", err)
	}
	parsedB, err := parsePublicKey(testPubKeyB)
	if err != nil {
		t.Fatalf("parsePublicKey B: %v", err)
	}

	for _, platform := range []string{"linux", "macos"} {
		_, _, sandboxDir, _ := setupM5Sandbox(t, platform, fakePlatformState{
			Computer:  platform + "-lockout-box",
			User:      "devops",
			Tools:     []string{"systemctl", "launchctl", "open", "pkexec", "sudo", "ufw", "chmod", "sshd"},
			Unit:      "sshd",
			Installed: &inst,
			Running:   true,
		})
		keyDir := t.TempDir()
		pubFileA := filepath.Join(keyDir, "a.pub")
		pubFileB := filepath.Join(keyDir, "b.pub")
		_ = os.WriteFile(pubFileA, []byte(testPubKeyA+"\n"), 0o600)
		_ = os.WriteFile(pubFileB, []byte(testPubKeyB+"\n"), 0o600)

		t.Setenv("SSH_EASY_LINK_FAKE_ADMIN", "0")
		if code, res, _ := runCLIJSON(t, "accept", "setup", "--public-key-file", pubFileA, "--apply"); code != 0 || res["Success"] != true {
			t.Fatalf("%s add key A failed: code=%d res=%v", platform, code, res)
		}
		if err := os.WriteFile(filepath.Join(sandboxDir, "sshd_config"), []byte("Port 22\nPasswordAuthentication no\n"), 0o644); err != nil {
			t.Fatalf("%s write sshd_config: %v", platform, err)
		}

		pCode, pRes, _ := runCLIJSON(t, "accept", "revoke", "--fingerprint", parsedA.Fingerprint)
		pMeta, _ := pRes["Meta"].(map[string]any)
		if pCode != 1 || pRes["Success"] != false || pMeta["reason"] != "NO_AUTHORIZED_KEYS" {
			t.Fatalf("%s revoke plan must block last key: code=%d res=%v", platform, pCode, pRes)
		}
		aCode, aRes, _ := runCLIJSON(t, "accept", "revoke", "--fingerprint", parsedA.Fingerprint, "--apply")
		aMeta, _ := aRes["Meta"].(map[string]any)
		if aCode != 1 || aRes["Success"] != false || aMeta["reason"] != "NO_AUTHORIZED_KEYS" {
			t.Fatalf("%s revoke apply must block last key: code=%d res=%v", platform, aCode, aRes)
		}

		items := listBackups(CurrentPaths())
		if len(items) == 0 {
			t.Fatalf("%s expected pre-key backup", platform)
		}
		rCode, rRes, _ := runCLIJSON(t, "accept", "restore", "--manifest", items[0].Manifest, "--apply")
		rMeta, _ := rRes["Meta"].(map[string]any)
		if rCode != 1 || rRes["Success"] != false || rMeta["reason"] != "NO_AUTHORIZED_KEYS" {
			t.Fatalf("%s restore apply must block absent-keys restore when pw=no: code=%d res=%v", platform, rCode, rRes)
		}

		if code, res, _ := runCLIJSON(t, "accept", "setup", "--public-key-file", pubFileB, "--apply"); code != 0 || res["Success"] != true {
			t.Fatalf("%s add key B failed: code=%d res=%v", platform, code, res)
		}
		if code, res, _ := runCLIJSON(t, "accept", "revoke", "--fingerprint", parsedA.Fingerprint, "--apply"); code != 0 || res["Success"] != true {
			t.Fatalf("%s revoke key A with key B remaining failed: code=%d res=%v", platform, code, res)
		}
		var st LocalStatusPayload
		_, _, rawSt := runCLIJSON(t, "accept", "status")
		_ = json.Unmarshal(rawSt, &st)
		if len(st.Keys) != 1 || st.Keys[0].Fingerprint != parsedB.Fingerprint {
			t.Fatalf("%s expected key B remaining, got %+v", platform, st.Keys)
		}
	}
}
