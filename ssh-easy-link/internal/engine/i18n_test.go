package engine

import (
	"bytes"
	"context"
	"encoding/json"
	"net"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"unicode"
)

func hasHan(s string) bool {
	for _, r := range s {
		if unicode.Is(unicode.Han, r) {
			return true
		}
	}
	return false
}

func assertZeroHan(t *testing.T, label, text string) {
	t.Helper()
	if hasHan(text) {
		t.Fatalf("%s still contains Han characters:\n%s", label, text)
	}
}

func closedLoopbackPort(t *testing.T) int {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("net.Listen: %v", err)
	}
	port := ln.Addr().(*net.TCPAddr).Port
	_ = ln.Close()
	return port
}

func TestResolveCLILang(t *testing.T) {
	t.Setenv("SSH_EASY_LINK_LANG", "")
	t.Setenv("LANG", "en_US.UTF-8")
	t.Setenv("LC_ALL", "C.UTF-8")

	lang, clean, err := ResolveCLILang([]string{"connect", "list", "--json"})
	if err != nil || lang != LangZH || !slices.Equal(clean, []string{"connect", "list", "--json"}) {
		t.Fatalf("default lang = (%q, %v, %v), want (%q, [connect list --json], nil)", lang, clean, err, LangZH)
	}

	lang, clean, err = ResolveCLILang([]string{"--lang", "en", "connect", "list", "--json"})
	if err != nil || lang != LangEN || !slices.Equal(clean, []string{"connect", "list", "--json"}) {
		t.Fatalf("--lang en prefix = (%q, %v, %v)", lang, clean, err)
	}

	lang, clean, err = ResolveCLILang([]string{"connect", "list", "--lang", "EN_US", "--json"})
	if err != nil || lang != LangEN || !slices.Equal(clean, []string{"connect", "list", "--json"}) {
		t.Fatalf("--lang EN_US middle = (%q, %v, %v)", lang, clean, err)
	}

	lang, clean, err = ResolveCLILang([]string{"connect", "list", "--lang", "zh-CN"})
	if err != nil || lang != LangZH || !slices.Equal(clean, []string{"connect", "list"}) {
		t.Fatalf("--lang zh-CN = (%q, %v, %v)", lang, clean, err)
	}

	t.Setenv("SSH_EASY_LINK_LANG", "en")
	lang, clean, err = ResolveCLILang([]string{"accept", "status"})
	if err != nil || lang != LangEN || !slices.Equal(clean, []string{"accept", "status"}) {
		t.Fatalf("env SSH_EASY_LINK_LANG=en = (%q, %v, %v)", lang, clean, err)
	}

	lang, clean, err = ResolveCLILang([]string{"accept", "status", "--lang", "zh"})
	if err != nil || lang != LangZH || !slices.Equal(clean, []string{"accept", "status"}) {
		t.Fatalf("--lang zh overriding env = (%q, %v, %v)", lang, clean, err)
	}

	for _, badArgs := range [][]string{
		{"connect", "list", "--lang"},
		{"connect", "list", "--lang", "--json"},
		{"connect", "list", "--lang", "en", "--lang", "zh"},
		{"connect", "list", "--lang", "fr"},
		{"connect", "list", "--lang", "en\n"},
	} {
		t.Setenv("SSH_EASY_LINK_LANG", "")
		if _, _, err := ResolveCLILang(badArgs); err == nil {
			t.Fatalf("ResolveCLILang(%v) succeeded, want error", badArgs)
		}
	}

	t.Setenv("SSH_EASY_LINK_LANG", "de")
	if _, _, err := ResolveCLILang([]string{"connect", "list"}); err == nil {
		t.Fatal("ResolveCLILang with invalid SSH_EASY_LINK_LANG succeeded, want error")
	}
}

func TestHelpForLangENAndZH(t *testing.T) {
	en := HelpFor(LangEN)
	assertZeroHan(t, "HelpFor(LangEN)", en)
	for _, want := range []string{
		"accept serve",
		"connect link",
		"connect list",
		"connect test",
		"connect rename",
		"connect edit",
		"connect retrust",
		"connect repair",
		"connect remove",
		"connect adopt",
		"backups",
		"accept status",
		"accept stop",
		"accept autostart",
		"accept password-login",
		"accept firewall",
		"accept port",
		"accept setup",
		"accept revoke",
		"connect check",
		"connect keygen",
		"connect agent",
		"accept check",
		"accept export",
		"connect trust",
		"connect setup",
		"restore --manifest",
		"--lang zh|en",
		"SchemaVersion=2",
	} {
		if !strings.Contains(en, want) {
			t.Fatalf("HelpFor(LangEN) missing %q:\n%s", want, en)
		}
	}

	zh := HelpFor(LangZH)
	if !hasHan(zh) || !strings.Contains(zh, "--lang zh|en") {
		t.Fatalf("HelpFor(LangZH) expected Chinese help with --lang zh|en, got:\n%s", zh)
	}
}

