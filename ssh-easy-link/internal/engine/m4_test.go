package engine

import (
	"bytes"
	"context"
	"encoding/json"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

const (
	testPubKeyA = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAILM7K2p9xQ4wV8rT1yU3iO6pA5sD8fG2hJ4kL7zX9cV1 dev@WORKSTATION"
	testPubKeyB = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIB9mN4qW7eR2tY5uI8oP1aS3dF6gH9jK2lZ5xC8vB1nM ops@JUMP-BOX"
)

func TestClassifyNICAddrsPrefersLANOverVirtualAndVPN(t *testing.T) {
	got := classifyNICAddrs([]rawNICAddr{
		{ifaceName: "vEthernet (WSL)", ip: net.ParseIP("172.24.80.1")},
		{ifaceName: "Tailscale", ip: net.ParseIP("100.88.1.4")},
		{ifaceName: "Ethernet 2", ip: net.ParseIP("10.0.10.25")},
		{ifaceName: "WLAN", ip: net.ParseIP("192.168.1.27")},
		{ifaceName: "WireGuard Tunnel", ip: net.ParseIP("192.168.99.2")},
	})
	if len(got) != 5 {
		t.Fatalf("len(got) = %d, want 5: %+v", len(got), got)
	}
	if got[0] != (LocalIP{Addr: "192.168.1.27", Label: "局域网 · 推荐", Preferred: true}) {
		t.Fatalf("got[0] = %+v, want preferred 192.168.1.27", got[0])
	}
	if got[1] != (LocalIP{Addr: "10.0.10.25", Label: "局域网", Preferred: false}) {
		t.Fatalf("got[1] = %+v, want secondary LAN 10.0.10.25", got[1])
	}
	for _, vpn := range got[2:] {
		if vpn.Label != "VPN / 虚拟网卡" || vpn.Preferred {
			t.Fatalf("expected VPN / 虚拟网卡 non-preferred, got %+v", vpn)
		}
	}
}

func TestClassifyNICAddrsWithRouteAndWorstCaseBootstrapBudget(t *testing.T) {
	routed := classifyNICAddrsWithRoute([]rawNICAddr{
		{ifaceName: "vEthernet (WSL)", ip: net.ParseIP("172.24.80.1")},
		{ifaceName: "以太网", ip: net.ParseIP("198.51.100.243")},
		{ifaceName: "以太网", ip: net.ParseIP("192.0.2.220")},
	}, "192.0.2.220")
	if len(routed) != 3 {
		t.Fatalf("len(routed) = %d, want 3: %+v", len(routed), routed)
	}
	if routed[0].Addr != "192.0.2.220" || !routed[0].Preferred {
		t.Fatalf("routed[0] = %+v, want preferred 192.0.2.220", routed[0])
	}
	if routed[1].Addr != "198.51.100.243" || routed[1].Preferred {
		t.Fatalf("routed[1] = %+v, want secondary LAN 198.51.100.243", routed[1])
	}
	if routed[2].Addr != "172.24.80.1" || routed[2].Label != "VPN / 虚拟网卡" {
		t.Fatalf("routed[2] = %+v, want virtual WSL last", routed[2])
	}

	winWorst, errResp := BuildBootstrapWithClient("windows", 65535, "255.255.255.255")
	if errResp != nil {
		t.Fatalf("BuildBootstrapWithClient windows error: %+v", errResp)
	}
	if len(winWorst.Steps) != 2 {
		t.Fatalf("worst-case windows steps = %+v", winWorst.Steps)
	}
	for _, step := range winWorst.Steps {
		if step.Length != utf16UnitCount(step.Text) || step.Length >= 2000 || len(step.Text) >= 2000 {
			t.Fatalf("worst-case windows step %s exceeded 2000 budget: utf16=%d utf8=%d", step.ID, step.Length, len(step.Text))
		}
	}
	configStep := winWorst.Steps[1]
	if !strings.Contains(configStep.Text, "Find-NetRoute") || !strings.Contains(configStep.Text, "255.255.255.255") {
		t.Fatalf("windows config step missing Find-NetRoute hint: %s", configStep.Text)
	}
	if !strings.Contains(winWorst.Steps[0].Text, windowsOpenSSHMSISHA) {
		t.Fatalf("windows install step missing pinned SHA256: %s", winWorst.Steps[0].Text)
	}

	linWorst, linErr := BuildBootstrapWithClient("linux", 65535, "255.255.255.255")
	if linErr != nil {
		t.Fatalf("BuildBootstrapWithClient linux error: %+v", linErr)
	}
	if len(linWorst.Steps) != 1 || !strings.Contains(linWorst.Steps[0].Text, "route get 255.255.255.255") {
		t.Fatalf("linux bootstrap missing route get hint: %+v", linWorst.Steps)
	}
}

func TestSshdConfigPortAndPasswordLoginRewrites(t *testing.T) {
	raw := defaultSandboxSshdConfig + "Match Group administrators\r\n       AuthorizedKeysFile __PROGRAMDATA__/ssh/administrators_authorized_keys\r\n"
	if gotPort := parseSshdPort(raw, 22); gotPort != 22 {
		t.Fatalf("initial port = %d, want 22", gotPort)
	}
	if !parseSshdPasswordLogin(raw) {
		t.Fatal("expected initial passwordLogin=true")
	}

	noPw := setSshdPasswordLogin(raw, false)
	if parseSshdPasswordLogin(noPw) {
		t.Fatalf("expected passwordLogin=false after rewrite:\n%s", noPw)
	}
	yesPw := setSshdPasswordLogin(noPw, true)
	if !parseSshdPasswordLogin(yesPw) {
		t.Fatalf("expected passwordLogin=true after re-enable:\n%s", yesPw)
	}

	port2222 := setSshdPort(noPw, 2222)
	if gotPort := parseSshdPort(port2222, 22); gotPort != 2222 {
		t.Fatalf("rewritten port = %d, want 2222:\n%s", gotPort, port2222)
	}
	if parseSshdPasswordLogin(port2222) {
		t.Fatalf("port rewrite must preserve PasswordAuthentication no:\n%s", port2222)
	}

	commentedAuth := "Port 22#orig\r\nPasswordAuthentication no#comment\r\nAuthenticationMethods publickey#only\r\n"
	reopened := setSshdPort(setSshdPasswordLogin(commentedAuth, true), 2200)
	if gotPort := parseSshdPort(reopened, 22); gotPort != 2200 || !parseSshdPasswordLogin(reopened) {
		t.Fatalf("inline comment rewrite failed: port=%d pw=%v\n%s", gotPort, parseSshdPasswordLogin(reopened), reopened)
	}

	chainedMethods := "PasswordAuthentication yes\r\nAuthenticationMethods publickey,password\r\n"
	if parseSshdPasswordLogin(chainedMethods) {
		t.Fatalf("comma-chained AuthenticationMethods publickey,password requires both methods and must not report password-only login")
	}
	reopenedChained := setSshdPasswordLogin(chainedMethods, true)
	if !parseSshdPasswordLogin(reopenedChained) {
		t.Fatalf("setSshdPasswordLogin(true) must clear comma-chained AuthenticationMethods:\n%s", reopenedChained)
	}

	altMethods := "PasswordAuthentication yes\r\nAuthenticationMethods publickey password\r\n"
	if !parseSshdPasswordLogin(altMethods) {
		t.Fatal("space-separated AuthenticationMethods publickey password allows password alternative")
	}
	kbdPam := "PasswordAuthentication yes\r\nAuthenticationMethods publickey keyboard-interactive:pam\r\n"
	if !parseSshdPasswordLogin(kbdPam) {
		t.Fatal("keyboard-interactive:pam alternative allows interactive password login")
	}
}

func setupM4Sandbox(t *testing.T) (string, string, string) {
	t.Helper()
	root := t.TempDir()
	home := filepath.Join(root, "home")
	data := filepath.Join(root, "data")
	sandboxDir := filepath.Join(root, "local")
	if err := os.MkdirAll(filepath.Join(home, ".ssh"), 0o700); err != nil {
		t.Fatalf("mkdir home: %v", err)
	}
	if err := os.MkdirAll(data, 0o700); err != nil {
		t.Fatalf("mkdir data: %v", err)
	}
	if err := os.MkdirAll(sandboxDir, 0o700); err != nil {
		t.Fatalf("mkdir sandbox: %v", err)
	}
	t.Setenv("SSH_EASY_LINK_HOME", home)
	t.Setenv("SSH_EASY_LINK_DATA", data)
	t.Setenv("SSH_EASY_LINK_LOCAL_SANDBOX", sandboxDir)
	t.Cleanup(func() {
		adminKeys := filepath.Join(sandboxDir, "administrators_authorized_keys")
		if exists(adminKeys) {
			_ = grantOwnerTrioDACL(adminKeys)
		}
	})
	return home, data, sandboxDir
}

func runCLIJSON(t *testing.T, args ...string) (int, map[string]any, []byte) {
	t.Helper()
	var out bytes.Buffer
	full := append(append([]string{}, args...), "--json")
	code := RunCommand(full, &out)
	var parsed map[string]any
	if err := json.Unmarshal(out.Bytes(), &parsed); err != nil {
		t.Fatalf("RunCommand(%v) invalid JSON (code=%d): %v\n%s", full, code, err, out.String())
	}
	return code, parsed, bytes.TrimSpace(out.Bytes())
}

func TestAcceptCLIPlanApplyZeroKeyACLAndStatusParity(t *testing.T) {
	if !supported {
		t.Skip("Windows-only CLI and DACL test")
	}
	_, _, sandboxDir := setupM4Sandbox(t)
	pubFileA := filepath.Join(t.TempDir(), "a.pub")
	pubFileB := filepath.Join(t.TempDir(), "b.pub")
	if err := os.WriteFile(pubFileA, []byte(testPubKeyA+"\n"), 0o600); err != nil {
		t.Fatalf("write pubA: %v", err)
	}
	if err := os.WriteFile(pubFileB, []byte(testPubKeyB+"\n"), 0o600); err != nil {
		t.Fatalf("write pubB: %v", err)
	}
	parsedA, err := parsePublicKey(testPubKeyA)
	if err != nil {
		t.Fatalf("parsePublicKey A: %v", err)
	}
	parsedB, err := parsePublicKey(testPubKeyB)
	if err != nil {
		t.Fatalf("parsePublicKey B: %v", err)
	}

	t.Setenv("SSH_EASY_LINK_FAKE_ADMIN", "0")
	code, zeroPlan, _ := runCLIJSON(t, "accept", "password-login", "--enabled", "false")
	if code != 1 || zeroPlan["Executed"] != false || zeroPlan["Success"] != false {
		t.Fatalf("zero-key plan: code=%d json=%v", code, zeroPlan)
	}
	meta, _ := zeroPlan["Meta"].(map[string]any)
	if meta["reason"] != "NO_AUTHORIZED_KEYS" {
		t.Fatalf("zero-key Meta = %v, want NO_AUTHORIZED_KEYS", meta)
	}

	t.Setenv("SSH_EASY_LINK_FAKE_ADMIN", "1")
	code, zeroApply, _ := runCLIJSON(t, "accept", "password-login", "--enabled", "false", "--apply")
	if code != 1 || zeroApply["Executed"] != false || zeroApply["Success"] != false {
		t.Fatalf("zero-key apply: code=%d json=%v", code, zeroApply)
	}

	t.Setenv("SSH_EASY_LINK_FAKE_ADMIN", "0")
	code, denied, _ := runCLIJSON(t, "accept", "setup", "--public-key-file", pubFileA, "--apply")
	deniedRaw, _ := Marshal(denied)
	if code != 1 || denied["Success"] != false || !strings.Contains(string(deniedRaw), "需要管理员权限") {
		t.Fatalf("non-admin apply must fail with NEEDS_ADMIN: code=%d json=%v", code, denied)
	}

	t.Setenv("SSH_EASY_LINK_FAKE_ADMIN", "1")
	code, addA, _ := runCLIJSON(t, "accept", "setup", "--public-key-file", pubFileA, "--apply")
	if code != 0 || addA["Success"] != true {
		t.Fatalf("add key A failed: code=%d json=%v", code, addA)
	}
	code, addB, _ := runCLIJSON(t, "accept", "setup", "--public-key-file", pubFileB, "--apply")
	if code != 0 || addB["Success"] != true {
		t.Fatalf("add key B failed: code=%d json=%v", code, addB)
	}

	adminKeysFile := filepath.Join(sandboxDir, "administrators_authorized_keys")
	if icaclsExe := filepath.Join(system32(), "icacls.exe"); exists(icaclsExe) {
		out, err := exec.Command(icaclsExe, adminKeysFile).CombinedOutput()
		if err != nil {
			t.Fatalf("icacls failed: %v\n%s", err, string(out))
		}
		text := string(out)
		if !strings.Contains(text, "Administrators:(F)") || !strings.Contains(text, "SYSTEM:(F)") {
			t.Fatalf("icacls output missing BA/SY full control:\n%s", text)
		}
	}

	t.Setenv("SSH_EASY_LINK_FAKE_ADMIN", "0")
	for _, planArgs := range [][]string{
		{"accept", "stop"},
		{"accept", "autostart", "--enabled", "false"},
		{"accept", "password-login", "--enabled", "false"},
		{"accept", "firewall", "--peer-ip", "192.0.2.27,192.0.2.40"},
		{"accept", "port", "--port", "2222"},
		{"accept", "revoke", "--fingerprint", parsedA.Fingerprint},
	} {
		pCode, pJSON, _ := runCLIJSON(t, planArgs...)
		if pCode != 2 || pJSON["Executed"] != false || pJSON["Success"] != true {
			t.Fatalf("plan %v: code=%d json=%v", planArgs, pCode, pJSON)
		}
	}

	t.Setenv("SSH_EASY_LINK_FAKE_ADMIN", "1")
	for _, applyArgs := range [][]string{
		{"accept", "password-login", "--enabled", "false", "--apply"},
		{"accept", "firewall", "--peer-ip", "192.0.2.27,192.0.2.40", "--apply"},
		{"accept", "port", "--port", "2222", "--apply"},
		{"accept", "autostart", "--enabled", "false", "--apply"},
		{"accept", "stop", "--apply"},
		{"accept", "revoke", "--fingerprint", parsedA.Fingerprint, "--apply"},
	} {
		aCode, aJSON, _ := runCLIJSON(t, applyArgs...)
		if aCode != 0 || aJSON["Success"] != true {
			t.Fatalf("apply %v: code=%d json=%v", applyArgs, aCode, aJSON)
		}
	}

	t.Setenv("SSH_EASY_LINK_FAKE_ADMIN", "0")
	sCode, _, cliStatusRaw := runCLIJSON(t, "accept", "status")
	if sCode != 0 {
		t.Fatalf("accept status code = %d, want 0", sCode)
	}
	webLocal := WebGetLocal()
	if webLocal.Status != 200 || !bytes.Equal(cliStatusRaw, webLocal.Body) {
		t.Fatalf("status parity mismatch:\nCLI: %s\nWeb: %s", string(cliStatusRaw), string(webLocal.Body))
	}
	var st LocalStatusPayload
	if err := json.Unmarshal(webLocal.Body, &st); err != nil {
		t.Fatalf("unmarshal LocalStatusPayload: %v", err)
	}
	if st.Service.Running || st.Service.Autostart == nil || *st.Service.Autostart || st.Service.Port != 2222 || st.PasswordLogin {
		t.Fatalf("unexpected service/password state: %+v", st)
	}
	if len(st.Keys) != 1 || st.Keys[0].Fingerprint != parsedB.Fingerprint {
		t.Fatalf("unexpected keys after revoke: %+v", st.Keys)
	}
}

func TestFakeElevationAllowCancelAndBackupRestore(t *testing.T) {
	if !supported {
		t.Skip("Windows-only elevation and backup restore test")
	}
	_, dataDir, sandboxDir := setupM4Sandbox(t)
	elevateLog := filepath.Join(t.TempDir(), "elevate.jsonl")
	t.Setenv("SSH_EASY_LINK_FAKE_ADMIN", "0")
	t.Setenv("SSH_EASY_LINK_ELEVATE_LOG", elevateLog)

	t.Setenv("SSH_EASY_LINK_FAKE_ELEVATE", "allow")
	addRes := WebLocalAddKey(context.Background(), map[string]any{
		"publicKey": testPubKeyA,
		"apply":     true,
	})
	if addRes.Status != 200 || decodeWebJSON(t, addRes)["Success"] != true {
		t.Fatalf("WebLocalAddKey allow failed: status=%d body=%s", addRes.Status, string(addRes.Body))
	}

	pwRes := WebLocalPasswordLogin(context.Background(), map[string]any{
		"enabled": false,
		"apply":   true,
	})
	if pwRes.Status != 200 || decodeWebJSON(t, pwRes)["Success"] != true {
		t.Fatalf("WebLocalPasswordLogin allow failed: status=%d body=%s", pwRes.Status, string(pwRes.Body))
	}

	cfgPath := filepath.Join(sandboxDir, "sshd_config")
	statePath := filepath.Join(sandboxDir, "local-state.json")
	backupsDir := filepath.Join(dataDir, "backups")
	beforeCfg, _ := os.ReadFile(cfgPath)
	beforeState, _ := os.ReadFile(statePath)
	beforeBackups, _ := os.ReadDir(backupsDir)

	t.Setenv("SSH_EASY_LINK_FAKE_ELEVATE", "cancel")
	cancelRes := WebLocalPort(context.Background(), map[string]any{
		"port":  2222,
		"apply": true,
	})
	cancelMap := decodeWebJSON(t, cancelRes)
	if cancelRes.Status != 200 ||
		cancelMap["Executed"] != false ||
		cancelMap["Success"] != false ||
		!strings.Contains(string(cancelRes.Body), "你取消了管理员确认，什么都没有改。") {
		t.Fatalf("WebLocalPort cancel mismatch: status=%d body=%s", cancelRes.Status, string(cancelRes.Body))
	}
	afterCfg, _ := os.ReadFile(cfgPath)
	afterState, _ := os.ReadFile(statePath)
	afterBackups, _ := os.ReadDir(backupsDir)
	if !bytes.Equal(beforeCfg, afterCfg) || !bytes.Equal(beforeState, afterState) || len(beforeBackups) != len(afterBackups) {
		t.Fatal("cancelled UAC elevation mutated sandbox files or backups")
	}

	backupsRes := WebGetBackups()
	if backupsRes.Status != 200 {
		t.Fatalf("WebGetBackups status=%d", backupsRes.Status)
	}
	var listed BackupsPayload
	if err := json.Unmarshal(backupsRes.Body, &listed); err != nil || len(listed.Backups) < 2 {
		t.Fatalf("unexpected backups payload: err=%v items=%+v", err, listed.Backups)
	}
	pwBackup := listed.Backups[0]
	if len(pwBackup.Files) != 1 || pwBackup.Files[0] != "sshd_config" {
		t.Fatalf("expected display file sshd_config, got %+v", pwBackup)
	}

	planRestore := WebRestoreBackup(context.Background(), pwBackup.ID, map[string]any{"apply": false})
	planMap := decodeWebJSON(t, planRestore)
	planMeta, _ := planMap["Meta"].(map[string]any)
	if planRestore.Status != 200 || planMeta["needsAdmin"] != true || !strings.Contains(string(planRestore.Body), `"sshd_config"`) {
		t.Fatalf("WebRestoreBackup plan: status=%d body=%s", planRestore.Status, string(planRestore.Body))
	}

	t.Setenv("SSH_EASY_LINK_FAKE_ELEVATE", "allow")
	applyRestore := WebRestoreBackup(context.Background(), pwBackup.ID, map[string]any{"apply": true})
	if applyRestore.Status != 200 || decodeWebJSON(t, applyRestore)["Success"] != true {
		t.Fatalf("WebRestoreBackup apply: status=%d body=%s", applyRestore.Status, string(applyRestore.Body))
	}

	restoredLocal := WebGetLocal()
	var st LocalStatusPayload
	_ = json.Unmarshal(restoredLocal.Body, &st)
	if !st.PasswordLogin {
		t.Fatalf("expected passwordLogin restored to true, got %+v", st)
	}

	homeSubBackup := newTestClientSubdirBackup(t)
	subPlan := WebRestoreBackup(context.Background(), homeSubBackup, map[string]any{"apply": false})
	subPlanMeta, _ := decodeWebJSON(t, subPlan)["Meta"].(map[string]any)
	if subPlan.Status != 200 || subPlanMeta["needsAdmin"] != true {
		t.Fatalf("backup outside ~/.ssh/config and known_hosts must require admin: status=%d body=%s", subPlan.Status, string(subPlan.Body))
	}
}

func decodeWebJSON(t *testing.T, res WebResponse) map[string]any {
	t.Helper()
	var out map[string]any
	if err := json.Unmarshal(res.Body, &out); err != nil {
		t.Fatalf("invalid WebResponse JSON (status=%d): %v\n%s", res.Status, err, string(res.Body))
	}
	return out
}

func newTestClientSubdirBackup(t *testing.T) string {
	t.Helper()
	paths := CurrentPaths()
	otherFile := filepath.Join(paths.Home, "other-managed.txt")
	if err := os.WriteFile(otherFile, []byte("before\n"), 0o600); err != nil {
		t.Fatalf("write otherFile: %v", err)
	}
	snap, err := newSnapshot(paths, "测试非客户端文件备份", "测试非客户端文件备份")
	if err != nil {
		t.Fatalf("newSnapshot: %v", err)
	}
	if err := snap.track(otherFile); err != nil {
		t.Fatalf("snap.track: %v", err)
	}
	return filepath.Base(snap.directory)
}

func TestWindowsRevokeAndRestoreLockoutGuards(t *testing.T) {
	if !supported {
		t.Skip("Windows-only lockout guard test")
	}
	setupM4Sandbox(t)
	elevateLog := filepath.Join(t.TempDir(), "elevate-lockout.jsonl")
	t.Setenv("SSH_EASY_LINK_ELEVATE_LOG", elevateLog)
	t.Setenv("SSH_EASY_LINK_FAKE_ADMIN", "0")
	t.Setenv("SSH_EASY_LINK_FAKE_ELEVATE", "allow")

	parsedA, err := parsePublicKey(testPubKeyA)
	if err != nil {
		t.Fatalf("parsePublicKey A: %v", err)
	}
	if res := WebLocalAddKey(context.Background(), map[string]any{"publicKey": testPubKeyA, "apply": true}); res.Status != 200 || decodeWebJSON(t, res)["Success"] != true {
		t.Fatalf("add key A failed: status=%d body=%s", res.Status, string(res.Body))
	}
	if res := WebLocalPasswordLogin(context.Background(), map[string]any{"enabled": false, "apply": true}); res.Status != 200 || decodeWebJSON(t, res)["Success"] != true {
		t.Fatalf("disable password login failed: status=%d body=%s", res.Status, string(res.Body))
	}

	beforeLogBytes, _ := os.ReadFile(elevateLog)
	delWeb := WebLocalRemoveKey(context.Background(), parsedA.Fingerprint, map[string]any{"apply": true})
	delMap := decodeWebJSON(t, delWeb)
	delMeta, _ := delMap["Meta"].(map[string]any)
	if delWeb.Status != 200 || delMap["Success"] != false || delMap["Executed"] != false || delMeta["reason"] != "NO_AUTHORIZED_KEYS" {
		t.Fatalf("expected WebLocalRemoveKey lockout block, got status=%d body=%s", delWeb.Status, string(delWeb.Body))
	}
	afterLogBytes, _ := os.ReadFile(elevateLog)
	if !bytes.Equal(beforeLogBytes, afterLogBytes) {
		t.Fatal("WebLocalRemoveKey must block NO_AUTHORIZED_KEYS before spawning UAC elevation")
	}

	var listed BackupsPayload
	if err := json.Unmarshal(WebGetBackups().Body, &listed); err != nil || len(listed.Backups) < 2 {
		t.Fatalf("list backups: err=%v items=%+v", err, listed.Backups)
	}
	var preKeyBackup *BackupItem
	for i := range listed.Backups {
		if slices.Contains(listed.Backups[i].Files, "administrators_authorized_keys") {
			preKeyBackup = &listed.Backups[i]
			break
		}
	}
	if preKeyBackup == nil {
		t.Fatalf("missing administrators_authorized_keys backup in %+v", listed.Backups)
	}

	for _, applyFlag := range []bool{false, true} {
		r := WebRestoreBackup(context.Background(), preKeyBackup.ID, map[string]any{"apply": applyFlag})
		rm := decodeWebJSON(t, r)
		rmMeta, _ := rm["Meta"].(map[string]any)
		if r.Status != 200 || rm["Success"] != false || rm["Executed"] != false || rmMeta["reason"] != "NO_AUTHORIZED_KEYS" {
			t.Fatalf("WebRestoreBackup(apply=%v) must block lockout: status=%d body=%s", applyFlag, r.Status, string(r.Body))
		}
	}

	t.Setenv("SSH_EASY_LINK_FAKE_ADMIN", "1")
	if code, res, _ := runCLIJSON(t, "accept", "revoke", "--fingerprint", parsedA.Fingerprint, "--apply"); code != 1 || res["Success"] != false {
		t.Fatalf("CLI accept revoke must block last key when pw=no: code=%d res=%v", code, res)
	}
	if code, res, _ := runCLIJSON(t, "accept", "restore", "--manifest", preKeyBackup.Manifest, "--apply"); code != 1 || res["Success"] != false {
		t.Fatalf("CLI accept restore must block absent-keys restore when pw=no: code=%d res=%v", code, res)
	}
}
