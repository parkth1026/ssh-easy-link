package engine

// Initiator-side management of saved connections (new in 3.0): list / quick check / full test by alias, and the
// plan-then-apply edits rename, edit, retrust, repair, remove, adopt, plus the backup list. Every edit works in place
// on ~/.ssh/config and never touches a hand-written Host unless it was adopted first.

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

var (
	why = map[string]string{
		"unreachable":     "连不上：可能关机或换了 IP",
		"auth_failed":     "对方不认钥匙了",
		"hostkey_changed": "对方电脑的身份变了（可能重装过系统）",
	}
	hostKeyFailure  = regexp.MustCompile(`(?i)REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed|host key is known for|host key for .* has changed`)
	authFailure     = regexp.MustCompile(`(?i)Permission denied|Too many authentication failures|no more authentication methods`)
	networkFailure  = regexp.MustCompile(`(?i)timed out|超时|Connection refused|Connection reset|No route|unreachable|Could not resolve|closed by remote`)
	fingerprintForm = regexp.MustCompile(`^SHA256:[A-Za-z0-9+/]{43}$`)
	homePrefix      = regexp.MustCompile(`^~([\\/]|$)`)
)

var lastTestsMu sync.Mutex

func loadLastTests(p Paths) map[string]*LastTest {
	lastTestsMu.Lock()
	defer lastTestsMu.Unlock()
	return loadTests(p)
}

func recordLastTest(p Paths, alias string, r *Report) {
	lastTestsMu.Lock()
	defer lastTestsMu.Unlock()
	recordTest(p, alias, r)
}

func moveLastTest(p Paths, from, to string) {
	lastTestsMu.Lock()
	defer lastTestsMu.Unlock()
	moveTest(p, from, to)
}

func forgetLastTest(p Paths, alias string) {
	lastTestsMu.Lock()
	defer lastTestsMu.Unlock()
	forgetTest(p, alias)
}

// HostsPayload is what `connect list` prints (and the web API returns).
type HostsPayload struct {
	Hosts   []PublicHost `json:"hosts"`
	Results any          `json:"results,omitempty"` // []CheckResult; present (even empty) only with --check
}

type CheckResult struct {
	Alias string `json:"alias"`
	Mode  string `json:"mode"`
	State string `json:"state"`
	Why   string `json:"why,omitempty"`
}

