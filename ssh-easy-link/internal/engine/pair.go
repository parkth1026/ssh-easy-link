package engine

import (
	"cmp"
	"context"
	"fmt"
	"os"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

var (
	activePairMu      sync.Mutex
	activePairSeq     uint64
	activeAttemptID   uint64
	activePairCancel  context.CancelFunc
	activePairDone    chan struct{}
)

func acquireActivePair() (context.Context, uint64, func(uint64), bool) {
	activePairMu.Lock()
	if activePairDone != nil {
		activePairMu.Unlock()
		return nil, 0, nil, false
	}
	activePairSeq++
	attemptID := activePairSeq
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	activeAttemptID = attemptID
	activePairCancel = cancel
	activePairDone = done
	activePairMu.Unlock()

	var once sync.Once
	release := func(id uint64) {
		if id != attemptID {
			return
		}
		once.Do(func() {
			cancel()
			activePairMu.Lock()
			if activeAttemptID == id {
				activeAttemptID = 0
				activePairCancel = nil
				activePairDone = nil
			}
			activePairMu.Unlock()
			close(done)
		})
	}
	return ctx, attemptID, release, true
}

func withActivePairLock(paths Paths, fn func(context.Context) WebResponse) WebResponse {
	ctx, attemptID, releaseActive, acquired := acquireActivePair()
	if !acquired {
		return WebError(409, "BUSY", "上一次配对还没结束。", nil)
	}
	defer releaseActive(attemptID)

	if supported {
		runtime.LockOSThread()
		defer runtime.UnlockOSThread()
		releaseMutex, mutexErr := tryAcquireMutex(paths.MutationMutex())
		if mutexErr != nil {
			return WebError(500, "INTERNAL", "本机服务暂时无法处理此请求。", nil)
		}
		if releaseMutex == nil {
			return WebError(409, "BUSY", "上一次配对还没结束。", nil)
		}
		defer releaseMutex()
	}
	return fn(ctx)
}

func WebPairCancel() WebResponse {
	activePairMu.Lock()
	cancel := activePairCancel
	done := activePairDone
	activePairMu.Unlock()
	if cancel != nil {
		cancel()
	}
	if done != nil {
		select {
		case <-done:
		case <-time.After(5 * time.Second):
		}
	}
	return WebJSON(200, map[string]any{"cancelled": true})
}

func ValidPairOS(targetOS string) bool {
	return targetOS == "windows" || targetOS == "linux" || targetOS == "macos"
}

func ValidPairUser(user string) bool {
	return user != "" && utf8.ValidString(user) && !ExceedsUTF16Units(user, 255) &&
		!strings.HasPrefix(user, "-") && !strings.ContainsAny(user, "\x00\r\n") &&
		targetUser.MatchString(user)
}

func ValidPairAlias(alias string) string {
	return aliasProblem(alias)
}

func ValidPairFingerprint(fp string) bool {
	return fingerprintForm.MatchString(fp)
}

func ValidPairPassword(pw string) bool {
	return pw != "" && utf8.ValidString(pw) && !ExceedsUTF16Units(pw, 1024) && !strings.ContainsAny(pw, "\x00\r\n")
}

func scrubSecret(text, secret string) string {
	if secret == "" || text == "" || !strings.Contains(text, secret) {
		return text
	}
	return strings.ReplaceAll(text, secret, "[已隐藏]")
}

func scrubReportSecret(r *Report, secret string) {
	if r == nil || secret == "" {
		return
	}
	for i := range r.Rows {
		r.Rows[i].Detail = scrubSecret(r.Rows[i].Detail, secret)
		if r.Rows[i].Remedy != nil {
			cleaned := scrubSecret(*r.Rows[i].Remedy, secret)
			r.Rows[i].Remedy = &cleaned
		}
	}
	for k, v := range r.Meta.values {
		if s, ok := v.(string); ok {
			r.Meta.values[k] = scrubSecret(s, secret)
		}
	}
}

func shSingleQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", `'"'"'`) + "'"
}

func remoteInstallCommand(targetOS string, pub *PublicKey) string {
	if targetOS == "linux" || targetOS == "macos" {
		script := `set -e; ` +
			`umask 077; ` +
			`d="$HOME/.ssh"; f="$d/authorized_keys"; ` +
			`mkdir -p "$d"; chmod 700 "$d"; ` +
			`[ -f "$f" ] || : > "$f"; ` +
			`added=false; ` +
			`if ! grep -Fq -- ` + shSingleQuote(pub.Type+" "+pub.Blob) + ` "$f" 2>/dev/null; then ` +
			`cp "$f" "$f.ssh-link-bak" 2>/dev/null || true; ` +
			`printf '%s\n' ` + shSingleQuote(pub.Line) + ` >> "$f"; ` +
			`added=true; ` +
			`fi; ` +
			`chmod 600 "$f"; ` +
			`tp=false; adm=false; ` +
			`if [ "$(id -u)" = 0 ] || sudo -n true >/dev/null 2>&1; then adm=true; fi; ` +
			`if grep -q '^# ssh-link temp-password:' /etc/ssh/sshd_config 2>/dev/null; then tp=true; fi; ` +
			`u=$(id -un 2>/dev/null || whoami); h=$(hostname 2>/dev/null || uname -n); ` +
			`printf 'SSH-LINK-RESULT:{"User":"%s","Computer":"%s","File":"%s","Admin":%s,"Added":%s,"TempPassword":%s}\n' "$u" "$h" "$f" "$adm" "$added" "$tp"`
		return "sh -c " + shSingleQuote(script)
	}
	return encodedCommand(remoteScript(pub))
}

func remoteRevokeCommand(targetOS string, pub *PublicKey) string {
	if targetOS == "linux" || targetOS == "macos" {
		script := `set -e; ` +
			`f="$HOME/.ssh/authorized_keys"; ` +
			`if [ -f "$f" ]; then ` +
			`tmp="$f.ssh-link.tmp"; ` +
			`grep -Fv -- ` + shSingleQuote(pub.Type+" "+pub.Blob) + ` "$f" > "$tmp" 2>/dev/null || : > "$tmp"; ` +
			`chmod 600 "$tmp"; mv "$tmp" "$f"; ` +
			`fi; ` +
			`printf 'SSH-LINK-RESULT:{"Removed":1}\n'`
		return "sh -c " + shSingleQuote(script)
	}
	return encodedCommand(revokeScript(pub))
}

func remoteSafeRevokeCommand(targetOS string, pub *PublicKey) string {
	if targetOS == "linux" || targetOS == "macos" {
		ktype := shSingleQuote(strings.ReplaceAll(pub.Type, `\`, `\\`))
		kblob := shSingleQuote(strings.ReplaceAll(pub.Blob, `\`, `\\`))
		countProg := `function is_type(t){return t=="ssh-ed25519"||t=="ssh-rsa"||t=="ssh-dss"||t=="ecdsa-sha2-nistp256"||t=="ecdsa-sha2-nistp384"||t=="ecdsa-sha2-nistp521"||t=="sk-ssh-ed25519@openssh.com"||t=="sk-ecdsa-sha2-nistp256@openssh.com"}` +
			`function is_blob(b){return b~/^[A-Za-z0-9+\/]+=?=?$/}` +
			`BEGIN{removed=0;rem=0}` +
			`{line=$0;sub(/\r$/,"",line);trimmed=line;sub(/^[ \t]+/,"",trimmed);` +
			`if(trimmed==""||substr(trimmed,1,1)=="#")next;` +
			`n=split(trimmed,w," ");hit=0;` +
			`for(i=1;i<n;i++){if(w[i]==ktype&&w[i+1]==kblob){hit=1;break}}` +
			`if(hit){removed++;next}` +
			`if(n>=2&&is_type(w[1])&&is_blob(w[2])){rem++;next}` +
			`q=0;esc=0;s2="";` +
			`for(i=1;i<=length(trimmed);i++){ch=substr(trimmed,i,1);if(esc){esc=0;continue}if(q&&ch=="\\"){esc=1;continue}if(ch=="\""){q=!q;s2=s2 "Q";continue}if(!q)s2=s2 ch}` +
			`n2=split(s2,w2," ");if(!q&&n2>=3&&is_type(w2[2])&&is_blob(w2[3]))rem++}` +
			`END{printf "%d %d\n",removed,rem}`
		sshdProg := `BEGIN{pa="";has_am=0;am_ok=1;done=0}` +
			`{if(done)next;line=$0;sub(/\r$/,"",line);sub(/#.*$/,"",line);` +
			`n=split(line,u," ");if(n==0)next;kw=tolower(u[1]);` +
			`if(kw=="match"){done=1;next}if(n<2)next;` +
			`if(pa==""&&kw=="passwordauthentication"){pa=tolower(u[2])}` +
			`else if(!has_am&&kw=="authenticationmethods"){has_am=1;am_ok=0;` +
			`for(i=2;i<=n;i++){alt=tolower(u[i]);if(alt=="any"){am_ok=1;break}` +
			`k=split(alt,m,",");ok=(k>0);` +
			`for(j=1;j<=k;j++){if(m[j]!="password"&&index(m[j],"keyboard-interactive")!=1){ok=0;break}}` +
			`if(ok){am_ok=1;break}}}}` +
			`END{if(pa=="")pa="yes";if(pa=="yes"&&am_ok)print "1";else print "0"}`
		filterProg := `{raw=$0;line=raw;sub(/\r$/,"",line);trimmed=line;sub(/^[ \t]+/,"",trimmed);` +
			`if(trimmed!=""&&substr(trimmed,1,1)!="#"){n=split(trimmed,w," ");hit=0;` +
			`for(i=1;i<n;i++){if(w[i]==ktype&&w[i+1]==kblob){hit=1;break}}` +
			`if(hit)next}print raw}`
		script := `set -e; ` +
			`f="$HOME/.ssh/authorized_keys"; ` +
			`if [ ! -f "$f" ]; then printf 'SSH-LINK-RESULT:{"Removed":0}\n'; exit 0; fi; ` +
			`counts=$(awk -v ktype=` + ktype + ` -v kblob=` + kblob + ` ` + shSingleQuote(countProg) + ` "$f"); ` +
			`removed=${counts%% *}; rem=${counts#* }; ` +
			`if [ "$removed" = 0 ]; then printf 'SSH-LINK-RESULT:{"Removed":0}\n'; exit 0; fi; ` +
			`if [ "$rem" = 0 ]; then ` +
			`c=/etc/ssh/sshd_config; ` +
			`run_root() { if [ "$(id -u)" = 0 ]; then "$@"; elif sudo -n true >/dev/null 2>&1; then sudo -n "$@"; else return 1; fi; }; ` +
			`pw_ok=$( (if [ -r "$c" ]; then cat "$c"; else run_root cat "$c" 2>/dev/null || true; fi) | awk ` + shSingleQuote(sshdProg) + ` ); ` +
			`if [ "$pw_ok" != 1 ]; then printf 'SSH-LINK-RESULT:{"Removed":0,"Blocked":"NO_AUTHORIZED_KEYS"}\n'; exit 0; fi; ` +
			`fi; ` +
			`umask 077; tmp="$f.ssh-link.tmp"; ` +
			`awk -v ktype=` + ktype + ` -v kblob=` + kblob + ` ` + shSingleQuote(filterProg) + ` "$f" > "$tmp"; ` +
			`chmod 600 "$tmp"; mv "$tmp" "$f"; ` +
			`printf 'SSH-LINK-RESULT:{"Removed":%s}\n' "$removed"`
		return "sh -c " + shSingleQuote(script)
	}
	return encodedCommand(safeRevokeScript(pub))
}

func remoteRestorePasswordCommand(targetOS string) string {
	if targetOS == "linux" || targetOS == "macos" {
		script := `set -e; ` +
			`c=/etc/ssh/sshd_config; r=false; ` +
			`run_root() { if [ "$(id -u)" = 0 ]; then "$@"; elif sudo -n true >/dev/null 2>&1; then sudo -n "$@"; else return 1; fi; }; ` +
			`if grep -q '^# ssh-link temp-password:' "$c" 2>/dev/null; then ` +
			`run_root sh -c 'c=/etc/ssh/sshd_config; tmp="$c.ssh-link.tmp"; ` +
			`sed "/^# ssh-link temp-password: auto$/,/^# ssh-link temp-password-end$/d;/^# ssh-link temp-password:/d;s/^# ssh-link temp-disabled: //" "$c" > "$tmp" && mv "$tmp" "$c"; ` +
			`(systemctl restart ssh 2>/dev/null || systemctl restart sshd 2>/dev/null || service ssh restart 2>/dev/null || service sshd restart 2>/dev/null || true)' && r=true || true; ` +
			`fi; ` +
			`printf 'SSH-LINK-RESULT:{"Restored":%s}\n' "$r"`
		return "sh -c " + shSingleQuote(script)
	}
	return encodedCommand(restorePasswordScript)
}

type askpassSSHRun struct {
	result Result
	served bool
	err    error
}

func (e *Engine) runAskpassSSH(ctx context.Context, ip string, port int, user, knownHostsPath, password, remoteCmd string) askpassSSHRun {
	sshExe, err := findTool("ssh")
	if err != nil {
		return askpassSSHRun{err: err}
	}
	selfExe, err := os.Executable()
	if err != nil {
		return askpassSSHRun{err: err}
	}
	srv, err := startAskpassServer(password)
	if err != nil {
		return askpassSSHRun{err: err}
	}
	defer srv.Close()

	known := quotePath(knownHostsPath)
	args := []string{
		"-F", "none",
		"-o", "UserKnownHostsFile=" + known,
		"-o", "GlobalKnownHostsFile=" + known,
		"-o", "StrictHostKeyChecking=yes",
		"-o", "UpdateHostKeys=no",
		"-o", "BatchMode=no",
		"-o", "NumberOfPasswordPrompts=1",
		"-o", "PreferredAuthentications=keyboard-interactive,password",
		"-o", "PubkeyAuthentication=no",
		"-o", "IdentitiesOnly=yes",
		"-o", "ForwardAgent=no",
		"-o", "ClearAllForwardings=yes",
		"-o", "PermitLocalCommand=no",
		"-o", "ControlMaster=no",
		"-o", "ControlPath=none",
		"-o", "ProxyCommand=none",
		"-o", "ProxyJump=none",
		"-o", "ConnectTimeout=8",
		"-p", strconv.Itoa(port),
		"-l", user,
		dialHost(ip),
		remoteCmd,
	}
	env := map[string]string{
		"SSH_ASKPASS":         selfExe,
		"SSH_ASKPASS_REQUIRE": "force",
		"DISPLAY":             "127.0.0.1:0",
		AskpassURLEnv:         srv.URL(),
		AskpassTokenEnv:       srv.Token(),
	}
	res, runErr := e.runner.RunContext(ctx, sshExe, args, 45*time.Second, env)
	served := srv.Served()
	srv.Close()
	return askpassSSHRun{result: res, served: served, err: runErr}
}

var loginRejected = regexp.MustCompile("(?im)^(?:[^\\r\\n]+@[^\\r\\n]+: )?Permission denied \\([a-z0-9@.,_-]+\\)\\.?\\s*$")

func reportUnconfirmedInstall(r *Report, t *Target, run askpassSSHRun) {
	stderr := run.result.Stderr
	retry := "all"
	switch {
	case !run.served && hostKeyFailure.MatchString(stderr):
		r.Add("主机校验", "FAIL", "对方电脑的身份指纹与本机记录不一致，请先核对新指纹。", "")
	case !run.served && networkFailure.MatchString(stderr):
		r.Add("TCP", "FAIL", fmt.Sprintf("连不上 %s:%d（密码未发送）。", t.Ip, t.Port), "")
		retry = "bootstrap"
	case run.served && run.result.ExitCode == 255 && loginRejected.MatchString(stderr):
		r.Add("密码认证", "FAIL", "密码不对，或者账号不存在。", "")
		retry = "password"
	case run.served:
		r.Add("公钥放置", "FAIL", "未收到对方电脑的安装确认，无法确认公钥是否已授权、临时密码登录是否已关闭。", "请在对方电脑检查授权公钥和密码登录设置，再重新连接。")
	case run.err != nil:
		r.Add("密码认证", "FAIL", run.err.Error(), "")
	default:
		r.Add("密码认证", "FAIL", "无法完成登录，密码未发送。", "请检查对方电脑的 SSH 登录设置。")
	}
	r.Meta.Set("retry", retry)
}

func installFailure(run askpassSSHRun, outcome remoteOutcome) string {
	if run.err != nil {
		return run.err.Error()
	}
	if outcome.hasError || run.result.ExitCode != 0 {
		return cmp.Or(outcome.errText, run.result.Stderr, "写入远端公钥或权限失败。")
	}
	return ""
}

func rollbackNeedForOutcome(outcome remoteOutcome) (needRevoke bool, needRestorePw bool) {
	needRevoke = outcome.result == nil || truthy(outcome.result, "Added")
	needRestorePw = outcome.result == nil || (truthy(outcome.result, "TempPassword") && truthy(outcome.result, "Admin"))
	return needRevoke, needRestorePw
}

func (e *Engine) rollbackRemoteBestEffort(ip string, port int, user, targetOS, knownHostsPath, password string, pub *PublicKey, needRevoke, needRestorePw bool) bool {
	allOK := true
	if needRevoke && pub != nil {
		revokeCtx, cancelRevoke := context.WithTimeout(context.Background(), 10*time.Second)
		run := e.runAskpassSSH(revokeCtx, ip, port, user, knownHostsPath, password, remoteRevokeCommand(targetOS, pub))
		cancelRevoke()
		out, parseErr := remoteResult(run.result.Stdout)
		if run.err != nil || run.result.ExitCode != 0 || parseErr != nil || out.result == nil {
			allOK = false
		}
	}
	if needRestorePw {
		restoreCtx, cancelRestore := context.WithTimeout(context.Background(), 10*time.Second)
		run := e.runAskpassSSH(restoreCtx, ip, port, user, knownHostsPath, password, remoteRestorePasswordCommand(targetOS))
		cancelRestore()
		out, parseErr := remoteResult(run.result.Stdout)
		if run.err != nil || run.result.ExitCode != 0 || parseErr != nil || out.result == nil {
			allOK = false
		}
	}
	return allOK
}

func recordRollbackOutcome(r *Report, ok bool, okDetail, warnDetail string) {
	if ok {
		r.Add("回滚", "PASS", okDetail, "")
	} else {
		r.Add("回滚", "WARN", warnDetail, "")
	}
	r.Meta.Set("retry", "all")
	r.Meta.Set("rolledBack", ok)
}

func webDialOptions(t *Target) []string {
	dial := dialHost(t.Ip)
	if dial == t.Ip {
		return nil
	}
	return []string{"-o", "HostName=" + dial, "-o", "HostKeyAlias=" + t.HostID(),
		"-o", "GlobalKnownHostsFile=none", "-o", "IdentityAgent=none"}
}

func (e *Engine) strictArgsForWeb(t *Target, key string) []string {
	return slices.Concat(webDialOptions(t), e.strictArgs(t.Alias, key, 5))
}

func (e *Engine) webVerifyPublicKey(ctx context.Context, t *Target, key string) error {
	r := e.Report
	if err := e.verifyAlias(ctx, t); err != nil {
		r.Add("ssh -G", "FAIL", err.Error(), "")
		return err
	}
	args := e.strictArgsForWeb(t, key)
	who, err := e.sshContext(ctx, with(args, "whoami"), 20*time.Second)
	if err != nil {
		r.Add("公钥认证", "FAIL", err.Error(), "")
		return err
	}
	if who.ExitCode != 0 {
		r.Add("公钥认证", "FAIL", cmp.Or(who.Stderr, fmt.Sprintf("公钥免密登录失败（退出码 %d）", who.ExitCode)), "")
		return fmt.Errorf("pubkey auth failed: %d", who.ExitCode)
	}
	r.Add("公钥认证", "PASS", "publickey", "")

	userOK := whoamiMatchesUser(who.Stdout, t.User)
	r.Add("whoami", passFail(userOK), who.Stdout, unless(userOK, "登录账号与预期的 "+t.User+" 不一致。"))
	if !userOK {
		return fmt.Errorf("whoami mismatch: %s", who.Stdout)
	}

	machine, err := e.sshContext(ctx, with(args, "hostname"), 20*time.Second)
	if err != nil {
		r.Add("hostname", "FAIL", err.Error(), "")
		return err
	}
	if machine.ExitCode != 0 {
		r.Add("hostname", "FAIL", outputOf(machine), "")
		return fmt.Errorf("hostname failed: %d", machine.ExitCode)
	}
	if t.Computer == "" {
		t.Computer = machine.Stdout
	}
	r.Add("hostname", "PASS", machine.Stdout, "")
	return nil
}

func (e *Engine) webCloseTempPassword(ctx context.Context, t *Target, targetOS, key string, remote map[string]any) (bool, bool) {
	r := e.Report
	const stage = "恢复密码登录"
	if !truthy(remote, "TempPassword") {
		r.Add(stage, "PASS", "对方原有登录策略已保持不变", "")
		return true, false
	}
	if !truthy(remote, "Admin") {
		r.Add(stage, "WARN", "目标账号不是管理员，未能自动关闭临时密码登录。", "")
		return false, false
	}
	args := e.strictArgsForWeb(t, key)
	restore, err := e.sshContext(ctx, with(args, remoteRestorePasswordCommand(targetOS)), 30*time.Second)
	if err != nil {
		r.Add(stage, "WARN", err.Error(), "")
		return false, false
	}
	outcome, _ := remoteResult(restore.Stdout)
	if restore.ExitCode != 0 || outcome.result == nil {
		r.Add(stage, "WARN", cmp.Or(restore.Stderr, fmt.Sprintf("恢复密码登录脚本退出码 %d", restore.ExitCode)), "")
		return false, false
	}
	if !truthy(outcome.result, "Restored") {
		r.Add(stage, "WARN", "未能确认远端临时密码登录已关闭。", "")
		return false, false
	}
	for range 8 {
		select {
		case <-ctx.Done():
			return false, false
		case <-time.After(1500 * time.Millisecond):
		}
		probeArgs := []string{
			"-F", e.paths.Config(),
			"-o", "UserKnownHostsFile=" + quotePath(e.paths.KnownHosts()),
			"-v",
			"-o", "BatchMode=yes",
			"-o", "StrictHostKeyChecking=yes",
			"-o", "PreferredAuthentications=none",
			"-o", "ConnectTimeout=5",
		}
		probeArgs = append(probeArgs, webDialOptions(t)...)
		probeArgs = append(probeArgs, t.Alias, "exit")
		probe, err := e.sshContext(ctx, probeArgs, 15*time.Second)
		if err != nil {
			continue
		}
		methods, ok := authMethodsFrom(probe.Stderr)
		if !ok || supportsPassword(methods) {
			continue
		}
		who, err := e.sshContext(ctx, with(args, "whoami"), 15*time.Second)
		if err == nil && who.ExitCode == 0 && whoamiMatchesUser(who.Stdout, t.User) {
			r.Add(stage, "PASS", "sshd 已重启", "")
			return true, true
		}
	}
	r.Add(stage, "WARN", "恢复后未通过验证。请在对方电脑上确认临时密码登录已关闭，并核对登录账号。", "")
	return false, false
}

type PairLinkParams struct {
	IP          string
	Port        int
	User        string
	Alias       string
	OS          string
	Fingerprint string
	Password    string
}

func (p *PairLinkParams) CleanBody() map[string]any {
	clean := map[string]any{
		"ip":       p.IP,
		"port":     p.Port,
		"user":     p.User,
		"alias":    p.Alias,
		"os":       p.OS,
		"password": p.Password,
	}
	if p.Fingerprint != "" {
		clean["fingerprint"] = p.Fingerprint
	}
	return clean
}

func validPairHostSyntax(ip string) bool {
	if ip == "" || strings.HasPrefix(ip, "-") || !utf8.ValidString(ip) || ExceedsUTF16Units(ip, 255) {
		return false
	}
	for _, r := range ip {
		if r <= 0x20 || r == 0x7f {
			return false
		}
	}
	return true
}

func ValidatePairLinkEnvelope(body map[string]any) (*PairLinkParams, *WebResponse) {
	if body == nil {
		res := WebInvalid("request", "请求字段不正确。")
		return nil, &res
	}
	allowedKeys := []string{"ip", "port", "user", "alias", "os", "fingerprint", "password"}
	for k := range body {
		if !slices.Contains(allowedKeys, k) {
			res := WebInvalid(k, "这个操作不接受该字段。")
			return nil, &res
		}
	}
	ipVal, ok := body["ip"].(string)
	if !ok || !validPairHostSyntax(ipVal) {
		res := WebInvalid("ip", "请输入有效的对方电脑地址。")
		return nil, &res
	}
	portVal, hasPort := body["port"]
	if !hasPort {
		res := WebInvalid("port", "端口范围 1–65535。")
		return nil, &res
	}
	portNum, ok := ParseBodyPort(portVal)
	if !ok {
		res := WebInvalid("port", "端口范围 1–65535。")
		return nil, &res
	}
	userVal, ok := body["user"].(string)
	if !ok || !ValidPairUser(userVal) {
		res := WebInvalid("user", "目标用户名包含不支持字符。")
		return nil, &res
	}
	aliasVal, ok := body["alias"].(string)
	if !ok {
		res := WebInvalid("alias", "连接名不能为空。")
		return nil, &res
	}
	if problem := ValidPairAlias(aliasVal); problem != "" {
		res := WebInvalid("alias", problem)
		return nil, &res
	}
	osVal, ok := body["os"].(string)
	if !ok || !ValidPairOS(osVal) {
		res := WebInvalid("os", "不支持的系统类型。")
		return nil, &res
	}
	pwVal, ok := body["password"].(string)
	if !ok || !ValidPairPassword(pwVal) {
		res := WebInvalid("password", "请输入对方电脑的登录密码。")
		return nil, &res
	}
	fpVal := ""
	if rawFP, hasFP := body["fingerprint"]; hasFP && rawFP != nil {
		s, isStr := rawFP.(string)
		if !isStr || (s != "" && !ValidPairFingerprint(s)) {
			res := WebInvalid("fingerprint", "指纹格式应为 SHA256: 加 43 个字符。")
			return nil, &res
		}
		fpVal = s
	}
	return &PairLinkParams{
		IP:          ipVal,
		Port:        portNum,
		User:        userVal,
		Alias:       aliasVal,
		OS:          osVal,
		Fingerprint: fpVal,
		Password:    pwVal,
	}, nil
}

func parsePairLinkBody(body map[string]any) (*PairLinkParams, *WebResponse) {
	params, errResp := ValidatePairLinkEnvelope(body)
	if errResp != nil {
		return nil, errResp
	}
	if badIP := validatePairTargetIP(params.IP); badIP != nil {
		return nil, badIP
	}
	return params, nil
}

func cancelledPairReport(action string) WebResponse {
	r := NewReport()
	r.Role = "connect"
	r.Action = action
	r.Executed = false
	r.Add("取消", "FAIL", "已取消本次配对。", "")
	r.Meta.Set("cancelled", true)
	return WebJSON(200, r)
}

func WebPairLink(body map[string]any) WebResponse {
	params, errResp := parsePairLinkBody(body)
	if errResp != nil {
		return *errResp
	}
	ip := params.IP
	port := params.Port
	user := params.User
	alias := params.Alias
	targetOS := params.OS
	fingerprint := params.Fingerprint
	password := params.Password

	paths := CurrentPaths()
	return withActivePairLock(paths, func(ctx context.Context) WebResponse {
		e := New(paths)
		cfgBefore, err := e.configText()
		if err != nil {
			return WebError(500, "INTERNAL", "本机服务暂时无法处理此请求。", nil)
		}
		if aliasTaken(cfgBefore, alias, "", e.where()) {
			return WebInvalid("alias", "名字「"+alias+"」已被占用，换一个。")
		}
		keyPath := e.paths.DefaultKey()
		if err := checkKeyPair(keyPath); err != nil {
			return WebError(500, "INTERNAL", scrubSecret(err.Error(), password), nil)
		}

		r := e.Report
		r.Role = "connect"
		r.Action = "link"
		r.Executed = true
		finish := func() WebResponse {
			scrubReportSecret(r, password)
			return WebJSON(200, r)
		}

		reach := tcpContext(ctx, ip, port, tcpTimeout)
		if ctx.Err() != nil {
			return cancelledPairReport("link")
		}
		if !reach.ok {
			r.Add("TCP", "FAIL", fmt.Sprintf("连不上 %s:%d（密码未发送）。", ip, port), "")
			r.Meta.Set("retry", "bootstrap")
			return finish()
		}
		r.Add("TCP", "PASS", fmt.Sprintf("%s:%d 已连通", ip, port), "")

		pub, err := e.ensureKey(keyPath)
		if err != nil {
			r.Add("专用密钥", "FAIL", err.Error(), "")
			r.Meta.Set("retry", "all")
			return finish()
		}

		t := newTarget(alias, ip, port, user)
		keys, err := e.scanHostKeysContext(ctx, t)
		if ctx.Err() != nil {
			return cancelledPairReport("link")
		}
		if err != nil {
			r.Add("主机指纹", "FAIL", "无法读取对方电脑的 SSH 主机指纹："+err.Error(), "")
			r.Meta.Set("retry", "bootstrap")
			return finish()
		}
		if fingerprint != "" {
			var matched []HostKey
			for _, k := range keys {
				if k.Fingerprint == fingerprint {
					matched = append(matched, k)
				}
			}
			if len(matched) == 0 {
				r.Add("主机指纹", "FAIL", fmt.Sprintf("对方现在的指纹是 %s，与探测到的 %s 不一致（密码未发送）。", fingerprints(keys), fingerprint), "")
				r.Meta.Set("retry", "all")
				return finish()
			}
			t.HostKeys = matched
		} else {
			t.HostKeys = keys
		}

		if _, err := knownHostsWith(ctx, e.runner, e.paths.KnownHosts(), t.HostID(), t.HostKeys, t.HostKeys); err != nil {
			if ctx.Err() != nil {
				return cancelledPairReport("link")
			}
			r.Add("主机指纹", "FAIL", err.Error(), "")
			r.Meta.Set("retry", "all")
			return finish()
		}

		tempKnown, err := writeTempKnownHosts(t.Ip, t.Port, t.HostKeys)
		if err != nil {
			return WebError(500, "INTERNAL", "本机服务暂时无法处理此请求。", nil)
		}
		defer os.Remove(tempKnown)

		offered, authOK := e.probeAuthMethodsContext(ctx, t.Ip, t.Port, t.User, quotePath(tempKnown))
		if ctx.Err() != nil {
			return cancelledPairReport("link")
		}
		if authOK && !supportsPassword(offered) {
			r.Add("密码认证", "FAIL", fmt.Sprintf("对方电脑当前关闭了密码登录（仅允许：%s），请先在对方电脑运行引导命令。", offered), "")
			r.Meta.Set("retry", "bootstrap")
			return finish()
		}

		sshRun := e.runAskpassSSH(ctx, t.Ip, t.Port, t.User, tempKnown, password, remoteInstallCommand(targetOS, pub))
		outcome, parseErr := remoteResult(sshRun.result.Stdout)
		needRevoke, needRestorePw := rollbackNeedForOutcome(outcome)
		if ctx.Err() != nil {
			if outcome.result != nil || outcome.hasError {
				e.rollbackRemoteBestEffort(t.Ip, t.Port, t.User, targetOS, tempKnown, password, pub, needRevoke, needRestorePw)
			}
			return cancelledPairReport("link")
		}
		if !outcome.hasError && (parseErr != nil || outcome.result == nil) {
			reportUnconfirmedInstall(r, t, sshRun)
			return finish()
		}
		if detail := installFailure(sshRun, outcome); detail != "" {
			r.Add("公钥放置", "FAIL", detail, "")
			rbOK := e.rollbackRemoteBestEffort(t.Ip, t.Port, t.User, targetOS, tempKnown, password, pub, needRevoke, needRestorePw)
			recordRollbackOutcome(r, rbOK, "已恢复对方电脑上的设置。", "未能完整回滚对方电脑上的设置，请在对方电脑检查授权公钥与 sshd_config。")
			return finish()
		}

		remote := outcome.result
		if c, ok := remote["Computer"].(string); ok {
			t.Computer = c
		}
		r.Add("公钥放置", "PASS", "已写入公钥并修复权限", "")

		knownText, err := knownHostsWith(ctx, e.runner, e.paths.KnownHosts(), t.HostID(), t.HostKeys, t.HostKeys)
		if err != nil {
			if ctx.Err() != nil {
				e.rollbackRemoteBestEffort(t.Ip, t.Port, t.User, targetOS, tempKnown, password, pub, needRevoke, needRestorePw)
				return cancelledPairReport("link")
			}
			rbOK := e.rollbackRemoteBestEffort(t.Ip, t.Port, t.User, targetOS, tempKnown, password, pub, needRevoke, needRestorePw)
			r.Add("本机配置", "FAIL", err.Error(), "")
			recordRollbackOutcome(r, rbOK, "已恢复对方 sshd_config 并重启 sshd。", "未能完整回滚对方电脑上的设置，请在对方电脑检查授权公钥与 sshd_config。")
			return finish()
		}
		cfgCurrent, err := e.configText()
		if err != nil {
			rbOK := e.rollbackRemoteBestEffort(t.Ip, t.Port, t.User, targetOS, tempKnown, password, pub, needRevoke, needRestorePw)
			r.Add("本机配置", "FAIL", err.Error(), "")
			recordRollbackOutcome(r, rbOK, "已恢复对方 sshd_config 并重启 sshd。", "未能完整回滚对方电脑上的设置，请在对方电脑检查授权公钥与 sshd_config。")
			return finish()
		}
		if aliasTaken(cfgCurrent, t.Alias, "", e.where()) {
			rbOK := e.rollbackRemoteBestEffort(t.Ip, t.Port, t.User, targetOS, tempKnown, password, pub, needRevoke, needRestorePw)
			r.Add("本机配置", "FAIL", "名字「"+t.Alias+"」已被占用，换一个。", "")
			recordRollbackOutcome(r, rbOK, "已恢复对方 sshd_config 并重启 sshd。", "未能完整回滚对方电脑上的设置，请在对方电脑检查授权公钥与 sshd_config。")
			return finish()
		}
		updatedCfg, err := clientConfigWithOS(cfgCurrent, t, keyPath, targetOS)
		if err != nil {
			rbOK := e.rollbackRemoteBestEffort(t.Ip, t.Port, t.User, targetOS, tempKnown, password, pub, needRevoke, needRestorePw)
			r.Add("本机配置", "FAIL", err.Error(), "")
			recordRollbackOutcome(r, rbOK, "已恢复对方 sshd_config 并重启 sshd。", "未能完整回滚对方电脑上的设置，请在对方电脑检查授权公钥与 sshd_config。")
			return finish()
		}

		if err := e.change("账号密码一键打通", "配对「"+t.Alias+"」", []string{e.paths.KnownHosts(), e.paths.Config()}, func() error {
			if err := e.writeKnownHosts(knownText); err != nil {
				return err
			}
			return e.writeClientConfig(updatedCfg, t)
		}); err != nil {
			rbOK := e.rollbackRemoteBestEffort(t.Ip, t.Port, t.User, targetOS, tempKnown, password, pub, needRevoke, needRestorePw)
			r.Add("本机配置", "FAIL", err.Error(), "")
			recordRollbackOutcome(r, rbOK, "已恢复本机与对方电脑的设置。", "已回退本机配置，但未能完整回滚对方电脑上的设置。")
			return finish()
		}

		if err := e.webVerifyPublicKey(ctx, t, keyPath); err != nil {
			e.rollback(false)
			forgetLastTest(e.paths, t.Alias)
			rbOK := e.rollbackRemoteBestEffort(t.Ip, t.Port, t.User, targetOS, tempKnown, password, pub, needRevoke, needRestorePw)
			if ctx.Err() != nil {
				return cancelledPairReport("link")
			}
			recordRollbackOutcome(r, rbOK, "已恢复本机与对方电脑的设置。", "已回退本机配置，但未能完整回滚对方电脑上的设置。")
			return finish()
		}

		pwRestored, sshdRestarted := e.webCloseTempPassword(ctx, t, targetOS, keyPath, remote)
		if ctx.Err() != nil {
			e.rollback(false)
			forgetLastTest(e.paths, t.Alias)
			e.rollbackRemoteBestEffort(t.Ip, t.Port, t.User, targetOS, tempKnown, password, pub, needRevoke, needRestorePw)
			return cancelledPairReport("link")
		}
		scrubReportSecret(r, password)
		recordLastTest(e.paths, t.Alias, r)

		clipAck := WriteFinalClipboard("ssh "+t.Alias, "final", FinalClipboardFormats)
		r.Meta.Set("alias", t.Alias)
		if t.Computer != "" {
			r.Meta.Set("remoteHost", t.Computer)
		}
		r.Meta.Set("passwordLoginRestored", pwRestored)
		r.Meta.Set("sshdRestarted", sshdRestarted)
		if clipAck.OK {
			r.Meta.Set("clipboard", "written")
		} else {
			r.Meta.Set("clipboard", clipAck.Reason)
			if clipAck.Process != "" {
				r.Meta.Set("clipboardProcess", clipAck.Process)
			}
			if clipAck.Message != "" {
				r.Meta.Set("clipboardMessage", clipAck.Message)
			}
		}
		return finish()
	})
}

func WebRepairHost(alias, password string) WebResponse {
	if !ValidPairPassword(password) {
		return WebInvalid("password", "请输入对方电脑的登录密码。")
	}
	paths := CurrentPaths()
	return withActivePairLock(paths, func(ctx context.Context) WebResponse {
		e := New(paths)
		entry, err := e.resolveHost(alias)
		if err != nil {
			return webUsageOrInternal(err)
		}
		if !entry.Managed {
			return WebError(409, "NOT_MANAGED", "先交给本程序管理。", nil)
		}
		if deref(entry.User) == "" {
			return WebInvalid("user", "「"+entry.Alias+"」没有写账号（User），无法重新配对。")
		}
		known, err := e.knownHostsText()
		if err != nil {
			return WebError(500, "INTERNAL", "本机服务暂时无法处理此请求。", nil)
		}
		trusted := trustedKeys(known, entry.HostID())
		if len(trusted) == 0 {
			return WebInvalid("fingerprint", "~/.ssh/known_hosts 里没有 "+entry.HostID()+" 的主机指纹，请先核对并信任指纹。")
		}
		keyPath := e.identityOf(entry)
		if err := checkKeyPairLoose(keyPath); err != nil {
			return WebError(500, "INTERNAL", scrubSecret(err.Error(), password), nil)
		}

		r := e.Report
		r.Role = "connect"
		r.Action = "repair"
		r.Executed = true
		finish := func() WebResponse {
			scrubReportSecret(r, password)
			return WebJSON(200, r)
		}

		reach := tcpContext(ctx, entry.IP, entry.Port, tcpTimeout)
		if ctx.Err() != nil {
			return cancelledPairReport("repair")
		}
		if !reach.ok {
			r.Add("TCP", "FAIL", fmt.Sprintf("连不上 %s:%d（密码未发送）。", entry.IP, entry.Port), "")
			r.Meta.Set("retry", "bootstrap")
			return finish()
		}
		r.Add("TCP", "PASS", fmt.Sprintf("%s:%d 已连通", entry.IP, entry.Port), "")

		pub, err := e.ensureKey(keyPath)
		if err != nil {
			r.Add("专用密钥", "FAIL", err.Error(), "")
			r.Meta.Set("retry", "all")
			return finish()
		}

		tempKnown, err := writeTempKnownHosts(entry.IP, entry.Port, trusted)
		if err != nil {
			return WebError(500, "INTERNAL", "本机服务暂时无法处理此请求。", nil)
		}
		defer os.Remove(tempKnown)

		targetOS := "windows"
		if entry.OS != nil && *entry.OS != "" {
			targetOS = *entry.OS
		}
		t := targetOf(entry)
		t.HostKeys = trusted

		sshRun := e.runAskpassSSH(ctx, t.Ip, t.Port, t.User, tempKnown, password, remoteInstallCommand(targetOS, pub))
		outcome, parseErr := remoteResult(sshRun.result.Stdout)
		needRevoke, needRestorePw := rollbackNeedForOutcome(outcome)
		if ctx.Err() != nil {
			if outcome.result != nil || outcome.hasError {
				e.rollbackRemoteBestEffort(t.Ip, t.Port, t.User, targetOS, tempKnown, password, pub, needRevoke, needRestorePw)
			}
			return cancelledPairReport("repair")
		}
		if !outcome.hasError && (parseErr != nil || outcome.result == nil) {
			reportUnconfirmedInstall(r, t, sshRun)
			return finish()
		}
		if detail := installFailure(sshRun, outcome); detail != "" {
			r.Add("公钥放置", "FAIL", detail, "")
			r.Meta.Set("retry", "all")
			return finish()
		}

		remote := outcome.result
		if c, ok := remote["Computer"].(string); ok {
			t.Computer = c
		}
		r.Add("公钥放置", "PASS", "已重新放入公钥并修复权限", "")

		if err := e.webVerifyPublicKey(ctx, t, keyPath); err != nil {
			if ctx.Err() != nil {
				return cancelledPairReport("repair")
			}
			scrubReportSecret(r, password)
			recordLastTest(e.paths, entry.Alias, r)
			r.Meta.Set("retry", "all")
			return finish()
		}

		pwRestored, sshdRestarted := e.webCloseTempPassword(ctx, t, targetOS, keyPath, remote)
		if ctx.Err() != nil {
			e.rollbackRemoteBestEffort(t.Ip, t.Port, t.User, targetOS, tempKnown, password, pub, needRevoke, needRestorePw)
			return cancelledPairReport("repair")
		}
		scrubReportSecret(r, password)
		recordLastTest(e.paths, entry.Alias, r)
		r.Meta.Set("alias", entry.Alias)
		r.Meta.Set("passwordLoginRestored", pwRestored)
		r.Meta.Set("sshdRestarted", sshdRestarted)
		return finish()
	})
}
