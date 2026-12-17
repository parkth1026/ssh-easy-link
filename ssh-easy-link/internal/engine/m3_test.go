package engine

import (
	"bytes"
	"context"
	"encoding/json"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

func TestMain(m *testing.M) {
	if askpassURL := os.Getenv(AskpassURLEnv); askpassURL != "" {
		os.Exit(RunAskpassHelper(askpassURL, os.Getenv(AskpassTokenEnv), os.Args[1:], os.Stdout))
	}
	if os.Getenv(ElevatedChildEnv) == "1" {
		os.Exit(RunCommand(os.Args[1:], os.Stdout))
	}
	os.Exit(m.Run())
}

func TestBootstrapInvariantsAndSyntax(t *testing.T) {
	mac, errResp := BuildBootstrap("macos", 22)
	if errResp != nil || mac.Kind != "manual" || mac.Shell != "macos" || len(mac.Steps) != 0 {
		t.Fatalf("macos bootstrap = %+v err=%+v", mac, errResp)
	}
	if _, bad := BuildBootstrap("plan9", 22); bad == nil || bad.Status != 400 {
		t.Fatalf("expected 400 for invalid os, got %+v", bad)
	}
	if _, bad := BuildBootstrap("windows", 70000); bad == nil || bad.Status != 400 {
		t.Fatalf("expected 400 for invalid port, got %+v", bad)
	}

	findStep := func(steps []BootstrapStep, id string) BootstrapStep {
		for _, step := range steps {
			if step.ID == id {
				return step
			}
		}
		t.Fatalf("missing bootstrap step %q in %+v", id, steps)
		return BootstrapStep{}
	}

	const psParse = "[Console]::InputEncoding=[Text.Encoding]::UTF8;$s=[Console]::In.ReadToEnd();$t=$null;$e=$null;[void][System.Management.Automation.Language.Parser]::ParseInput($s,[ref]$t,[ref]$e);if($e.Count){$e|Out-String|Write-Error;exit 1}"
	for _, port := range []int{1, 22, 2222, 65535} {
		win, winErr := BuildBootstrap("windows", port)
		if winErr != nil {
			t.Fatalf("windows port %d error: %+v", port, winErr)
		}
		if win.Kind != "command" || win.Shell != "windows" || len(win.Steps) != 2 {
			t.Fatalf("windows metadata = %+v", win)
		}
		if win.Steps[0].ID != BootstrapStepInstall || win.Steps[0].Label != "安装 OpenSSH" {
			t.Fatalf("windows install step metadata = %+v", win.Steps[0])
		}
		if win.Steps[1].ID != BootstrapStepConfig || win.Steps[1].Label != "配置并开启 SSH" {
			t.Fatalf("windows config step metadata = %+v", win.Steps[1])
		}
		for _, step := range win.Steps {
			if step.Length != utf16UnitCount(step.Text) || step.Length >= 2000 || len(step.Text) >= 2000 {
				t.Fatalf("windows step %s port %d length utf16=%d utf8=%d, must be < 2000", step.ID, port, step.Length, len(step.Text))
			}
			if !strings.HasPrefix(step.Text, `powershell -nop -ep Bypass -c "`) || !strings.HasSuffix(step.Text, `"`) {
				t.Fatalf("unexpected wrapper for step %s: %s", step.ID, step.Text)
			}
			if strings.Count(step.Text, `"`) != 2 {
				t.Fatalf("step %s must have exactly the wrapper quotes: %s", step.ID, step.Text)
			}
			inner := strings.TrimSuffix(strings.TrimPrefix(step.Text, `powershell -nop -ep Bypass -c "`), `"`)
			if strings.ContainsAny(inner, "$%\x60\"\r\n") {
				t.Fatalf("forbidden characters found in windows step %s: %s", step.ID, inner)
			}
			for _, shell := range []string{"powershell", "pwsh"} {
				exe, err := exec.LookPath(shell)
				if err != nil {
					continue
				}
				cmd := exec.Command(exe, "-nop", "-c", psParse)
				cmd.Stdin = strings.NewReader(inner)
				if out, err := cmd.CombinedOutput(); err != nil {
					t.Fatalf("%s AST parse failed for %s port %d: %v\n%s", shell, step.ID, port, err, string(out))
				}
			}
		}

		installText := findStep(win.Steps, BootstrapStepInstall).Text
		for _, token := range []string{
			"IsInRole(544)",
			"winget",
			"Microsoft.OpenSSH.Preview",
			"--version','10.4.0.0'",
			"--accept-package-agreements",
			"--accept-source-agreements",
			"--disable-interactivity",
			"WaitForExit(180000)",
			"curl.exe",
			"--max-time 180",
			windowsOpenSSHMSIURL,
			windowsOpenSSHMSISHA,
			"Get-FileHash",
			"Get-AuthenticodeSignature",
			"Microsoft Corporation",
			"msiexec.exe",
			"/qn",
			"/norestart",
			"ADDLOCAL=Client,Server",
			"ExitCode",
			"-eq 3010",
			"dism.exe",
			"OpenSSH.Server~~~~0.0.1.0",
			"UseWUServer=0",
			"RepairContentServerSource=2",
			"/Source:目录",
			"/LimitAccess",
		} {
			if !strings.Contains(installText, token) {
				t.Fatalf("windows install step missing %q", token)
			}
		}
		if strings.Contains(installText, "Add-WindowsCapability") {
			t.Fatalf("windows install step must use DISM FoD fallback, not Add-WindowsCapability")
		}

		configText := findStep(win.Steps, BootstrapStepConfig).Text
		for _, token := range []string{
			"IsInRole(544)",
			"未检测到 OpenSSH，请先运行第一条安装命令。",
			"Set-Service sshd -ST 2",
			"# BEGIN WINDOWS-SSH-LINK",
			"# END WINDOWS-SSH-LINK",
			".ssh-link-bak",
			"# ssh-link temp-password: auto",
			"WindowsSshLink-Any-" + strconv.Itoa(port),
			"IPv4DefaultGateway",
			"[Environment]::UserName",
		} {
			if !strings.Contains(configText, token) {
				t.Fatalf("windows config step missing %q", token)
			}
		}
		if strings.Contains(configText, "msiexec") || strings.Contains(configText, "Add-WindowsCapability") {
			t.Fatalf("windows config step must not install OpenSSH: %s", configText)
		}

		lin, linErr := BuildBootstrap("linux", port)
		if linErr != nil || lin.Kind != "command" || lin.Shell != "linux" || len(lin.Steps) != 1 {
			t.Fatalf("linux bootstrap = %+v err=%+v", lin, linErr)
		}
		linStep := lin.Steps[0]
		if linStep.ID != BootstrapStepSetup || linStep.Label != "安装并开启 SSH" || linStep.Length != utf16UnitCount(linStep.Text) {
			t.Fatalf("linux step metadata = %+v", linStep)
		}
		if !strings.HasPrefix(linStep.Text, "sudo sh -c '") || !strings.HasSuffix(linStep.Text, "'") {
			t.Fatalf("linux bootstrap = %+v", linStep)
		}
		linInner := strings.TrimSuffix(strings.TrimPrefix(linStep.Text, "sudo sh -c '"), "'")
		if strings.Contains(linInner, "'") || strings.ContainsAny(linStep.Text, "\r\n") {
			t.Fatalf("linux bootstrap contains unescaped single quote or newline: %s", linStep.Text)
		}
		if shExe, err := exec.LookPath("sh"); err == nil {
			cmd := exec.Command(shExe, "-n")
			cmd.Stdin = strings.NewReader(linInner)
			if out, err := cmd.CombinedOutput(); err != nil {
				t.Fatalf("sh -n failed for port %d: %v\n%s", port, err, string(out))
			}
		}
	}
}

func TestProbeReadyRejectsSelfAndClassifiesPorts(t *testing.T) {
	for _, selfIP := range append([]string{"127.0.0.1", "127.0.0.9", "::1", "localhost"}, localIPs()...) {
		res := WebProbeReady(context.Background(), selfIP, 22)
		if res.Status != 400 || !strings.Contains(string(res.Body), "这是本机地址，请填对方电脑的。") {
			t.Fatalf("self IP %q: status=%d body=%s", selfIP, res.Status, string(res.Body))
		}
	}
	for _, badIP := range []string{"", "0.0.0.0", "255.255.255.255", "999.1.2.3", "bad host"} {
		res := WebProbeReady(context.Background(), badIP, 22)
		if res.Status != 400 || !strings.Contains(string(res.Body), `"INVALID_FIELD"`) {
			t.Fatalf("bad IP %q: status=%d body=%s", badIP, res.Status, string(res.Body))
		}
	}

	closedLn, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	closedPort := closedLn.Addr().(*net.TCPAddr).Port
	_ = closedLn.Close()

	t.Setenv("SSH_EASY_LINK_TEST_DIAL_HOST", "127.0.0.1")
	closedRes := WebProbeReady(context.Background(), "192.0.2.20", closedPort)
	if closedRes.Status != 200 || !strings.Contains(string(closedRes.Body), `"PORT_CLOSED"`) {
		t.Fatalf("closed port probe: status=%d body=%s", closedRes.Status, string(closedRes.Body))
	}

	nonSSHLn, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen non-ssh: %v", err)
	}
	defer nonSSHLn.Close()
	go func() {
		for {
			c, err := nonSSHLn.Accept()
			if err != nil {
				return
			}
			_, _ = c.Write([]byte("HTTP/1.1 400 Bad Request\r\n\r\n"))
			_ = c.Close()
		}
	}()
	nonSSHPort := nonSSHLn.Addr().(*net.TCPAddr).Port
	notSSHRes := WebProbeReady(context.Background(), "192.0.2.20", nonSSHPort)
	if notSSHRes.Status != 200 || !strings.Contains(string(notSSHRes.Body), `"NOT_SSH"`) {
		t.Fatalf("non-SSH probe: status=%d body=%s", notSSHRes.Status, string(notSSHRes.Body))
	}
}