func runCLIBoth(t *testing.T, args ...string) (int, string, int, map[string]any) {
	t.Helper()
	var textBuf bytes.Buffer
	textCode := RunCommand(args, &textBuf)

	var jsonBuf bytes.Buffer
	jsonArgs := append(slices.Clone(args), "--json")
	jsonCode := RunCommand(jsonArgs, &jsonBuf)

	var parsed map[string]any
	if err := json.Unmarshal(jsonBuf.Bytes(), &parsed); err != nil {
		t.Fatalf("RunCommand(%v) invalid JSON (code=%d): %v\n%s", jsonArgs, jsonCode, err, jsonBuf.String())
	}
	return textCode, textBuf.String(), jsonCode, parsed
}

func assertReportEnglishRowsAndCanonicalStages(t *testing.T, label string, parsed map[string]any, wantStages ...string) {
	t.Helper()
	if parsed["SchemaVersion"] != float64(2) {
		t.Fatalf("%s SchemaVersion = %v, want 2", label, parsed["SchemaVersion"])
	}
	rows, ok := parsed["Rows"].([]any)
	if !ok || len(rows) == 0 {
		t.Fatalf("%s missing Rows: %v", label, parsed)
	}
	for i, raw := range rows {
		row, _ := raw.(map[string]any)
		stage, _ := row["Stage"].(string)
		detail, _ := row["Detail"].(string)
		remedy, _ := row["Remedy"].(string)
		assertZeroHan(t, label+" Row["+strconv.Itoa(i)+"].Detail", detail)
		assertZeroHan(t, label+" Row["+strconv.Itoa(i)+"].Remedy", remedy)
		if i < len(wantStages) && wantStages[i] != "" && stage != wantStages[i] {
			t.Fatalf("%s Row[%d].Stage = %q, want %q", label, i, stage, wantStages[i])
		}
	}
}

