package engine

import (
	"bytes"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
)

func writeRemoteRevokeFakeSSH(t *testing.T, dir string) string {
	t.Helper()
	realSSH, err := findTool("ssh")
	if err != nil {
		t.Fatalf("findTool ssh: %v", err)
	}
	shPath, _ := exec.LookPath("sh")
	psPath := filepath.Join(system32(), "WindowsPowerShell", "v1.0", "powershell.exe")

	script := strings.Join([]string{
		"import { spawnSync } from 'node:child_process';",
		"import fs from 'node:fs';",
		"import path from 'node:path';",
		"const args = process.argv.slice(2);",
		"const realSsh = " + strconv.Quote(realSSH) + ";",
		"if (args.includes('-G')) {",
		"  const r = spawnSync(realSsh, args, { stdio: 'inherit', windowsHide: true });",
		"  process.exit(r.status ?? 1);",
		"}",
		"const cmd = args[args.length - 1] || '';",
		"const targetOs = process.env.FAKE_TARGET_OS || 'windows';",
		"const remoteHome = process.env.FAKE_REMOTE_HOME;",
		"const remoteProgramData = process.env.FAKE_REMOTE_PROGRAMDATA;",
		"if (targetOs === 'linux' || targetOs === 'macos') {",
		"  if (!cmd.startsWith(\"sh -c '\") || !cmd.endsWith(\"'\")) {",
		"    process.stderr.write('bash: powershell: command not found\\n');",
		"    process.exit(127);",
		"  }",
		"  let body = cmd.slice(\"sh -c '\".length, -1).replaceAll(`'\"'\"'`, \"'\");",
		"  body = body.replaceAll('/etc/ssh/sshd_config', './sshd_config');",
		"  const stubs = 'HOME=.\\nid() { case \"$1\" in -u) echo 1001 ;; -un) echo devops ;; *) return 1 ;; esac; }\\nsudo() { return 1; }\\n';",
		"  const r = spawnSync(" + strconv.Quote(shPath) + ", ['-c', stubs + body], {",
		"    cwd: remoteHome,",
		"    env: { HOME: '.', PATH: process.env.PATH || '/usr/bin:/bin' },",
		"    stdio: 'inherit',",
		"    windowsHide: true,",
		"  });",
		"  process.exit(r.status ?? 1);",
		"}",
		"const prefix = 'powershell -NoProfile -NonInteractive -EncodedCommand ';",
		"if (!cmd.startsWith(prefix)) {",
		"  process.stderr.write('unexpected windows command: ' + cmd + '\\n');",
		"  process.exit(1);",
		"}",
		"const encoded = cmd.slice(prefix.length).trim();",
		"const r = spawnSync(" + strconv.Quote(psPath) + ", ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {",
		"  cwd: remoteHome,",
		"  env: { ...process.env, USERPROFILE: remoteHome, ProgramData: remoteProgramData },",
		"  stdio: 'inherit',",
		"  windowsHide: true,",
		"});",
		"process.exit(r.status ?? 1);",
	}, "\n") + "\n"

	fakeSSH := filepath.Join(dir, "fake-revoke-ssh.mjs")
	if err := os.WriteFile(fakeSSH, []byte(script), 0o600); err != nil {
		t.Fatalf("write fake-revoke-ssh.mjs: %v", err)
	}
	return fakeSSH
}