func TestAskpassSingleUseMemoryAndHostKeyRefusal(t *testing.T) {
	const marker = "AskpassSecret_NeverTouchDisk_8812"
	auditFile := filepath.Join(t.TempDir(), "askpass-audit.jsonl")
	t.Setenv(AskpassAuditEnv, auditFile)

	srv, err := startAskpassServer(marker)
	if err != nil {
		t.Fatalf("startAskpassServer: %v", err)
	}
	defer srv.Close()

	var hostPromptOut bytes.Buffer
	code := RunAskpassHelper(srv.URL(), srv.Token(), []string{"Are you sure you want to continue connecting (yes/no/[fingerprint])?"}, &hostPromptOut)
	if code == 0 || hostPromptOut.Len() != 0 || srv.Served() {
		t.Fatalf("host-key prompt must be refused without fetching secret: code=%d out=%q served=%v", code, hostPromptOut.String(), srv.Served())
	}

	var pwOut bytes.Buffer
	code = RunAskpassHelper(srv.URL(), srv.Token(), []string{"nobody@192.0.2.20's password: "}, &pwOut)
	if code != 0 || pwOut.String() != marker+"\n" || !srv.Served() {
		t.Fatalf("valid password prompt failed: code=%d out=%q served=%v", code, pwOut.String(), srv.Served())
	}

	var replayOut bytes.Buffer
	if replay := RunAskpassHelper(srv.URL(), srv.Token(), []string{"nobody@192.0.2.20's password: "}, &replayOut); replay == 0 || replayOut.Len() != 0 {
		t.Fatalf("single-use token must reject second fetch: code=%d out=%q", replay, replayOut.String())
	}

	auditBytes, err := os.ReadFile(auditFile)
	if err != nil {
		t.Fatalf("read audit file: %v", err)
	}
	if strings.Contains(string(auditBytes), marker) {
		t.Fatal("marker password leaked into audit file")
	}
}