func TestRunCommandLangENCommandsAndDiskInvariance(t *testing.T) {
	if !supported {
		t.Skip("supported platform test")
	}
	home, data, _ := setupM4Sandbox(t)
	t.Setenv("COMPUTERNAME", "TEST-BOX")
	t.Setenv("USERDOMAIN", "")
	t.Setenv("USERNAME", "dev")
	t.Setenv("SSH_EASY_LINK_LANG", "")
	t.Setenv("SSH_EASY_LINK_FAKE_ADMIN", "1")

	port := closedLoopbackPort(t)
	t.Setenv("SSH_EASY_LINK_TEST_DIAL_HOST", "127.0.0.1")

	cfgText := strings.Join([]string{
		"# BEGIN WINDOWS-SSH-LINK office",
		"# os: windows",
		"Host office",
		"    HostName 192.0.2.10",
		"    User dev",
		"    Port " + strconv.Itoa(port),
		`    IdentityFile "~/.ssh/id_ed25519_ssh_link"`,
		"    IdentitiesOnly yes",
		"    ServerAliveInterval 30",
		"    ServerAliveCountMax 3",
		"Host *",
		"# END WINDOWS-SSH-LINK office",
		"",
		"Host legacy",
		"    HostName 192.0.2.20",
		"    User ops",
		"    Port " + strconv.Itoa(port),
		"",
	}, "\n")
	if err := os.WriteFile(filepath.Join(home, ".ssh", "config"), []byte(cfgText), 0o600); err != nil {
		t.Fatalf("write config: %v", err)
	}

	tCode, tOut, jCode, jMap := runCLIBoth(t, "connect", "list", "--check", "--lang", "en")
	if tCode != 0 || jCode != 0 {
		t.Fatalf("connect list --check codes = (%d, %d)", tCode, jCode)
	}
	assertZeroHan(t, "connect list --check text", tOut)
	results, _ := jMap["results"].([]any)
	if len(results) != 2 {
		t.Fatalf("connect list --check results = %v", jMap)
	}
	for i, item := range results {
		rm, _ := item.(map[string]any)
		whyVal, _ := rm["why"].(string)
		assertZeroHan(t, "CheckResult.Why["+strconv.Itoa(i)+"]", whyVal)
	}

	tCode, tOut, jCode, jMap = runCLIBoth(t, "connect", "rename", "--alias", "no-such", "--new-alias", "studio", "--lang", "en")
	if tCode != 1 || jCode != 1 {
		t.Fatalf("connect rename missing codes = (%d, %d)", tCode, jCode)
	}
	assertZeroHan(t, "connect rename missing text", tOut)
	assertReportEnglishRowsAndCanonicalStages(t, "connect rename missing", jMap, "操作错误")
	meta, _ := jMap["Meta"].(map[string]any)
	if meta["code"] != "NO_SUCH_HOST" || meta["field"] != "alias" {
		t.Fatalf("Meta = %v, want NO_SUCH_HOST/alias", meta)
	}

	tCode, tOut, jCode, jMap = runCLIBoth(t, "connect", "rename", "--alias", "legacy", "--new-alias", "studio", "--lang", "en")
	if tCode != 1 || jCode != 1 {
		t.Fatalf("connect rename unmanaged codes = (%d, %d)", tCode, jCode)
	}
	assertZeroHan(t, "connect rename unmanaged text", tOut)
	assertReportEnglishRowsAndCanonicalStages(t, "connect rename unmanaged", jMap, "操作错误")
	meta, _ = jMap["Meta"].(map[string]any)
	if meta["code"] != "NOT_MANAGED" {
		t.Fatalf("Meta = %v, want NOT_MANAGED", meta)
	}

	for _, planArgs := range [][]string{
		{"connect", "rename", "--alias", "office", "--new-alias", "studio", "--lang", "en"},
		{"connect", "edit", "--alias", "office", "--host", "192.0.2.30", "--port", "2222", "--user", "ops", "--lang", "en"},
		{"connect", "remove", "--alias", "office", "--revoke-remote", "--lang", "en"},
		{"connect", "adopt", "--alias", "legacy", "--lang", "en"},
		{"accept", "firewall", "--peer-ip", "192.0.2.10,192.0.2.20", "--lang", "en"},
		{"accept", "port", "--port", "2222", "--lang", "en"},
	} {
		label := strings.Join(planArgs, " ")
		pTextCode, pText, pJSONCode, pJSON := runCLIBoth(t, planArgs...)
		if pTextCode != 2 || pJSONCode != 2 {
			t.Fatalf("%s codes = (%d, %d), want 2", label, pTextCode, pJSONCode)
		}
		assertZeroHan(t, label+" text", pText)
		assertReportEnglishRowsAndCanonicalStages(t, label+" json", pJSON, "变更计划")
	}

	tCode, tOut, jCode, jMap = runCLIBoth(t, "accept", "password-login", "--enabled", "false", "--lang", "en")
	if tCode != 1 || jCode != 1 {
		t.Fatalf("accept password-login zero-key codes = (%d, %d)", tCode, jCode)
	}
	assertZeroHan(t, "accept password-login zero-key text", tOut)
	assertReportEnglishRowsAndCanonicalStages(t, "accept password-login zero-key json", jMap, "密码登录")
	meta, _ = jMap["Meta"].(map[string]any)
	if meta["reason"] != "NO_AUTHORIZED_KEYS" {
		t.Fatalf("zero-key Meta = %v", meta)
	}

	pubFile := filepath.Join(t.TempDir(), "a.pub")
	if err := os.WriteFile(pubFile, []byte(testPubKeyA+"\n"), 0o600); err != nil {
		t.Fatalf("write pubFile: %v", err)
	}
	var addOut bytes.Buffer
	if code := RunCommand([]string{"accept", "setup", "--public-key-file", pubFile, "--apply", "--lang", "en"}, &addOut); code != 0 {
		t.Fatalf("accept setup --apply failed: %d\n%s", code, addOut.String())
	}
	assertZeroHan(t, "accept setup --apply text", addOut.String())

	tCode, tOut, jCode, jMap = runCLIBoth(t, "accept", "password-login", "--enabled", "false", "--lang", "en")
	if tCode != 2 || jCode != 2 {
		t.Fatalf("accept password-login plan codes = (%d, %d)", tCode, jCode)
	}
	assertZeroHan(t, "accept password-login plan text", tOut)
	assertReportEnglishRowsAndCanonicalStages(t, "accept password-login plan json", jMap, "变更计划")

	var pwApplyBuf bytes.Buffer
	if code := RunCommand([]string{"accept", "password-login", "--enabled", "false", "--apply", "--lang", "en"}, &pwApplyBuf); code != 0 {
		t.Fatalf("accept password-login --apply failed: %d\n%s", code, pwApplyBuf.String())
	}
	assertZeroHan(t, "accept password-login --apply text", pwApplyBuf.String())

	var adoptBuf bytes.Buffer
	if code := RunCommand([]string{"connect", "adopt", "--alias", "legacy", "--apply", "--lang", "en"}, &adoptBuf); code != 0 {
		t.Fatalf("connect adopt --apply failed: %d\n%s", code, adoptBuf.String())
	}
	assertZeroHan(t, "connect adopt --apply text", adoptBuf.String())

	var renameBuf bytes.Buffer
	if code := RunCommand([]string{"connect", "rename", "--alias", "office", "--new-alias", "studio", "--apply", "--lang", "en"}, &renameBuf); code != 0 {
		t.Fatalf("connect rename --apply failed: %d\n%s", code, renameBuf.String())
	}
	assertZeroHan(t, "connect rename --apply text", renameBuf.String())

	tCode, tOut, jCode, jMap = runCLIBoth(t, "accept", "status", "--lang", "en")
	if tCode != 0 || jCode != 0 {
		t.Fatalf("accept status codes = (%d, %d)", tCode, jCode)
	}
	assertZeroHan(t, "accept status text", tOut)
	ips, _ := jMap["ips"].([]any)
	for i, rawIP := range ips {
		ipMap, _ := rawIP.(map[string]any)
		label, _ := ipMap["label"].(string)
		assertZeroHan(t, "LocalIP.Label["+strconv.Itoa(i)+"]", label)
	}

	tCode, tOut, jCode, jMap = runCLIBoth(t, "backups", "--lang", "en")
	if tCode != 0 || jCode != 0 {
		t.Fatalf("backups codes = (%d, %d)", tCode, jCode)
	}
	assertZeroHan(t, "backups text", tOut)
	backupsList, _ := jMap["backups"].([]any)
	if len(backupsList) < 3 {
		t.Fatalf("expected >= 3 backups, got %v", backupsList)
	}
	for i, rawB := range backupsList {
		bm, _ := rawB.(map[string]any)
		whatVal, _ := bm["what"].(string)
		assertZeroHan(t, "BackupItem.What["+strconv.Itoa(i)+"]", whatVal)
	}

	entries, err := os.ReadDir(filepath.Join(data, "backups"))
	if err != nil || len(entries) == 0 {
		t.Fatalf("read backups dir: %v", err)
	}
	for _, entry := range entries {
		rawManifest, err := os.ReadFile(filepath.Join(data, "backups", entry.Name(), "manifest.json"))
		if err != nil {
			t.Fatalf("read manifest: %v", err)
		}
		var m manifest
		if err := json.Unmarshal(rawManifest, &m); err != nil {
			t.Fatalf("unmarshal manifest: %v", err)
		}
		if !hasHan(m.What) {
			t.Fatalf("on-disk manifest.json What must remain canonical Chinese, got %q", m.What)
		}
	}
}