func seedInitiatorAndRemoteForRevoke(t *testing.T, fakeSSH, alias, osTag, remoteSshdConfig, remoteKeys string) (string, string) {
	t.Helper()
	root := t.TempDir()
	home := filepath.Join(root, "initiator-home")
	data := filepath.Join(root, "initiator-data")
	sshDir := filepath.Join(home, ".ssh")
	remoteHome := filepath.Join(root, "remote-home")
	remoteSSH := filepath.Join(remoteHome, ".ssh")
	remoteProgramData := filepath.Join(root, "remote-programdata")
	remoteProgSSH := filepath.Join(remoteProgramData, "ssh")
	for _, d := range []string{sshDir, data, remoteSSH, remoteProgSSH} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			t.Fatalf("mkdir %s: %v", d, err)
		}
	}

	privPath := filepath.Join(sshDir, "id_ed25519_ssh_link")
	if err := os.WriteFile(privPath, []byte("FAKE-PRIVATE-KEY\n"), 0o600); err != nil {
		t.Fatalf("write priv key: %v", err)
	}
	if err := os.WriteFile(privPath+".pub", []byte(testPubKeyA+"\n"), 0o600); err != nil {
		t.Fatalf("write pub key: %v", err)
	}

	osHeader := ""
	if osTag != "" {
		osHeader = "# os: " + osTag + "\n"
	}
	cfg := "# BEGIN WINDOWS-SSH-LINK " + alias + "\n" +
		osHeader +
		"Host " + alias + "\n" +
		"    HostName 192.0.2.50\n" +
		"    Port 22\n" +
		"    User devops\n" +
		"    IdentityFile " + quotePath(privPath) + "\n" +
		"    IdentitiesOnly yes\n" +
		"# END WINDOWS-SSH-LINK " + alias + "\n"
	if err := os.WriteFile(filepath.Join(sshDir, "config"), []byte(cfg), 0o600); err != nil {
		t.Fatalf("write config: %v", err)
	}
	if err := os.WriteFile(filepath.Join(sshDir, "known_hosts"), []byte("192.0.2.50 "+testPubKeyB+"\n"), 0o600); err != nil {
		t.Fatalf("write known_hosts: %v", err)
	}

	authKeysPath := filepath.Join(remoteSSH, "authorized_keys")
	if err := os.WriteFile(authKeysPath, []byte(remoteKeys), 0o600); err != nil {
		t.Fatalf("write remote authorized_keys: %v", err)
	}
	if err := os.WriteFile(filepath.Join(remoteHome, "sshd_config"), []byte(remoteSshdConfig), 0o644); err != nil {
		t.Fatalf("write unix sshd_config: %v", err)
	}
	if err := os.WriteFile(filepath.Join(remoteProgSSH, "sshd_config"), []byte(remoteSshdConfig), 0o644); err != nil {
		t.Fatalf("write windows sshd_config: %v", err)
	}

	t.Setenv("SSH_EASY_LINK_HOME", home)
	t.Setenv("SSH_EASY_LINK_DATA", data)
	t.Setenv("SSH_EASY_LINK_SSH", fakeSSH)
	t.Setenv("FAKE_REMOTE_HOME", remoteHome)
	t.Setenv("FAKE_REMOTE_PROGRAMDATA", remoteProgramData)
	targetOS := osTag
	if targetOS == "" {
		targetOS = "linux"
	}
	t.Setenv("FAKE_TARGET_OS", targetOS)
	return filepath.Join(sshDir, "config"), authKeysPath
}

func runRemoveRevokeRemote(t *testing.T, alias string) (int, map[string]any) {
	t.Helper()
	var out bytes.Buffer
	code := RunCommand([]string{"connect", "remove", "--alias", alias, "--revoke-remote", "--apply", "--json"}, &out)
	var rep map[string]any
	if err := json.Unmarshal(bytes.TrimSpace(out.Bytes()), &rep); err != nil {
		t.Fatalf("unmarshal report: %v\n%s", err, out.String())
	}
	return code, rep
}

func findReportRowState(rep map[string]any, stage string) (string, string) {
	rows, _ := rep["Rows"].([]any)
	for _, raw := range rows {
		m, _ := raw.(map[string]any)
		if m["Stage"] == stage {
			state, _ := m["State"].(string)
			detail, _ := m["Detail"].(string)
			return state, detail
		}
	}
	return "", ""
}