func TestWebPairLinkClosedPortSkipsAskpassAndLocalSshdZeroLeak(t *testing.T) {
	if !supported {
		t.Skip("Windows OpenSSH integration test runs on Windows")
	}
	const marker = "MarkerPw_ZeroLeak_94c7A2_NeverPersist"
	root := t.TempDir()
	home := filepath.Join(root, "home")
	data := filepath.Join(root, "data")
	audit := filepath.Join(root, "audit.jsonl")
	clip := filepath.Join(root, "clip.jsonl")
	if err := os.MkdirAll(filepath.Join(home, ".ssh"), 0o700); err != nil {
		t.Fatalf("mkdir .ssh: %v", err)
	}
	t.Setenv("SSH_EASY_LINK_HOME", home)
	t.Setenv("SSH_EASY_LINK_DATA", data)
	t.Setenv("SSH_EASY_LINK_FAKE_CLIPBOARD", clip)
	t.Setenv("SSH_EASY_LINK_TEST_DIAL_HOST", "127.0.0.1")
	t.Setenv(AskpassAuditEnv, audit)

	closedLn, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	closedPort := closedLn.Addr().(*net.TCPAddr).Port
	_ = closedLn.Close()

	closedRes := WebPairLink(map[string]any{
		"ip":       "192.0.2.20",
		"port":     closedPort,
		"user":     "__sel_nonexistent_user_991__",
		"alias":    "win-closed",
		"os":       "windows",
		"password": marker,
	})
	if closedRes.Status != 200 {
		t.Fatalf("closed WebPairLink status=%d body=%s", closedRes.Status, string(closedRes.Body))
	}
	if strings.Contains(string(closedRes.Body), marker) {
		t.Fatal("marker password leaked in closed-port response")
	}
	if !strings.Contains(string(closedRes.Body), "密码未发送") || !strings.Contains(string(closedRes.Body), `"retry":"bootstrap"`) {
		t.Fatalf("unexpected closed-port report: %s", string(closedRes.Body))
	}
	if _, err := os.Stat(audit); !os.IsNotExist(err) {
		t.Fatalf("askpass helper must NOT be invoked when TCP port is closed, stat err=%v", err)
	}

	if probe := tcp("192.0.2.20", 22, tcpTimeout); probe.ok {
		readyRes := WebProbeReady(context.Background(), "192.0.2.20", 22)
		var readyPayload ProbeReadyPayload
		if err := json.Unmarshal(readyRes.Body, &readyPayload); err == nil && readyPayload.Ready {
			authRes := WebPairLink(map[string]any{
				"ip":          "192.0.2.20",
				"port":        22,
				"user":        "__sel_nonexistent_user_991__",
				"alias":       "win-auth-fail",
				"os":          "windows",
				"fingerprint": readyPayload.HostKey.Fingerprint,
				"password":    marker,
			})
			if authRes.Status != 200 {
				t.Fatalf("auth-fail WebPairLink status=%d body=%s", authRes.Status, string(authRes.Body))
			}
			if strings.Contains(string(authRes.Body), marker) {
				t.Fatal("marker password leaked in auth-fail response")
			}
			if !strings.Contains(string(authRes.Body), `"retry":"password"`) {
				t.Fatalf("expected Meta.retry=password, got: %s", string(authRes.Body))
			}
			auditData, err := os.ReadFile(audit)
			if err != nil || len(strings.Split(strings.TrimSpace(string(auditData)), "\n")) != 1 {
				t.Fatalf("expected 1 askpass invocation against sshd, got %q err=%v", string(auditData), err)
			}
		}
	}

	_ = filepath.WalkDir(root, func(p string, d os.DirEntry, walkErr error) error {
		if walkErr != nil || d.IsDir() {
			return nil
		}
		raw, err := os.ReadFile(p)
		if err == nil && bytes.Contains(raw, []byte(marker)) {
			t.Fatalf("marker password leaked to disk file %s", p)
		}
		return nil
	})
}