func TestWebBridgeRemainsCanonicalChineseWhenLangEnvIsEN(t *testing.T) {
	if !supported {
		t.Skip("supported platform test")
	}
	home, _, _ := setupM4Sandbox(t)
	t.Setenv("SSH_EASY_LINK_LANG", "en")
	t.Setenv("SSH_EASY_LINK_FAKE_ADMIN", "0")
	t.Setenv("SSH_EASY_LINK_FAKE_ELEVATE", "allow")
	t.Setenv("SSH_EASY_LINK_TEST_DIAL_HOST", "127.0.0.1")

	port := closedLoopbackPort(t)
	cfgText := strings.Join([]string{
		"# BEGIN WINDOWS-SSH-LINK office",
		"# os: windows",
		"Host office",
		"    HostName 192.0.2.10",
		"    User dev",
		"    Port " + strconv.Itoa(port),
		`    IdentityFile "~/.ssh/id_ed25519_ssh_link"`,
		"    IdentitiesOnly yes",
		"Host *",
		"# END WINDOWS-SSH-LINK office",
		"",
	}, "\n")
	if err := os.WriteFile(filepath.Join(home, ".ssh", "config"), []byte(cfgText), 0o600); err != nil {
		t.Fatalf("write config: %v", err)
	}

	quick := WebQuickCheck()
	if quick.Status != 200 || !strings.Contains(string(quick.Body), "连不上") {
		t.Fatalf("WebQuickCheck must stay canonical Chinese, got status=%d body=%s", quick.Status, string(quick.Body))
	}

	plan := WebChangeHost("office", "rename", map[string]any{"newAlias": "studio", "apply": false})
	if plan.Status != 200 || !strings.Contains(string(plan.Body), "受管区块") {
		t.Fatalf("WebChangeHost plan must stay canonical Chinese, got status=%d body=%s", plan.Status, string(plan.Body))
	}

	missing := WebChangeHost("no-such", "rename", map[string]any{"newAlias": "studio", "apply": false})
	if missing.Status != 404 || !strings.Contains(string(missing.Body), "没有这个别名") {
		t.Fatalf("WebChangeHost 404 must stay canonical Chinese, got status=%d body=%s", missing.Status, string(missing.Body))
	}

	elevatedPort := WebLocalPort(context.Background(), map[string]any{"port": 2222, "apply": true})
	if elevatedPort.Status != 200 || !strings.Contains(string(elevatedPort.Body), "已切换到端口 2222") {
		t.Fatalf("WebLocalPort elevated child must stay canonical Chinese, got status=%d body=%s", elevatedPort.Status, string(elevatedPort.Body))
	}

	localRes := WebGetLocal()
	if localRes.Status != 200 {
		t.Fatalf("WebGetLocal status = %d", localRes.Status)
	}
	var st LocalStatusPayload
	if err := json.Unmarshal(localRes.Body, &st); err != nil {
		t.Fatalf("unmarshal WebGetLocal: %v", err)
	}
	for _, ip := range st.IPs {
		if !hasHan(ip.Label) {
			t.Fatalf("WebGetLocal IP label must remain canonical Chinese, got %q", ip.Label)
		}
	}

	backupsRes := WebGetBackups()
	if backupsRes.Status != 200 || !strings.Contains(string(backupsRes.Body), "修改本机 SSH 端口为 2222") {
		t.Fatalf("WebGetBackups must remain canonical Chinese, got status=%d body=%s", backupsRes.Status, string(backupsRes.Body))
	}
}