func TestConnectRemoveRevokeRemoteCrossOSAndLockoutGuard(t *testing.T) {
	if _, err := exec.LookPath("sh"); err != nil {
		t.Skip("sh not available")
	}
	fakeSSH := writeRemoteRevokeFakeSSH(t, t.TempDir())

	t.Run("linux_revokes_when_second_key_remains", func(t *testing.T) {
		cfgFile, authKeys := seedInitiatorAndRemoteForRevoke(
			t, fakeSSH, "linuxbox", "linux",
			"Port 22\nPasswordAuthentication no\n",
			testPubKeyA+"\n"+testPubKeyB+"\n",
		)
		code, rep := runRemoveRevokeRemote(t, "linuxbox")
		state, detail := findReportRowState(rep, "收回对方电脑上的钥匙")
		if code != 0 || state != "PASS" {
			t.Fatalf("expected linux remote revoke PASS, got code=%d state=%q detail=%q", code, state, detail)
		}
		gotKeys, _ := os.ReadFile(authKeys)
		if strings.Contains(string(gotKeys), testPubKeyA) || !strings.Contains(string(gotKeys), testPubKeyB) {
			t.Fatalf("unexpected remote authorized_keys after linux revoke:\n%s", string(gotKeys))
		}
		gotCfg, _ := os.ReadFile(cfgFile)
		if strings.Contains(string(gotCfg), "Host linuxbox") {
			t.Fatalf("expected local Host linuxbox removed:\n%s", string(gotCfg))
		}
	})

	t.Run("linux_blocks_last_key_when_password_disabled", func(t *testing.T) {
		_, authKeys := seedInitiatorAndRemoteForRevoke(
			t, fakeSSH, "linuxlast", "linux",
			"Port 22\nPasswordAuthentication yes\nAuthenticationMethods publickey,password\n",
			testPubKeyA+"\n",
		)
		code, rep := runRemoveRevokeRemote(t, "linuxlast")
		state, detail := findReportRowState(rep, "收回对方电脑上的钥匙")
		meta, _ := rep["Meta"].(map[string]any)
		if code != 0 || state != "WARN" || meta["remoteRevokeBlocked"] != "NO_AUTHORIZED_KEYS" {
			t.Fatalf("expected linux lockout protection WARN + NO_AUTHORIZED_KEYS, got code=%d state=%q detail=%q meta=%v", code, state, detail, meta)
		}
		gotKeys, _ := os.ReadFile(authKeys)
		if !strings.Contains(string(gotKeys), testPubKeyA) {
			t.Fatalf("linux last key was deleted despite disabled password login:\n%s", string(gotKeys))
		}
	})

	t.Run("adopted_unknown_os_falls_back_to_posix_and_protects_last_key", func(t *testing.T) {
		_, authKeys := seedInitiatorAndRemoteForRevoke(
			t, fakeSSH, "adoptedlinux", "",
			"Port 22\nPasswordAuthentication no\n",
			testPubKeyA+"\n",
		)
		code, rep := runRemoveRevokeRemote(t, "adoptedlinux")
		state, detail := findReportRowState(rep, "收回对方电脑上的钥匙")
		meta, _ := rep["Meta"].(map[string]any)
		if code != 0 || state != "WARN" || meta["remoteRevokeBlocked"] != "NO_AUTHORIZED_KEYS" {
			t.Fatalf("expected adopted linux fallback lockout protection, got code=%d state=%q detail=%q meta=%v", code, state, detail, meta)
		}
		gotKeys, _ := os.ReadFile(authKeys)
		if !strings.Contains(string(gotKeys), testPubKeyA) {
			t.Fatalf("adopted linux last key was deleted:\n%s", string(gotKeys))
		}
	})

	t.Run("windows_blocks_last_key_when_password_disabled", func(t *testing.T) {
		if runtime.GOOS != "windows" {
			t.Skip("Windows PowerShell integration test runs on Windows")
		}
		_, authKeys := seedInitiatorAndRemoteForRevoke(
			t, fakeSSH, "winlast", "windows",
			"Port 22\r\nPasswordAuthentication no\r\n",
			testPubKeyA+"\r\n",
		)
		code, rep := runRemoveRevokeRemote(t, "winlast")
		state, detail := findReportRowState(rep, "收回对方电脑上的钥匙")
		meta, _ := rep["Meta"].(map[string]any)
		if code != 0 || state != "WARN" || meta["remoteRevokeBlocked"] != "NO_AUTHORIZED_KEYS" {
			t.Fatalf("expected windows lockout protection WARN + NO_AUTHORIZED_KEYS, got code=%d state=%q detail=%q meta=%v", code, state, detail, meta)
		}
		gotKeys, _ := os.ReadFile(authKeys)
		if !strings.Contains(string(gotKeys), testPubKeyA) {
			t.Fatalf("windows last key was deleted despite PasswordAuthentication no:\n%s", string(gotKeys))
		}
	})

	t.Run("windows_revokes_last_key_when_password_enabled", func(t *testing.T) {
		if runtime.GOOS != "windows" {
			t.Skip("Windows PowerShell integration test runs on Windows")
		}
		_, authKeys := seedInitiatorAndRemoteForRevoke(
			t, fakeSSH, "winpwyes", "windows",
			"Port 22\r\nPasswordAuthentication yes\r\nAuthenticationMethods publickey password\r\n",
			testPubKeyA+"\r\n",
		)
		code, rep := runRemoveRevokeRemote(t, "winpwyes")
		state, detail := findReportRowState(rep, "收回对方电脑上的钥匙")
		if code != 0 || state != "PASS" {
			t.Fatalf("expected windows revoke PASS when password login open, got code=%d state=%q detail=%q", code, state, detail)
		}
		gotKeys, _ := os.ReadFile(authKeys)
		if strings.Contains(string(gotKeys), testPubKeyA) {
			t.Fatalf("expected windows key removed when password login open:\n%s", string(gotKeys))
		}
	})
}