func TestActivePairBusyAndCancel(t *testing.T) {
	ctx, attemptID, release, ok := acquireActivePair()
	if !ok {
		t.Fatal("expected initial acquireActivePair to succeed")
	}
	defer release(attemptID)

	release(attemptID + 1)

	busy := WebPairLink(map[string]any{
		"ip":       "192.0.2.20",
		"port":     22,
		"user":     "Administrator",
		"alias":    "win-busy",
		"os":       "windows",
		"password": "pw",
	})
	if busy.Status != 409 || !strings.Contains(string(busy.Body), `"BUSY"`) {
		t.Fatalf("expected 409 BUSY while pair active, got status=%d body=%s", busy.Status, string(busy.Body))
	}

	go func() {
		<-ctx.Done()
		release(attemptID)
	}()
	cancelRes := WebPairCancel()
	if cancelRes.Status != 200 || !strings.Contains(string(cancelRes.Body), `"cancelled":true`) {
		t.Fatalf("WebPairCancel = status=%d body=%s", cancelRes.Status, string(cancelRes.Body))
	}

	ctx2, attemptID2, release2, ok2 := acquireActivePair()
	if !ok2 || attemptID2 <= attemptID {
		t.Fatalf("expected second acquireActivePair immediately after cancel wait: ok=%v id1=%d id2=%d", ok2, attemptID, attemptID2)
	}
	release(attemptID)
	if ctx2.Err() != nil {
		t.Fatal("stale release must not cancel newer attempt")
	}
	release2(attemptID2)
}