func TestTranslateStageAndEngineCatalogZeroHan(t *testing.T) {
	stages := []string{
		"参数/环境错误", "操作错误", "保存报告", "变更计划", "主机校验", "公钥认证", "密码认证", "公钥放置",
		"本机配置", "有效配置", "专用密钥", "主机指纹", "关闭临时密码登录", "恢复密码登录", "SSH 服务",
		"端口监听", "防火墙规则", "钥匙文件权限", "密码登录", "开机自启", "端口", "授权钥匙", "提权",
		"预检", "恢复", "回滚", "启动本机 SSH 服务", "本机身份", "SSH 客户端", "私钥", "私钥 ACL",
		"用户公钥", "标准 config", "主机信任", "SSH 认证", "严格主机校验与公钥登录", "授权公钥与 ACL",
		"管理员权限", "IPv4 监听", "sshd 配置语法", "服务配置/公钥 ACL", "防火墙", "端到端可达性",
		"目标账号", "授权文件 ACL", "控制端公钥", "授权文件", "公钥认证策略", "防火墙与账号策略",
		"账号访问限制", "下一步", "目标导出", "远端密码登录检查", "密码登录并写入公钥", "本机信任与别名",
		"回退失败", "文件回退", "改名", "修改连接", "密码登录并重新放钥匙", "收回对方电脑上的钥匙",
		"删除连接", "接管连接", "取消", "系统设置引导",
	}
	for _, st := range stages {
		got := TranslateStage(LangEN, st)
		if got == "" || hasHan(got) {
			t.Fatalf("TranslateStage(LangEN, %q) = %q", st, got)
		}
		if zh := TranslateStage(LangZH, st); zh != st {
			t.Fatalf("TranslateStage(LangZH, %q) = %q, want unchanged", st, zh)
		}
	}

	messages := []string{
		genericRemedy,
		NeedAdminMessage,
		revokeLastKeyLockoutMessage,
		restoreLockoutMessage,
		"用法：ssh-easy-link <connect|accept> <action>，查看 --help。",
		"未知 action。",
		"未知位置参数。",
		"重复选项 --alias。",
		"参数不能包含换行或 NUL。",
		"未知选项或缺值：--foo。",
		"报告文件已存在，不覆盖；请选择新文件名。",
		"报告父目录不存在。",
		"连接被拒绝（端口没开）。",
		"192.0.2.10:22 TCP 已连通；尚未证明 SSH 认证成功。",
		"192.0.2.10:22 TCP 超时。",
		"所有者不符合预期；缺少完全控制：S-1-5-18",
		"读取文件权限失败（Win32 错误 5）。",
		"macOS 不允许第三方程序直接修改远程登录或系统服务设置，请打开「系统设置 → 通用 → 共享 → 远程登录」手动操作。",
		"Linux 上 accept setup 仅支持管理当前账号的授权钥匙（--public-key-file），不支持 --peer-ip / --user 跨账号配置。",
	}
	for _, msg := range messages {
		got := TranslateText(LangEN, msg)
		assertZeroHan(t, msg, got)
	}
}