type BackupsPayload struct {
	Backups []BackupItem `json:"backups"`
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

// resolveHost is the Host entry for an alias (case-insensitive), or NO_SUCH_HOST.
func (e *Engine) resolveHost(alias string) (*HostEntry, error) {
	text, err := e.configText()
	if err != nil {
		return nil, err
	}
	entry := findHost(text, alias, e.where())
	if entry == nil {
		return nil, usage("没有这个别名：" + alias + "。").withCode("NO_SUCH_HOST").withField("alias").withRemedy("运行 connect list 查看已有连接。")
	}
	return entry, nil
}

func (e *Engine) managedHost(o *Options) (*HostEntry, error) {
	alias, err := o.Need("alias")
	if err != nil {
		return nil, err
	}
	entry, err := e.resolveHost(alias)
	if err != nil {
		return nil, err
	}
	if !entry.Managed {
		return nil, usage("「" + entry.Alias + "」是你自己手写的连接，先交给本程序管理。").withCode("NOT_MANAGED").withField("alias").
			withRemedy("先运行 connect adopt --alias " + entry.Alias + " --apply。")
	}
	return entry, nil
}

func (e *Engine) aliasHost(o *Options) (*HostEntry, error) {
	alias, err := o.Need("alias")
	if err != nil {
		return nil, err
	}
	return e.resolveHost(alias)
}

func targetOf(entry *HostEntry) *Target {
	return newTarget(entry.Alias, entry.IP, entry.Port, deref(entry.User))
}

func (e *Engine) identityOf(entry *HostEntry) string {
	if entry.IdentityFile == nil || *entry.IdentityFile == "" {
		return e.paths.DefaultKey()
	}
	raw := homePrefix.ReplaceAllString(*entry.IdentityFile, strings.ReplaceAll(e.paths.Home, "$", "$$")+"${1}")
	return absPath(raw)
}

func (e *Engine) keyFor(o *Options, entry *HostEntry) string {
	if o.Has("key-path") {
		return e.key(o)
	}
	return e.identityOf(entry)
}

func newAliasOf(o *Options) (string, error) {
	if !o.Has("new-alias") {
		return "", usage("需要 --new-alias。").withField("newAlias")
	}
	name := o.Get("new-alias", "")
	if problem := aliasProblem(name); problem != "" {
		return "", usage(problem).withField("newAlias")
	}
	return name, nil
}

func editTarget(o *Options, entry *HostEntry) (*Target, error) {
	if !o.Has("host") && !o.Has("port") && !o.Has("user") {
		return nil, usage("至少要改一项：--host、--port 或 --user。")
	}
	port := entry.Port
	if o.Has("port") {
		var err error
		if port, err = portOf(o); err != nil {
			return nil, err
		}
	}
	t := newTarget(entry.Alias, o.Get("host", entry.IP), port, o.Get("user", deref(entry.User)))
	if err := validateTarget(t); err != nil {
		return nil, err
	}
	if o.Has("fingerprint") && t.HostID() == entry.HostID() {
		return nil, usage("--fingerprint 只在改了地址或端口时使用；只换指纹请用 connect retrust。").withField("fingerprint")
	}
	return t, nil
}

func (e *Engine) usesHostID(hostID, exceptAlias string) (bool, error) {
	text, err := e.configText()
	if err != nil {
		return false, err
	}
	for _, h := range listHosts(text, e.where()) {
		if !sameAlias(h.Alias, exceptAlias) && h.HostID() == hostID {
			return true, nil
		}
	}
	return false, nil
}

func (e *Engine) knownHostsText() (string, error) { return readTextOr(e.paths.KnownHosts(), "") }

func (e *Engine) planManage(o *Options) ([]string, error) {
	switch o.Action {
	case "list", "backups":
		return nil, nil
	case "rename":
		entry, err := e.managedHost(o)
		if err != nil {
			return nil, err
		}
		name, err := newAliasOf(o)
		if err != nil {
			return nil, err
		}
		text, err := e.configText()
		if err != nil {
			return nil, err
		}
		if aliasTaken(text, name, entry.Alias, e.where()) {
			return nil, usage("名字「" + name + "」已经被别的连接用了，换一个。").withField("newAlias")
		}
		return []string{fmt.Sprintf("~/.ssh/config：受管区块 %s 改名为 %s", entry.Alias, name), "改之前备份 ~/.ssh/config"}, nil
	case "edit":
		entry, err := e.managedHost(o)
		if err != nil {
			return nil, err
		}
		t, err := editTarget(o, entry)
		if err != nil {
			return nil, err
		}
		var changes []string
		if t.Ip != entry.IP {
			changes = append(changes, fmt.Sprintf("地址 %s → %s", entry.IP, t.Ip))
		}
		if t.Port != entry.Port {
			changes = append(changes, fmt.Sprintf("端口 %d → %d", entry.Port, t.Port))
		}
		if t.User != deref(entry.User) {
			old := "（无）"
			if entry.User != nil {
				old = *entry.User
			}
			changes = append(changes, fmt.Sprintf("账号 %s → %s", old, t.User))
		}
		if len(changes) == 0 {
			return nil, usage("新值和现在一样，没有要改的。")
		}
		steps := []string{fmt.Sprintf("~/.ssh/config：受管区块 %s 的%s", entry.Alias, strings.Join(changes, "，"))}
		moved := t.HostID() != entry.HostID()
		if moved {
			steps = append(steps, fmt.Sprintf("读取 %s 的主机指纹（%s），写入 ~/.ssh/known_hosts", t.HostID(), trustPlanText(o)), "改之前备份 ~/.ssh/config 与 ~/.ssh/known_hosts")
		} else {
			steps = append(steps, "改之前备份 ~/.ssh/config")
		}
		return append(steps, "用 ssh -G 复核生效配置"), nil
	case "retrust":
		entry, err := e.aliasHost(o)
		if err != nil {
			return nil, err
		}
		fp, err := o.Need("fingerprint")
		if err != nil {
			return nil, err
		}
		hostID := entry.HostID()
		if !fingerprintForm.MatchString(fp) {
			return nil, usage("指纹格式应为 SHA256: 加 43 个字符。").withField("fingerprint")
		}
		return []string{fmt.Sprintf("读取 %s 现在的主机指纹，必须与 %s 一致，否则什么都不改", hostID, fp),
			fmt.Sprintf("~/.ssh/known_hosts：删掉 %s 的旧指纹，写入新指纹", hostID), "改之前备份 ~/.ssh/known_hosts"}, nil
	case "repair":
		entry, err := e.managedHost(o)
		if err != nil {
			return nil, err
		}
		key, hostID := e.keyFor(o, entry), entry.HostID()
		if deref(entry.User) == "" {
			return nil, usage("「" + entry.Alias + "」没有写账号（User），无法重新配对。").withField("user")
		}
		known, err := e.knownHostsText()
		if err != nil {
			return nil, err
		}
		if len(trustedKeys(known, hostID)) == 0 {
			return nil, usage("~/.ssh/known_hosts 里没有 " + hostID + " 的主机指纹，不能放心地输密码。").withField("fingerprint").
				withRemedy("先在对方电脑核对指纹，再运行 connect retrust --alias " + entry.Alias + " --fingerprint <指纹> --apply。")
		}
		if err := checkKeyPairLoose(key); err != nil {
			return nil, err
		}
		return []string{keyStep(key),
			fmt.Sprintf("用 %s 的密码登录 %s 一次（只在 OpenSSH 自己的提示里输入），重新写入远端授权公钥并收紧权限", *entry.User, hostID),
			"用公钥免密复测；对方临时开启的密码登录自动关回", "本机 ~/.ssh/config 与 ~/.ssh/known_hosts 不改"}, nil
	case "remove":
		entry, err := e.managedHost(o)
		if err != nil {
			return nil, err
		}
		hostID := entry.HostID()
		var steps []string
		if o.Has("revoke-remote") {
			steps = append(steps, "先用钥匙登录 "+hostID+"，收回这台电脑放在那边的公钥（收不回也继续删本机配置）")
		}
		steps = append(steps, "~/.ssh/config：删除受管区块 "+entry.Alias)
		known, err := e.knownHostsText()
		if err != nil {
			return nil, err
		}
		recorded := len(entriesFor(known, hostID)) > 0
		if recorded {
			shared, err := e.usesHostID(hostID, entry.Alias)
			if err != nil {
				return nil, err
			}
			if shared {
				steps = append(steps, "保留 ~/.ssh/known_hosts 里 "+hostID+" 的指纹（还有别的连接在用）")
			} else {
				steps = append(steps, "~/.ssh/known_hosts：删除 "+hostID+" 的主机指纹")
			}
			return append(steps, "改之前备份 ~/.ssh/config 与 ~/.ssh/known_hosts"), nil
		}
		return append(steps, "改之前备份 ~/.ssh/config"), nil
	case "adopt":
		entry, err := e.aliasHost(o)
		if err != nil {
			return nil, err
		}
		if entry.Managed {
			return nil, usage("「" + entry.Alias + "」已经由本程序管理。").withField("alias")
		}
		if entry.Included {
			return nil, usage("「" + entry.Alias + "」写在 Include 引入的文件 " + entry.File + " 里，只读，不接管。").withField("alias")
		}
		if problem := aliasProblem(entry.Alias); problem != "" {
			return nil, usage(problem).withField("alias")
		}
		text, err := e.configText()
		if err != nil {
			return nil, err
		}
		if _, err := adoptHost(text, entry.Alias); err != nil {
			return nil, err
		}
		return []string{"~/.ssh/config：给手写的 Host " + entry.Alias + " 加上受管标记，原有内容一行不改", "改之前备份 ~/.ssh/config"}, nil
	}
	return nil, usage("未知 action。")
}

// checkKeyPairLoose: an existing private key must be usable; a lone .pub is an error; no key means one is created.
func checkKeyPairLoose(key string) error {
	if isFile(key) {
		return privatePath(key)
	}
	if isFile(key + ".pub") {
		return errors.New("发现同名公钥但没有私钥，请先找回密钥或换 --key-path。")
	}
	return nil
}

func (e *Engine) applyManage(o *Options) error {
	switch o.Action {
	case "list":
		return e.list(o)
	case "backups":
		e.Payload = BackupsPayload{listBackups(e.paths)}
		return nil
	case "rename":
		return e.rename(o)
	case "edit":
		return e.edit(o)
	case "retrust":
		return e.retrust(o)
	case "repair":
		return e.repair(o)
	case "remove":
		return e.remove(o)
	case "adopt":
		return e.adopt(o)
	}
	return usage("未知 action。")
}

func (e *Engine) list(o *Options) error {
	text, err := e.configText()
	if err != nil {
		return err
	}
	hosts, tests := listHosts(text, e.where()), loadLastTests(e.paths)
	payload := HostsPayload{Hosts: make([]PublicHost, len(hosts))}
	for i, h := range hosts {
		payload.Hosts[i] = PublicHost{h.Alias, h.IP, h.Port, h.User, h.OS, h.Managed, tests[strings.ToLower(h.Alias)]}
	}
	if o.Has("check") {
		results := make([]CheckResult, len(hosts))
		jobs := make(chan int)
		var wg sync.WaitGroup
		for range min(8, len(hosts)) {
			wg.Add(1)
			go func() {
				defer wg.Done()
				for i := range jobs {
					results[i] = e.quickCheck(&hosts[i])
				}
			}()
		}
		for i := range hosts {
			jobs <- i
		}
		close(jobs)
		wg.Wait()
		payload.Results = results
	}
	e.Payload = payload
	return nil
}

// quickCheck — managed: TCP + strict known_hosts + BatchMode public-key login, no ProxyJump. Hand-written: TCP only.
// 3 s each, for the whole check.
func (e *Engine) quickCheck(h *HostEntry) CheckResult {
	return e.quickCheckContext(context.Background(), h)
}

func (e *Engine) quickCheckContext(parent context.Context, h *HostEntry) CheckResult {
	mode := "tcp"
	if h.Managed {
		mode = "pubkey"
	}
	done := func(state string) CheckResult { return CheckResult{h.Alias, mode, state, why[state]} }
	deadline := time.Now().Add(quickCheckTimeout)
	ctx, cancel := context.WithDeadline(parent, deadline)
	defer cancel()
	reach := tcpContext(ctx, h.IP, h.Port, quickCheckTimeout)
	remaining := time.Until(deadline)
	if !reach.ok || remaining <= 0 {
		return done("unreachable")
	}
	if !h.Managed {
		return done("port_open")
	}
	result, err := e.sshContext(ctx, with(e.strictArgs(h.Alias, "", int(quickCheckTimeout/time.Second)), "exit"), remaining)
	if err != nil {
		result = Result{ExitCode: -1, Stderr: err.Error()}
	}
	if !time.Now().Before(deadline) {
		return done("unreachable")
	}
	return done(classify(result))
}

func classify(r Result) string {
	switch {
	case r.ExitCode == 0:
		return "ok"
	case hostKeyFailure.MatchString(r.Stderr):
		return "hostkey_changed"
	case authFailure.MatchString(r.Stderr):
		return "auth_failed"
	case networkFailure.MatchString(r.Stderr):
		return "unreachable"
	}
	return "auth_failed"
}

// testAlias is connect test --alias: ssh -G, TCP, host key, public-key login, whoami/hostname. Records the result for
// `list`.
func (e *Engine) testAlias(o *Options) error {
	entry, err := e.aliasHost(o)
	if err != nil {
		return err
	}
	r, alias := e.Report, entry.Alias
	r.Meta.Set("Alias", alias)
	ctx := e.testContext
	if ctx == nil {
		ctx = context.Background()
		defer recordLastTest(e.paths, alias, r)
	}
	g, err := e.sshContext(ctx, []string{"-G", "-F", e.paths.Config(), alias}, 20*time.Second)
	if err != nil {
		return err
	}
	if g.ExitCode != 0 {
		r.Add("ssh -G", "FAIL", cmp.Or(g.Stderr, fmt.Sprintf("ssh -G 退出码 %d", g.ExitCode)), "检查 ~/.ssh/config 的语法。")
		return nil
	}
	m := sshMap(g.Stdout)
	ip, user := m["hostname"], m["user"]
	port := 22
	if v, ok := m["port"]; ok {
		port, _ = strconv.Atoi(v)
	}
	// ssh -G prints HostName lower-cased, so a hand-written `HostName MyBox` must still match.
	mismatch := entry.Managed && (!strings.EqualFold(ip, entry.IP) || port != entry.Port || !strings.EqualFold(user, deref(entry.User)))
	r.Add("ssh -G", passFail(!mismatch), fmt.Sprintf("%s@%s:%d", user, ip, port), unless(!mismatch, "ssh -G 实际地址/账号/端口与受管区块不同；先核对 config 里的 Include/Match。"))
	if mismatch {
		return nil
	}
	reach := tcpContext(ctx, ip, port, tcpTimeout)
	r.Add("TCP", passFail(reach.ok), fmt.Sprintf("%s:%d %s", ip, port, reach.detail), unless(reach.ok, "确认对方电脑开机、IP 没变。"))
	if !reach.ok {
		r.Add("主机校验", "SKIP", "TCP 未通过，不尝试登录。", "")
		r.Add("公钥认证", "SKIP", "TCP 未通过，不尝试登录。", "")
		return nil
	}
	key := ""
	if o.Has("key-path") {
		key = e.key(o)
	}
	args := e.strictArgs(alias, key, int(quickCheckTimeout/time.Second))
	identity, err := e.sshContext(ctx, with(args, "whoami"), 25*time.Second)
	if err != nil {
		return err
	}
	if identity.ExitCode != 0 && hostKeyFailure.MatchString(identity.Stderr) {
		r.Add("主机校验", "FAIL", "对方电脑的身份（主机指纹）和记下的不一样：可能重装过系统，也可能有人冒充。",
			"在对方电脑核对指纹后运行 connect retrust --alias "+alias+" --fingerprint <指纹> --apply。")
		r.Add("公钥认证", "SKIP", "主机校验未通过，不发送钥匙。", "")
		return nil
	}
	if identity.ExitCode != 0 && classify(identity) == "unreachable" {
		r.Add("主机校验", "FAIL", cmp.Or(identity.Stderr, fmt.Sprintf("ssh 退出码 %d", identity.ExitCode)), "端口通但 SSH 握手失败；确认对方运行的是 SSH 服务。")
		r.Add("公钥认证", "SKIP", "握手未完成。", "")
		return nil
	}
	r.Add("主机校验", "PASS", "对方电脑的主机指纹与 known_hosts 记录一致。", "")
	if identity.ExitCode != 0 {
		remedy := "检查 IdentityFile 和对方的 authorized_keys。"
		if entry.Managed {
			remedy = "运行 connect repair --alias " + alias + " --apply 重新放一次钥匙。"
		}
		r.Add("公钥认证", "FAIL", jsTrim("对方电脑不认这台电脑的钥匙了："+identity.Stderr), remedy)
		return nil
	}
	r.Add("公钥认证", "PASS", "已用钥匙免密登录（BatchMode，不会弹密码）。", "")
	userOK := whoamiMatchesUser(identity.Stdout, deref(entry.User))
	r.Add("whoami", passFail(userOK), identity.Stdout, unless(userOK, "登录账号与预期的 "+deref(entry.User)+" 不一致。"))
	machine, err := e.sshContext(ctx, with(args, "hostname"), 25*time.Second)
	if err != nil {
		return err
	}
	r.Add("hostname", passFail(machine.ExitCode == 0), outputOf(machine), unless(machine.ExitCode == 0, "公钥登录已通过，但读取对方电脑名失败。"))
	return nil
}

type endpoint struct {
	ip   string
	port int
}

func (e *Engine) writeConfig(text, verifyAlias string, expected *endpoint) error {
	if err := atomicWrite(e.paths.Config(), text); err != nil {
		return err
	}
	g, err := e.ssh([]string{"-G", "-F", e.paths.Config(), verifyAlias}, 20*time.Second)
	if err != nil {
		return err
	}
	if g.ExitCode != 0 {
		return fmt.Errorf("改完后 ssh -G 读不了配置：%s", g.Stderr)
	}
	if expected != nil {
		m := sshMap(g.Stdout)
		if !strings.EqualFold(m["hostname"], expected.ip) || m["port"] != strconv.Itoa(expected.port) {
			return errors.New("ssh -G 实际地址/端口与预期不同；先核对 config/Include/Match。")
		}
	}
	return nil
}

// change opens a backup, tracks files and runs the write; on failure the files are rolled back.
func (e *Engine) change(purpose, what string, files []string, write func() error) error {
	if err := e.begin(purpose, what); err != nil {
		return err
	}
	for _, f := range files {
		if err := e.snap.track(f); err != nil {
			return err
		}
	}
	return e.guarded(false, write)
}

func (e *Engine) rename(o *Options) error {
	entry, err := e.managedHost(o)
	if err != nil {
		return err
	}
	name, err := newAliasOf(o)
	if err != nil {
		return err
	}
	text, err := e.configText()
	if err != nil {
		return err
	}
	updated, err := renameManaged(text, entry.Alias, name)
	if err != nil {
		return err
	}
	if err := e.change("改名", fmt.Sprintf("把连接「%s」改名为「%s」", entry.Alias, name), []string{e.paths.Config()}, func() error {
		return e.writeConfig(updated, name, &endpoint{entry.IP, entry.Port})
	}); err != nil {
		return err
	}
	moveLastTest(e.paths, entry.Alias, name)
	e.Report.Meta.Set("Alias", name)
	e.Report.Add("改名", "PASS", fmt.Sprintf("%s → %s；之后用 ssh %s 连接。", entry.Alias, name, name), "")
	return nil
}

func (e *Engine) edit(o *Options) error {
	r := e.Report
	entry, err := e.managedHost(o)
	if err != nil {
		return err
	}
	t, err := editTarget(o, entry)
	if err != nil {
		return err
	}
	moved := t.HostID() != entry.HostID()
	known, hasKnown := "", false
	if moved {
		reach := tcp(t.Ip, t.Port, tcpTimeout)
		if !reach.ok {
			r.Add("TCP", "FAIL", fmt.Sprintf("%s:%d %s", t.Ip, t.Port, reach.detail), "确认新地址和端口；读不到主机指纹就不改配置。")
			return nil
		}
		if t.HostKeys, err = e.scanHostKeys(t); err != nil {
			return err
		}
		if o.Has("fingerprint") {
			if t.HostKeys, err = confirmed(o, t.HostKeys); err != nil {
				return err
			}
			r.Add("主机指纹", "PASS", "与指定指纹一致："+o.Get("fingerprint", ""), "")
		} else {
			r.Add("主机指纹", "WARN", "首次信任："+fingerprints(t.HostKeys), "要防中间人，在对方电脑核对该指纹。")
		}
		if known, err = knownHostsWith(context.Background(), e.runner, e.paths.KnownHosts(), t.HostID(), t.HostKeys, t.HostKeys); err != nil {
			return err
		}
		hasKnown = true
	}
	var changes hostChanges
	if t.Ip != entry.IP {
		changes.ip = &t.Ip
	}
	if t.Port != entry.Port {
		port := strconv.Itoa(t.Port)
		changes.port = &port
	}
	if t.User != deref(entry.User) {
		changes.user = &t.User
	}
	text, err := e.configText()
	if err != nil {
		return err
	}
	updated, err := editManaged(text, entry.Alias, changes)
	if err != nil {
		return err
	}
	files := []string{e.paths.Config()}
	if hasKnown {
		files = append(files, e.paths.KnownHosts())
	}
	if err := e.change("修改连接", "修改连接「"+entry.Alias+"」的地址/端口/账号", files, func() error {
		if hasKnown {
			if err := e.writeKnownHosts(known); err != nil {
				return err
			}
		}
		return e.writeConfig(updated, entry.Alias, &endpoint{t.Ip, t.Port})
	}); err != nil {
		return err
	}
	forgetLastTest(e.paths, entry.Alias)
	r.Meta.Set("Alias", entry.Alias)
	r.Add("修改连接", "PASS", fmt.Sprintf("%s → %s@%s:%d；建议再运行 connect test --alias %s。", entry.Alias, t.User, t.Ip, t.Port, entry.Alias), "")
	return nil
}

func fingerprints(keys []HostKey) string {
	shown := make([]string, len(keys))
	for i, k := range keys {
		shown[i] = k.Fingerprint
	}
	return strings.Join(shown, " / ")
}

func (e *Engine) retrust(o *Options) error {
	r := e.Report
	entry, err := e.aliasHost(o)
	if err != nil {
		return err
	}
	fp, err := o.Need("fingerprint")
	if err != nil {
		return err
	}
	t := targetOf(entry)
	reach := tcp(t.Ip, t.Port, tcpTimeout)
	if !reach.ok {
		r.Add("TCP", "FAIL", fmt.Sprintf("%s:%d %s", t.Ip, t.Port, reach.detail), "对方电脑开机并能连上后再重新信任。")
		return nil
	}
	keys, err := e.scanHostKeys(t)
	if err != nil {
		return err
	}
	var selected []HostKey
	for _, k := range keys {
		if k.Fingerprint == fp {
			selected = append(selected, k)
		}
	}
	if len(selected) != 1 {
		r.Add("主机指纹", "FAIL", fmt.Sprintf("对方现在的指纹是 %s，与 %s 不一致；没有改任何文件。", fingerprints(keys), fp), "在对方电脑上重新核对指纹；不一致可能是连错了电脑或有人冒充。")
		return nil
	}
	old, err := e.knownHostsText()
	if err != nil {
		return err
	}
	n := eolOf(old)
	text, err := withoutHost(old, t.HostID())
	if err != nil {
		return err
	}
	text = trimEOL(text)
	line, err := hostLine(t.HostID(), selected[0].Line)
	if err != nil {
		return err
	}
	if text != "" {
		text += n
	}
	text += line + n
	if err := e.change("重新信任", fmt.Sprintf("重新信任「%s」（%s）的新指纹", entry.Alias, t.HostID()), []string{e.paths.KnownHosts()}, func() error {
		return e.writeKnownHosts(text)
	}); err != nil {
		return err
	}
	forgetLastTest(e.paths, entry.Alias)
	r.Meta.Set("Alias", entry.Alias)
	r.Add("主机指纹", "PASS", fmt.Sprintf("%s 改为信任 %s；旧指纹已删除。", t.HostID(), fp), "")
	return nil
}

func (e *Engine) repair(o *Options) error {
	r := e.Report
	entry, err := e.managedHost(o)
	if err != nil {
		return err
	}
	key, t := e.keyFor(o, entry), targetOf(entry)
	known, err := e.knownHostsText()
	if err != nil {
		return err
	}
	t.HostKeys = trustedKeys(known, t.HostID())
	r.Meta.Set("Alias", entry.Alias)
	defer recordLastTest(e.paths, entry.Alias, r)
	pub, err := e.ensureKey(key)
	if err != nil {
		return err
	}
	reach := tcp(t.Ip, t.Port, tcpTimeout)
	r.Add("TCP", passFail(reach.ok), fmt.Sprintf("%s:%d %s", t.Ip, t.Port, reach.detail), unless(reach.ok, "确认对方电脑开机、IP 没变，并已运行 accept serve。"))
	if !reach.ok {
		return nil
	}
	remote, err := e.passwordInstall(t, key, pub, "密码登录并重新放钥匙")
	if err != nil || remote == nil {
		return err
	}
	t.Computer, _ = remote["Computer"].(string)
	if err := e.test(o, t, key); err != nil {
		return err
	}
	return e.closeTempPassword(t, key, remote)
}

func (e *Engine) revokeRemote(entry *HostEntry) {
	r := e.Report
	const stage = "收回对方电脑上的钥匙"
	const remedy = "本机配置照常删除；需要时到对方电脑手动删掉 authorized_keys 里的这把公钥。"
	warn := func(reason string) { r.Add(stage, "WARN", "钥匙未收回："+reason, remedy) }
	text, err := readTextOr(e.identityOf(entry)+".pub", "")
	if err != nil {
		warn(err.Error())
		return
	}
	pub, err := parsePublicKey(text)
	if err != nil {
		warn(err.Error())
		return
	}
	targetOS := strings.ToLower(strings.TrimSpace(deref(entry.OS)))
	if cfgText, cfgErr := e.configText(); cfgErr == nil {
		if s := parseConfig(cfgText).sectionManaging(entry.Alias); s != nil && s.block != nil {
			targetOS = strings.ToLower(strings.TrimSpace(s.block.os))
		}
	}
	args := e.strictArgs(entry.Alias, "", 5)
	result, err := e.ssh(with(args, remoteSafeRevokeCommand(targetOS, pub)), 60*time.Second)
	if err != nil {
		warn(err.Error())
		return
	}
	outcome, err := remoteResult(result.Stdout)
	if targetOS == "" && result.ExitCode != 0 && result.ExitCode != 255 && err == nil && outcome.result == nil && !outcome.hasError {
		result, err = e.ssh(with(args, remoteSafeRevokeCommand("linux", pub)), 60*time.Second)
		if err != nil {
			warn(err.Error())
			return
		}
		outcome, err = remoteResult(result.Stdout)
	}
	if err != nil {
		warn(err.Error())
		return
	}
	if result.ExitCode == 0 && outcome.result != nil {
		if field(outcome.result, "Blocked") == "NO_AUTHORIZED_KEYS" {
			r.Add(stage, "WARN", "钥匙未收回：对方电脑已关闭密码登录且仅剩这一把授权钥匙，为避免锁死对方电脑已保留该公钥。", "如需彻底移除该钥匙，请先在对方电脑开启密码登录或添加其他授权钥匙。")
			r.Meta.Set("remoteRevokeBlocked", "NO_AUTHORIZED_KEYS")
			return
		}
		if truthy(outcome.result, "Removed") {
			r.Add(stage, "PASS", "已从对方电脑删除 "+field(outcome.result, "Removed")+" 行本机公钥。", "")
		} else {
			r.Add(stage, "PASS", "对方电脑上本来就没有本机公钥。", "")
		}
		return
	}
	switch {
	case outcome.hasError:
		warn(outcome.errText)
	case result.Stderr != "":
		warn(result.Stderr)
	default:
		warn(fmt.Sprintf("退出码 %d", result.ExitCode))
	}
}

func (e *Engine) remove(o *Options) error {
	r := e.Report
	entry, err := e.managedHost(o)
	if err != nil {
		return err
	}
	hostID := entry.HostID()
	if o.Has("revoke-remote") {
		e.revokeRemote(entry)
	}
	text, err := e.configText()
	if err != nil {
		return err
	}
	config, err := removeManaged(text, entry.Alias)
	if err != nil {
		return err
	}
	keepKnown, err := e.usesHostID(hostID, entry.Alias)
	if err != nil {
		return err
	}
	known, hasKnown := "", false
	if !keepKnown {
		old, err := e.knownHostsText()
		if err == nil {
			known, err = withoutHost(old, hostID)
		}
		if err != nil {
			r.Add("主机指纹", "WARN", fmt.Sprintf("保留 %s 的 known_hosts 记录：%s", hostID, err.Error()), "")
		} else {
			hasKnown = isFile(e.paths.KnownHosts())
		}
	}
	files := []string{e.paths.Config()}
	if hasKnown {
		files = append(files, e.paths.KnownHosts())
	}
	if err := e.change("删除连接", "删除连接「"+entry.Alias+"」", files, func() error {
		if err := atomicWrite(e.paths.Config(), config); err != nil {
			return err
		}
		if hasKnown {
			return atomicWrite(e.paths.KnownHosts(), known)
		}
		return nil
	}); err != nil {
		return err
	}
	forgetLastTest(e.paths, entry.Alias)
	kept := ""
	if keepKnown {
		kept = "；" + hostID + " 的主机指纹还有别的连接在用，已保留"
	}
	r.Add("删除连接", "PASS", "已删除 "+entry.Alias+kept+"。", "")
	return nil
}

func (e *Engine) adopt(o *Options) error {
	entry, err := e.aliasHost(o)
	if err != nil {
		return err
	}
	text, err := e.configText()
	if err != nil {
		return err
	}
	updated, err := adoptHost(text, entry.Alias)
	if err != nil {
		return err
	}
	if err := e.change("接管连接", "接管手写的连接「"+entry.Alias+"」", []string{e.paths.Config()}, func() error {
		return e.writeConfig(updated, entry.Alias, &endpoint{entry.IP, entry.Port})
	}); err != nil {
		return err
	}
	e.Report.Meta.Set("Alias", entry.Alias)
	e.Report.Add("接管连接", "PASS", entry.Alias+" 已由本程序管理，可以改名、修改、删除；原有内容一行没改。", "")
	return nil
}