func TestLinuxBootstrapTwiceAndRestoreIdempotent(t *testing.T) {
	shExe, err := exec.LookPath("sh")
	if err != nil {
		t.Skip("sh not available")
	}
	if _, err := exec.LookPath("sed"); err != nil {
		t.Skip("sed not available")
	}

	lin, linErr := BuildBootstrap("linux", 2222)
	if linErr != nil {
		t.Fatalf("BuildBootstrap linux: %+v", linErr)
	}
	if len(lin.Steps) != 1 {
		t.Fatalf("linux bootstrap steps = %+v", lin.Steps)
	}
	bootInner := strings.TrimSuffix(strings.TrimPrefix(lin.Steps[0].Text, "sudo sh -c '"), "'")
	restoreCmd := remoteRestorePasswordCommand("linux")

	parseCheck := func(name, script string) {
		cmd := exec.Command(shExe, "-n")
		cmd.Stdin = strings.NewReader(script)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("sh -n %s failed: %v\n%s", name, err, string(out))
		}
	}
	parseCheck("linux-bootstrap", bootInner)
	restoreInner := strings.ReplaceAll(strings.TrimSuffix(strings.TrimPrefix(restoreCmd, "sh -c '"), "'"), `'"'"'`, `'`)
	parseCheck("linux-restore", restoreInner)

	dir := t.TempDir()
	etcSSH := filepath.Join(dir, "etc-ssh")
	if err := os.MkdirAll(etcSSH, 0o755); err != nil {
		t.Fatalf("mkdir etc-ssh: %v", err)
	}
	cfgFile := filepath.Join(etcSSH, "sshd_config")
	cfgPosix := filepath.ToSlash(cfgFile)
	etcPosix := filepath.ToSlash(etcSSH)
	orig := strings.Join([]string{
		"Include /etc/ssh/sshd_config.d/*.conf",
		"PasswordAuthentication no",
		"ChallengeResponseAuthentication no",
		"UsePAM yes",
		"",
	}, "\n")
	if err := os.WriteFile(cfgFile, []byte(orig), 0o600); err != nil {
		t.Fatalf("write sshd_config: %v", err)
	}

	sandboxBoot := strings.ReplaceAll(bootInner, "/etc/ssh/sshd_config.d/*.conf", etcPosix+"/sshd_config.d/*.conf")
	sandboxBoot = strings.ReplaceAll(sandboxBoot, "c=/etc/ssh/sshd_config", "c="+shSingleQuote(cfgPosix))

	stubs := "sshd() { return 0; }; systemctl() { return 0; }; service() { return 0; }; ufw() { return 0; }; hostname() { echo 192.0.2.20; }; id() { if [ \"$1\" = \"-u\" ]; then echo 0; else command id \"$@\"; fi; }; "
	runSh := func(label, script string) {
		cmd := exec.Command(shExe, "-c", stubs+script)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("%s failed: %v\n%s", label, err, string(out))
		}
	}

	runSh("bootstrap-1", sandboxBoot)
	afterFirstBytes, err := os.ReadFile(cfgFile)
	if err != nil {
		t.Fatalf("read after first bootstrap: %v", err)
	}
	afterFirst := string(afterFirstBytes)
	if !strings.Contains(afterFirst, "# ssh-link temp-password: auto") ||
		!strings.Contains(afterFirst, "# ssh-link temp-password-end") ||
		!strings.Contains(afterFirst, "PasswordAuthentication yes") ||
		!strings.Contains(afterFirst, "# ssh-link temp-disabled: PasswordAuthentication no") {
		t.Fatalf("unexpected sshd_config after 1st bootstrap:\n%s", afterFirst)
	}

	runSh("bootstrap-2", sandboxBoot)
	afterSecondBytes, err := os.ReadFile(cfgFile)
	if err != nil {
		t.Fatalf("read after second bootstrap: %v", err)
	}
	afterSecond := string(afterSecondBytes)
	if afterSecond != afterFirst {
		t.Fatalf("2x linux bootstrap not idempotent:\n--- first ---\n%s\n--- second ---\n%s", afterFirst, afterSecond)
	}

	sandboxRestore := strings.ReplaceAll(restoreInner, "/etc/ssh/sshd_config", cfgPosix)
	sandboxRestore = strings.ReplaceAll(sandboxRestore, "run_root sh -c '", "run_root "+shSingleQuote(shExe)+" -c '")
	runSh("restore", sandboxRestore)

	afterRestoreBytes, err := os.ReadFile(cfgFile)
	if err != nil {
		t.Fatalf("read after restore: %v", err)
	}
	afterRestore := string(afterRestoreBytes)
	if strings.Contains(afterRestore, "PasswordAuthentication yes") ||
		strings.Contains(afterRestore, "AuthenticationMethods any") ||
		strings.Contains(afterRestore, "temp-password") ||
		strings.Contains(afterRestore, "temp-disabled") {
		t.Fatalf("temp password directives leaked after restore:\n%s", afterRestore)
	}
	if !strings.Contains(afterRestore, "\nPasswordAuthentication no\n") {
		t.Fatalf("original PasswordAuthentication no missing after restore:\n%s", afterRestore)
	}
}

func TestScrubReportSecretScrubsMetaAndRollbackNeedHonesty(t *testing.T) {
	const secret = "TopSecret_4491_DoNotPersist"
	r := NewReport()
	r.Add("公钥认证", "FAIL", "err="+secret, "fix="+secret)
	r.Meta.Set("detail", "meta="+secret)
	r.Meta.Set("count", 3)
	scrubReportSecret(r, secret)
	raw, err := Marshal(r)
	if err != nil {
		t.Fatalf("Marshal report: %v", err)
	}
	if bytes.Contains(raw, []byte(secret)) {
		t.Fatalf("secret leaked in report JSON: %s", string(raw))
	}

	rev, rest := rollbackNeedForOutcome(remoteOutcome{result: map[string]any{"Added": false, "TempPassword": true, "Admin": false}})
	if rev || rest {
		t.Fatalf("expected needRevoke=false needRestorePw=false, got %v %v", rev, rest)
	}
	revNil, restNil := rollbackNeedForOutcome(remoteOutcome{})
	if !revNil || !restNil {
		t.Fatalf("expected nil outcome to require both rollback steps, got %v %v", revNil, restNil)
	}

	rWarn := NewReport()
	recordRollbackOutcome(rWarn, false, "ok", "partial")
	if rWarn.Meta.values["rolledBack"] != false || rWarn.find("回滚", "WARN") == nil {
		t.Fatalf("expected honest WARN + rolledBack=false, got rows=%+v meta=%+v", rWarn.Rows, rWarn.Meta.values)
	}
}

func TestScanHostKeysFallsBackWhenKeyscanFailsPostQuantumKex(t *testing.T) {
	dir := t.TempDir()
	fakeKeyscan := filepath.Join(dir, "fake-keyscan.mjs")
	fakeSSH := filepath.Join(dir, "fake-ssh.mjs")
	const sampleLine = "192.0.2.88 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIG5vbmNlRWQyNTUxOUZpeHR1cmVLZXlGb3JUZXN0aW5n\n"

	if err := os.WriteFile(fakeKeyscan, []byte(
		"process.stderr.write('choose_kex: unsupported KEX method sntrup761x25519-sha512@openssh.com\\n');\nprocess.exit(1);\n",
	), 0o600); err != nil {
		t.Fatalf("write fake-keyscan: %v", err)
	}
	if err := os.WriteFile(fakeSSH, []byte(
		"import fs from 'node:fs';\n"+
			"const opt = process.argv.find(a => a.startsWith('UserKnownHostsFile='));\n"+
			"if (opt) {\n"+
			"  const p = opt.slice('UserKnownHostsFile='.length).replace(/^\"|\"$/g, '');\n"+
			"  fs.writeFileSync(p, "+strconv.Quote(sampleLine)+", 'utf8');\n"+
			"}\n"+
			"process.exit(255);\n",
	), 0o600); err != nil {
		t.Fatalf("write fake-ssh: %v", err)
	}

	t.Setenv("SSH_EASY_LINK_SSH_KEYSCAN", fakeKeyscan)
	t.Setenv("SSH_EASY_LINK_SSH", fakeSSH)

	e := New(CurrentPaths())
	keys, err := e.scanHostKeysContext(context.Background(), newTarget("worker002", "192.0.2.88", 22, "probe"))
	if err != nil {
		t.Fatalf("expected fallback scanHostKeysContext to succeed, got err=%v", err)
	}
	if len(keys) != 1 || !strings.HasPrefix(keys[0].Line, "ssh-ed25519 ") {
		t.Fatalf("unexpected fallback keys: %+v", keys)
	}
}

func TestWhoamiMatchesUserSupportsMsysPlusAndDomainFormats(t *testing.T) {
	cases := []struct {
		actual   string
		expected string
		want     bool
	}{
		{"NODE-A\\Administrator", "Administrator", true},
		{"NODE-A+Administrator", "Administrator", true},
		{"NODE-A+administrator\r\n", "NODE-A\\Administrator", true},
		{"CORP+alice", "alice@corp.example", true},
		{"foo+bar", "foo+bar", true},
		{"NODE-A+Guest", "Administrator", false},
	}
	for _, tc := range cases {
		if got := whoamiMatchesUser(tc.actual, tc.expected); got != tc.want {
			t.Fatalf("whoamiMatchesUser(%q, %q) = %v, want %v", tc.actual, tc.expected, got, tc.want)
		}
	}
}
