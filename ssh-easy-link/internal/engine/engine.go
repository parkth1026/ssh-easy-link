package engine

// The engine both entry points (CLI and local web page) share. Behaviour of the C# v2.1 actions is ported
// from windows-ssh-link/src/SshLink/Engine.cs; new management actions live in manage.go.

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"time"
)

var (
	mutating = []string{"serve", "link", "setup", "trust", "keygen", "agent", "restore", "rename", "edit", "retrust", "repair", "remove", "adopt", "stop", "autostart", "password-login", "firewall", "port", "revoke", "repair-sftp"}
	allowed  = map[string][]string{
		"accept serve":          {"port", "peer-ip"},
		"accept stop":           {},
		"accept autostart":      {"enabled"},
		"accept password-login": {"enabled"},
		"accept firewall":       {"peer-ip"},
		"accept port":           {"port"},
		"accept repair-sftp":    {"user", "peer-ip"},
		"accept revoke":         {"fingerprint"},
		"accept status":         {},
		"connect link":          {"host", "user", "alias", "port", "key-path", "fingerprint"},
		"accept check":          {"peer-ip", "user", "port", "public-key-file"},
		"accept setup":          {"peer-ip", "user", "port", "public-key-file"},
		"accept export":         {"peer-ip", "user", "port", "local-ip", "alias", "out-file"},
		"connect check":         {"key-path"},
		"connect setup":         {"target-file", "key-path"},
		"connect test":          {"target-file", "alias", "key-path", "check-codex"},
		"connect trust":         {"target-file", "fingerprint"},
		"connect keygen":        {"key-path", "no-passphrase"},
		"connect agent":         {},
		"connect list":          {"check"},
		"connect rename":        {"alias", "new-alias"},
		"connect edit":          {"alias", "host", "port", "user", "fingerprint"},
		"connect retrust":       {"alias", "fingerprint"},
		"connect repair":        {"alias", "key-path"},
		"connect remove":        {"alias", "revoke-remote"},
		"connect adopt":         {"alias"},
		"connect restore":       {"manifest"},
		"accept restore":        {"manifest"},
		"backups":               {},
	}
	strictOptions = []string{"BatchMode=yes", "StrictHostKeyChecking=yes", "ConnectTimeout=5", "ConnectionAttempts=1", "PreferredAuthentications=publickey",
		"PasswordAuthentication=no", "KbdInteractiveAuthentication=no", "IdentitiesOnly=yes", "UpdateHostKeys=no", "ForwardAgent=no", "ClearAllForwardings=yes",
		"PermitLocalCommand=no", "ControlMaster=no", "ControlPath=none", "ProxyCommand=none", "ProxyJump=none"}
	digits = regexp.MustCompile(`^\d+$`)
)

const mutationMutex = `Global\WindowsSshWizardMutation`

func isMutating(action string) bool { return slices.Contains(mutating, action) }

func quotePath(file string) string { return `"` + strings.ReplaceAll(file, `\`, "/") + `"` }

type Engine struct {
	paths      Paths
	runner     Runner
	host       windowsHost
	platform   PlatformAdapter
	Report     *Report
	snap       *snapshot
	needsAdmin bool
	// Payload is printed instead of the report by `connect list` / `backups` (same shape as the web API).
	Payload any
}

func New(paths Paths) *Engine {
	return &Engine{paths: paths, platform: currentPlatformAdapter(paths), Report: NewReport()}
}

func (e *Engine) key(o *Options) string { return absPath(o.Get("key-path", e.paths.DefaultKey())) }

func portOf(o *Options) (int, error) {
	text := o.Get("port", "22")
	port, err := strconv.Atoi(text)
	if !digits.MatchString(text) || err != nil || port < 1 || port > 65535 {
		return 0, usage("端口范围 1–65535。").withField("port")
	}
	return port, nil
}

func privatePath(file string) error {
	if !isFile(file) || strings.HasSuffix(strings.ToLower(file), ".pub") {
		return usage("需要现有私钥路径，不能是 .pub。").withField("keyPath")
	}
	return noLinks(file)
}

func (e *Engine) begin(purpose, what string) error {
	s, err := newSnapshot(e.paths, purpose, what)
	if err != nil {
		return err
	}
	e.snap = s
	e.Report.Backup = s.directory
	return nil
}

func (e *Engine) configText() (string, error) { return readTextOr(e.paths.Config(), "") }

func (e *Engine) where() *hostLookup {
	return &hostLookup{sshDir: e.paths.SSHDir(), home: e.paths.Home}
}

var sshEnv = map[string]string{"SSH_ASKPASS_REQUIRE": "never", "DISPLAY": ""}

func (e *Engine) ssh(args []string, timeout time.Duration) (Result, error) {
	return e.sshContext(context.Background(), args, timeout)
}

func (e *Engine) sshContext(ctx context.Context, args []string, timeout time.Duration) (Result, error) {
	ssh, err := findTool("ssh")
	if err != nil {
		return Result{}, err
	}
	return e.runner.RunContext(ctx, ssh, args, timeout, sshEnv)
}

// strictArgs is non-interactive, strict host key, public-key only, no proxy/forwarding — the only way tests and
// checks log in. key "" means: use the config's IdentityFile.
func (e *Engine) strictArgs(alias, key string, connectTimeout int) []string {
	args := []string{"-F", e.paths.Config(), "-o", "UserKnownHostsFile=" + quotePath(e.paths.KnownHosts())}
	for _, option := range strictOptions {
		if option == "IdentitiesOnly=yes" && key == "" {
			continue
		}
		if strings.HasPrefix(option, "ConnectTimeout=") {
			option = fmt.Sprintf("ConnectTimeout=%d", connectTimeout)
		}
		args = append(args, "-o", option)
	}
	if key != "" {
		args = append(args, "-i", key)
	}
	return append(args, alias)
}

func with(args []string, more ...string) []string { return append(slices.Clone(args), more...) }

func (e *Engine) Execute(o *Options) error {
	r := e.Report
	r.Role, r.Action = o.Role, o.Action
	if err := e.validateRole(o); err != nil {
		return err
	}
	var target *Target
	if o.Has("target-file") {
		file, err := o.Need("target-file")
		if err != nil {
			return err
		}
		if target, err = loadTarget(file); err != nil {
			return err
		}
		for _, k := range []string{"peer-ip", "local-ip", "user", "alias", "port"} {
			if o.Has(k) {
				return usage("目标文件不能与手填地址/账号/端口混用。")
			}
		}
	}
	// Validate every input before exposing an actionable plan.
	steps, err := e.plan(o, target)
	if err != nil {
		return err
	}
	if !r.Success() {
		return nil
	}
	if !isMutating(o.Action) {
		r.Executed = true
		return e.dispatch(o, target)
	}
	if !o.Has("apply") {
		r.Plan(steps)
		r.Meta.Set("needsAdmin", e.needsAdmin)
		return nil
	}
	// A Windows mutex belongs to the thread that took it.
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	release, err := tryAcquireMutex(e.paths.MutationMutex())
	if err != nil {
		return err
	}
	if release == nil {
		return usage("其他实例正在修改 SSH，请等待它完成后再试。").withCode("BUSY")
	}
	defer release()
	r.Executed = true
	return e.dispatch(o, target)
}

func (e *Engine) dispatch(o *Options, target *Target) error {
	if o.Action == "repair-sftp" {
		_, err := e.repairSFTP(o, true)
		return err
	}
	if o.Role == "accept" && o.Action != "restore" {
		if handled, err := e.platform.ApplyAccept(e, o); handled {
			return err
		}
	}
	if o.Role == "connect" && o.Action != "restore" {
		if handled, err := e.platform.ApplyConnect(e, o); handled {
			return err
		}
	}
	switch o.Action {
	case "serve":
		if localSandboxDir() != "" {
			return e.localServe(o)
		}
		return e.serve(o)
	case "link":
		return e.link(o)
	case "check":
		if o.Role == "connect" {
			return e.clientCheck(o)
		}
		return e.serverCheck(o)
	case "keygen":
		return e.generate(o)
	case "agent":
		return e.agent()
	case "setup":
		if o.Role == "connect" {
			return e.clientSetup(o, target)
		}
		if !o.Has("peer-ip") && !o.Has("user") && o.Has("public-key-file") {
			return e.localAddKey(o)
		}
		return e.serverSetup(o)
	case "trust":
		return e.trust(o, target)
	case "export":
		return e.exportTarget(o)
	case "test":
		if target != nil {
			return e.test(o, target, e.key(o))
		}
		return e.testAlias(o)
	case "restore":
		return e.restore(o)
	}
	if o.Role == "accept" {
		return e.applyLocal(o)
	}
	return e.applyManage(o)
}

func (e *Engine) validateRole(o *Options) error {
	cmd := strings.TrimSpace(o.Role + " " + o.Action)
	names, ok := allowed[cmd]
	if !ok {
		if o.Role == "accept" {
			if _, ok := allowed["connect "+o.Action]; ok {
				return usage("该操作仅用于 connect 发起端。")
			}
		}
		if o.Role == "connect" {
			if _, ok := allowed["accept "+o.Action]; ok {
				return usage(o.Action + " 仅在 accept 被连接端运行。")
			}
		}
		return usage("不支持的角色/操作。")
	}
	if o.Role == "accept" && o.Has("target-file") {
		return usage("目标 JSON 仅供 connect 端使用。")
	}
	common := []string{"json", "report-file"}
	if isMutating(o.Action) {
		common = append(common, "apply")
	}
	for _, name := range slices.Concat(flagNames, valueNames) {
		if o.Has(name) && !slices.Contains(common, name) && !slices.Contains(names, name) {
			return usage(cmd + " 不接受 --" + name + "。")
		}
	}
	return nil
}

func trustPlanText(o *Options) string {
	if o.Has("fingerprint") {
		return "须匹配 " + o.Get("fingerprint", "")
	}
	return "首次信任并显示指纹"
}

func (e *Engine) plan(o *Options, t *Target) ([]string, error) {
	if o.Role == "accept" {
		if _, err := portOf(o); err != nil {
			return nil, err
		}
		if o.Action != "firewall" && o.Has("peer-ip") && !isV4(o.Get("peer-ip", "")) {
			return nil, usage("--peer-ip 必须为单一有效 IPv4。").withField("peerIp")
		}
		if o.Action == "repair-sftp" {
			return e.repairSFTP(o, false)
		}
		if steps, handled, err := e.platform.PlanAccept(e, o); handled {
			return steps, err
		}
	}
	if o.Role == "connect" {
		if steps, handled, err := e.platform.PlanConnect(e, o); handled {
			return steps, err
		}
	}
	switch o.Action {
	case "serve":
		e.needsAdmin = true
		port, err := portOf(o)
		if err != nil {
			return nil, err
		}
		if localSandboxDir() != "" {
			if !o.Has("port") {
				if st, err := e.localStatus(); err == nil && st.Service.Port > 0 {
					port = st.Service.Port
				}
			}
			return []string{
				fmt.Sprintf("启用并启动本机 SSH 服务（端口 %d）", port),
				fmt.Sprintf("防火墙放行规则 %s", ruleName("", port)),
			}, nil
		}
		peer := o.Get("peer-ip", "")
		return []string{
			fmt.Sprintf("安装（未装时）并启用系统 OpenSSH Server：端口 %d，开机自动启动", port),
			"注释掉不属于本机网卡的 ListenAddress（克隆镜像或换 IP 后常见，否则 sshd 起不来）",
			fmt.Sprintf("防火墙允许 %s 连入端口 %d（规则 %s）", cmp.Or(peer, "任意来源"), port, ruleName(peer, port)),
			"保留密码登录，供发起端用账号密码首次连接；原本禁用时临时开启，connect link 成功后自动关回",
			"改 sshd_config 前先备份并做语法校验，失败自动回退",
		}, nil
	case "link":
		lt, err := e.linkTarget(o)
		if err != nil {
			return nil, err
		}
		lk := e.key(o)
		if err := checkKeyPair(lk); err != nil {
			return nil, err
		}
		text, err := e.configText()
		if err != nil {
			return nil, err
		}
		if _, err := clientConfig(text, lt, lk); err != nil {
			return nil, err
		}
		return []string{
			keyStep(lk),
			fmt.Sprintf("读取 %s 主机指纹（%s）", lt.HostID(), trustPlanText(o)),
			fmt.Sprintf("用 %s 的密码登录一次（只在 OpenSSH 自己的提示里输入），写入远端授权公钥与 ACL", lt.User),
			fmt.Sprintf("本机写 known_hosts 与别名 %s（改之前备份）", lt.Alias),
			"用公钥免密复测；对方临时开启的密码登录自动关回",
		}, nil
	case "setup":
		if o.Role == "connect" {
			if t == nil {
				return nil, usage("需要 --target-file。")
			}
			if err := privatePath(e.key(o)); err != nil {
				return nil, err
			}
			text, err := e.configText()
			if err != nil {
				return nil, err
			}
			if _, err := clientConfig(text, t, e.key(o)); err != nil {
				return nil, err
			}
			return []string{fmt.Sprintf("本机 ~/.ssh/config 更新单个别名 %s → %s@%s:%d，其他连接保留", t.Alias, t.User, t.Ip, t.Port),
				"改之前备份 ~/.ssh/config 与它的 ACL", "用 ssh -G 复核生效配置"}, nil
		}
		if !o.Has("peer-ip") && !o.Has("user") && o.Has("public-key-file") {
			return e.planLocalAddKey(o)
		}
		e.needsAdmin = true
		for _, k := range []string{"peer-ip", "user"} {
			if _, err := o.Need(k); err != nil {
				return nil, err
			}
		}
		pub, err := e.readPublicKey(o)
		if err != nil {
			return nil, err
		}
		port, _ := portOf(o)
		return []string{
			fmt.Sprintf("为本地账号 %s 配置 sshd：端口 %d，启用公钥认证", o.Get("user", ""), port),
			fmt.Sprintf("部署公钥 %s 并收紧授权文件 ACL", pub.Fingerprint),
			"防火墙规则只允许 " + o.Get("peer-ip", ""),
			"校验配置后重启 sshd，并复核真正的 sshd 进程在监听",
			"改之前备份 sshd_config 与授权文件",
		}, nil
	case "trust":
		if t == nil {
			return nil, usage("需要 --target-file。")
		}
		if _, err := confirmed(o, t.HostKeys); err != nil {
			return nil, err
		}
		return []string{fmt.Sprintf("信任目标 %s / %s，只写入已核对的指纹 %s；已有不同指纹时停止", t.Computer, t.HostID(), o.Get("fingerprint", "")),
			"改之前备份 ~/.ssh/known_hosts"}, nil
	case "test":
		switch {
		case t != nil:
			if err := privatePath(e.key(o)); err != nil {
				return nil, err
			}
		case !o.Has("alias"):
			return nil, usage("需要 --target-file 或 --alias。")
		default:
			alias, err := o.Need("alias")
			if err != nil {
				return nil, err
			}
			if _, err := e.resolveHost(alias); err != nil {
				return nil, err
			}
		}
		return nil, nil
	case "keygen":
		if !o.Has("no-passphrase") {
			return nil, usage("推荐用户交互 ssh-keygen 创建带口令密钥。无人值守无口令方案需明确 --no-passphrase。")
		}
		if isFile(e.key(o)) || isFile(e.key(o)+".pub") {
			return nil, errors.New("密钥已存在，不覆盖。")
		}
		return []string{"创建无口令 Ed25519 专用密钥 " + e.key(o), "私钥留在本机，只允许你自己、管理员组和 SYSTEM 访问"}, nil
	case "agent":
		e.needsAdmin = true
		return []string{"把 ssh-agent 服务设为自动启动并启动它", "之后由你在同一个 Windows 账号的终端里运行 ssh-add 加载私钥；口令不交给本工具"}, nil
	case "export":
		for _, k := range []string{"out-file", "peer-ip"} {
			if _, err := o.Need(k); err != nil {
				return nil, err
			}
		}
		endpoint := newTarget("", "", 0, "")
		var err error
		if endpoint.Ip, err = o.Need("local-ip"); err != nil {
			return nil, err
		}
		if endpoint.User, err = o.Need("user"); err != nil {
			return nil, err
		}
		if endpoint.Alias, err = o.Need("alias"); err != nil {
			return nil, err
		}
		if endpoint.Port, err = portOf(o); err != nil {
			return nil, err
		}
		if err := validateTarget(endpoint); err != nil {
			return nil, err
		}
		if !slices.Contains(localIPs(), endpoint.Ip) {
			return nil, usage("--local-ip 不是本机网卡地址，请核对方向。").withField("localIp")
		}
		if exists(o.Get("out-file", "")) {
			return nil, errors.New("导出文件已存在，不覆盖。")
		}
		return nil, nil
	case "restore":
		file, err := o.Need("manifest")
		if err != nil {
			return nil, err
		}
		m, dir, err := e.loadRestore(file)
		if err != nil {
			return nil, err
		}
		if m.MachinePath != nil {
			return e.restoreMachinePath(o, m.MachinePath, false)
		}
		blocked, lockErr := e.checkRestoreLockout(m, dir)
		if lockErr != nil {
			return nil, lockErr
		}
		if blocked {
			e.reportRestoreLockout()
			return nil, nil
		}
		steps := []string{fmt.Sprintf("恢复备份 %s 里记录的 %d 个文件（原始字节与权限）", o.Get("manifest", ""), len(m.Files))}
		for _, rule := range m.CreatedRules {
			steps = append(steps, "删除该次新建的防火墙规则 "+rule)
		}
		return append(steps, "恢复前先把当前文件另存一份备份", "只恢复文件，不卸载系统组件、不回退服务启动类型，不等于系统完整回滚"), nil
	case "check":
		return nil, nil
	}
	if o.Role == "accept" {
		return e.planLocal(o)
	}
	return e.planManage(o)
}

// checkKeyPair accepts an existing private key with its .pub, or no key at all (one will be created).
func checkKeyPair(key string) error {
	if err := checkKeyPairLoose(key); err != nil {
		return err
	}
	if isFile(key) && !isFile(key+".pub") {
		return errors.New("私钥旁缺少 .pub 公钥。")
	}
	return nil
}

func keyStep(key string) string {
	if isFile(key) {
		return "使用密钥 " + key
	}
	return "创建无口令专用密钥 " + key
}

func (e *Engine) loadPublicKey(file string) (*PublicKey, error) {
	text, err := readText(file)
	if err != nil {
		return nil, err
	}
	pub, err := parsePublicKey(text)
	if err != nil {
		return nil, err
	}
	return pub, pub.validate(e.runner)
}

func (e *Engine) readPublicKey(o *Options) (*PublicKey, error) {
	file, err := o.Need("public-key-file")
	if err != nil {
		return nil, err
	}
	return e.loadPublicKey(file)
}

func (e *Engine) clientCheck(o *Options) error {
	r := e.Report
	r.Add("本机身份", "INFO", r.Machine+" / "+r.User, "")
	ssh, err := findTool("ssh")
	if err != nil {
		return err
	}
	r.Add("SSH 客户端", "PASS", ssh, "")
	key := e.key(o)
	if !isFile(key) {
		r.Add("私钥", "WARN", "尚无专用私钥。", "选择已有 --key-path 或用户交互运行 ssh-keygen。")
	} else {
		trio, err := ownerTrio()
		if err != nil {
			return err
		}
		problems, err := aclIssues(key, trio, nil)
		if err != nil {
			return err
		}
		if len(problems) > 0 {
			r.Add("私钥 ACL", "FAIL", strings.Join(problems, "；"), "先备份，再修复私钥所有者和 ACL，不要传出私钥。")
		} else {
			r.Add("私钥 ACL", "PASS", key, "")
		}
	}
	if isFile(key + ".pub") {
		pub, err := e.loadPublicKey(key + ".pub")
		if err != nil {
			return err
		}
		r.Meta.Set("PublicKey", pub.Line)
		r.Add("用户公钥", "INFO", pub.Fingerprint, "")
	}
	if e.host.sshAgentRegistered() {
		r.Add("ssh-agent", "INFO", "服务已注册；使用 ssh-add -l 检查实际加载身份。服务存在不证明已加载密钥。", "")
	} else {
		r.Add("ssh-agent", "INFO", "服务未安装；直接无口令密钥不依赖 agent。", "")
	}
	return nil
}

func (e *Engine) generate(o *Options) error {
	if err := e.createKey(e.key(o)); err != nil {
		return err
	}
	e.Report.Add("专用密钥", "PASS", "已生成无口令 Ed25519 密钥并复核私钥 ACL；私钥不导出。", "")
	return e.clientCheck(o)
}

func (e *Engine) createKey(key string) error {
	if err := noLinks(key); err != nil {
		return err
	}
	if isFile(key) || isFile(key+".pub") {
		return errors.New("密钥已存在，不覆盖。")
	}
	if err := os.MkdirAll(filepath.Dir(key), 0o755); err != nil {
		return err
	}
	keygen, err := findTool("ssh-keygen")
	if err != nil {
		return err
	}
	if _, err := e.runner.Must("生成密钥", keygen, []string{"-q", "-t", "ed25519", "-f", key, "-N", "", "-C", "ssh-link-" + machineName()}, 20*time.Second, nil); err != nil {
		return err
	}
	return ownerOnly(key)
}

func (e *Engine) agent() error {
	if err := requireAdmin(); err != nil {
		return err
	}
	cfg, err := e.host.sc("config", "ssh-agent", "start=", "auto")
	if _, err := requireSuccess(cfg, err, "agent 启动类型"); err != nil {
		return err
	}
	start, err := e.host.sc("start", "ssh-agent")
	if err == nil && start.ExitCode != 0 && start.ExitCode != 1056 {
		_, err = requireSuccess(start, nil, "启动 agent")
	}
	if err != nil {
		return err
	}
	e.Report.Add("ssh-agent", "PASS", "自动启动已配置；请回到实际发起用户的交互终端运行 ssh-add，工具不接受口令。", "")
	return nil
}

func (e *Engine) verifyAlias(ctx context.Context, t *Target) error {
	if ctx == nil {
		ctx = context.Background()
	}
	g, err := e.sshContext(ctx, []string{"-G", "-F", e.paths.Config(), t.Alias}, 20*time.Second)
	if _, err := requireSuccess(g, err, "ssh -G"); err != nil {
		return err
	}
	return matchEffective(sshMap(g.Stdout), t)
}

// guarded runs a change; on failure it rolls the files back (and restarts sshd when asked) and returns the error.
func (e *Engine) guarded(restart bool, change func() error) error {
	if err := change(); err != nil {
		e.rollback(restart)
		return err
	}
	return nil
}

func (e *Engine) writeClientConfig(text string, t *Target) error {
	if err := atomicWrite(e.paths.Config(), text); err != nil {
		return err
	}
	if err := e.verifyAlias(context.Background(), t); err != nil {
		return err
	}
	return ownerOnly(e.paths.Config())
}

func (e *Engine) clientSetup(o *Options, t *Target) error {
	key := e.key(o)
	text, err := e.configText()
	if err != nil {
		return err
	}
	updated, err := clientConfig(text, t, key)
	if err != nil {
		return err
	}
	if err := e.change("单目标客户端配置", "写入连接「"+t.Alias+"」", []string{e.paths.Config()}, func() error {
		return e.writeClientConfig(updated, t)
	}); err != nil {
		return err
	}
	e.Report.Add("标准 config", "PASS", e.paths.Config()+"；已保存单个目标 "+t.Alias+"，其他连接保留。", "")
	return nil
}

func confirmed(o *Options, keys []HostKey) ([]HostKey, error) {
	fp, err := o.Need("fingerprint")
	if err != nil {
		return nil, err
	}
	var selected []HostKey
	for _, k := range keys {
		if k.Fingerprint == fp {
			selected = append(selected, k)
		}
	}
	if len(selected) != 1 {
		return nil, usage("指纹必须唯一匹配目标文件中的一把主机公钥；请在目标本机核对完整 SHA256 指纹。").withField("fingerprint")
	}
	return selected, nil
}

func (e *Engine) writeKnownHosts(text string) error {
	if err := atomicWrite(e.paths.KnownHosts(), text); err != nil {
		return err
	}
	return ownerOnly(e.paths.KnownHosts())
}

func (e *Engine) trust(o *Options, t *Target) error {
	keys, err := confirmed(o, t.HostKeys)
	if err != nil {
		return err
	}
	for _, k := range keys {
		pub, err := parsePublicKey(k.Line)
		if err != nil {
			return err
		}
		if err := pub.validate(e.runner); err != nil {
			return err
		}
	}
	text, err := knownHostsWith(context.Background(), e.runner, e.paths.KnownHosts(), t.HostID(), t.HostKeys, keys)
	if err != nil {
		return err
	}
	if err := e.change("核对单台主机信任", "信任 "+t.HostID()+" 的指纹", []string{e.paths.KnownHosts()}, func() error {
		return e.writeKnownHosts(text)
	}); err != nil {
		return err
	}
	e.Report.Add("主机信任", "PASS", t.HostID()+" / "+o.Get("fingerprint", "")+"；只写入已核对密钥。", "")
	return nil
}

func (e *Engine) test(o *Options, t *Target, key string) error {
	r := e.Report
	if err := e.verifyAlias(context.Background(), t); err != nil {
		return err
	}
	r.Add("有效配置", "PASS", fmt.Sprintf("%s@%s:%d", t.User, t.Ip, t.Port), "")
	reach := tcp(t.Ip, t.Port, tcpTimeout)
	if !reach.ok {
		r.Add("TCP", "FAIL", reach.detail, "先查目标网卡地址、实际服务监听、睡眠/VPN/防火墙/网络隔离。")
		r.Add("SSH 认证", "SKIP", "TCP 未通过，不尝试认证。", "")
		return nil
	}
	r.Add("TCP", "PASS", reach.detail, "")
	args := e.strictArgs(t.Alias, key, 5)
	identity, err := e.ssh(with(args, "whoami"), 25*time.Second)
	if err != nil {
		return err
	}
	if identity.ExitCode != 0 {
		r.Add("严格主机校验与公钥登录", "FAIL", identity.Stderr, "先查主机指纹，再查账号、公钥路径/ACL、密钥助手与服务日志。")
		return nil
	}
	r.Add("严格主机校验与公钥登录", "PASS", "已通过严格主机校验，并使用公钥完成非交互登录。", "")
	userMatches := whoamiMatchesUser(identity.Stdout, t.User)
	r.Add("whoami", passFail(userMatches), identity.Stdout, unless(userMatches, "登录账号与预期的 "+t.User+" 不一致。"))
	machine, err := e.ssh(with(args, "hostname"), 25*time.Second)
	if err != nil {
		return err
	}
	machineMatches := machine.ExitCode == 0 && (t.Computer == "" || strings.EqualFold(machine.Stdout, t.Computer))
	r.Add("hostname", passFail(machineMatches), outputOf(machine), unless(machineMatches, "确认目标电脑名与导出连接文件一致。"))
	if !userMatches || !machineMatches {
		return nil
	}
	e.testSFTP(o, args)
	if o.Has("check-codex") {
		result, err := e.ssh(with(args, "codex --version"), 25*time.Second)
		if err != nil {
			return err
		}
		r.Add("codex --version", passFail(result.ExitCode == 0), outputOf(result), unless(result.ExitCode == 0, "SSH 已通过，检查远端登录用户安装和非交互 PATH。"))
	}
	return nil
}

func lastSegment(s string) string { return s[strings.LastIndex(s, `\`)+1:] }

// normalizeAccountShortName extracts the short account name across Windows SAM ("HOST\user"),
// Git Bash / MSYS2 / Cygwin / Winbind ("HOST+user"), and UPN ("user@domain") formats.
func normalizeAccountShortName(s string) string {
	trimmed := strings.TrimSpace(s)
	if idx := strings.LastIndexAny(trimmed, `\+`); idx >= 0 {
		trimmed = trimmed[idx+1:]
	}
	if at := strings.IndexByte(trimmed, '@'); at > 0 {
		trimmed = trimmed[:at]
	}
	return trimmed
}

func whoamiMatchesUser(actualOutput, expectedUser string) bool {
	expected := strings.TrimSpace(expectedUser)
	if expected == "" {
		return true
	}
	actual := strings.TrimSpace(actualOutput)
	if strings.EqualFold(actual, expected) {
		return true
	}
	return strings.EqualFold(normalizeAccountShortName(actual), normalizeAccountShortName(expected))
}

func passFail(ok bool) string {
	if ok {
		return "PASS"
	}
	return "FAIL"
}

func unless(ok bool, remedy string) string {
	if ok {
		return ""
	}
	return remedy
}

func outputOf(r Result) string {
	if r.ExitCode == 0 {
		return r.Stdout
	}
	return r.Stderr
}

func (e *Engine) effective(s *sshdService, account *localAccount, peer string) (map[string]string, error) {
	name := userName()
	if account != nil {
		name = account.name
	}
	if peer == "" {
		peer = "127.0.0.1"
	}
	result, err := e.runner.Must("sshd 有效配置", s.exe, []string{"-T", "-f", s.config, "-C", "user=" + name + ",host=" + machineName() + ",addr=" + peer}, 20*time.Second, nil)
	if err != nil {
		return nil, err
	}
	return sshMap(result.Stdout), nil
}

var programDataToken = regexp.MustCompile(`(?i)__PROGRAMDATA__`)

func (e *Engine) keyFile(m map[string]string, account *localAccount) (string, error) {
	raw := strings.TrimSuffix(strings.TrimPrefix(m["authorizedkeysfile"], `"`), `"`)
	raw = strings.ReplaceAll(programDataToken.ReplaceAllLiteralString(raw, programData()), "/", `\`)
	if samePath(raw, e.host.adminKeysFile()) {
		return e.host.adminKeysFile(), nil
	}
	standard := []string{`.ssh\authorized_keys`, `%h\.ssh\authorized_keys`, `.ssh\authorized_keys .ssh\authorized_keys2`, `%h\.ssh\authorized_keys %h\.ssh\authorized_keys2`}
	if slices.Contains(standard, raw) && account.profile != "" {
		return filepath.Join(account.profile, ".ssh", "authorized_keys"), nil
	}
	return "", fail("非标准/多路径 AuthorizedKeysFile，停止自动写入：%s", raw)
}

func keyAllowed(file string, account *localAccount) []string {
	if strings.EqualFold(filepath.Base(file), "administrators_authorized_keys") {
		return []string{sidAdmins, sidSystem}
	}
	return []string{account.sid, sidAdmins, sidSystem}
}

func (e *Engine) deploy(effective map[string]string, account *localAccount, key *PublicKey) error {
	file, err := e.keyFile(effective, account)
	if err != nil {
		return err
	}
	if err := e.snap.track(file); err != nil {
		return err
	}
	existing, err := readTextOr(file, "")
	if err != nil {
		return err
	}
	if err := atomicWrite(file, mergeKey(existing, key)); err != nil {
		return err
	}
	allow := keyAllowed(file, account)
	if err := setACL(file, allow[0], allow, false); err != nil {
		return err
	}
	if samePath(file, e.prodAuthorizedKeysPath()) {
		e.syncProdKeyMetaFromFile(file, key.Fingerprint, LocalKey{
			Comment:     cmp.Or(key.Comment, key.Type),
			Source:      "manual",
			Added:       time.Now().Format("2006-01-02"),
			Fingerprint: key.Fingerprint,
			File:        filepath.Base(file),
		})
	}
	e.Report.Add("授权公钥与 ACL", "PASS", file+" / "+key.Fingerprint, "")
	return nil
}

func (e *Engine) serverCheck(o *Options) error {
	r := e.Report
	r.Add("本机身份", "INFO", r.Machine+" / "+r.User, "")
	r.Meta.Set("LocalIps", localIPs())
	elevated := isElevated()
	if elevated {
		r.Add("管理员权限", "PASS", "可读取受保护配置。", "")
	} else {
		r.Add("管理员权限", "WARN", "只读检查；受保护信息 UNKNOWN，配置需管理员。", "")
	}
	s, err := e.host.service()
	if err != nil {
		return err
	}
	if s == nil {
		r.Add("sshd", "FAIL", "未安装服务。", "目标端管理员运行 accept setup 的计划与配置。")
		return nil
	}
	port, err := portOf(o)
	if err != nil {
		return err
	}
	r.Add("sshd", passFail(s.state == 4), fmt.Sprintf("State=%d PID=%d StartType=%d / %s", s.state, s.pid, s.start, s.exe), "")
	r.Add("IPv4 监听", passFail(e.host.listens(s, port)), fmt.Sprintf("需由当前 sshd 服务 PID 对外监听 IPv4:%d。", port), "")
	if elevated {
		syntax, err := e.runner.Run(s.exe, []string{"-t", "-f", s.config}, 20*time.Second, nil)
		if err != nil {
			return err
		}
		detail := s.config
		if syntax.ExitCode != 0 {
			detail = syntax.Stderr
		}
		r.Add("sshd 配置语法", passFail(syntax.ExitCode == 0), detail, "")
		if syntax.ExitCode == 0 && o.Has("user") && o.Has("peer-ip") {
			if err := e.serverAccountRows(o, s); err != nil {
				return err
			}
		}
	} else {
		r.Add("服务配置/公钥 ACL", "UNKNOWN", "需要管理员读取受保护配置，不能据此判断密钥缺失。", "")
	}
	if summary, err := e.host.firewallSummary(); err != nil {
		r.Add("防火墙", "UNKNOWN", err.Error(), "")
	} else {
		r.Add("防火墙规则", "INFO", summary, "")
	}
	r.Add("端到端可达性", "UNKNOWN", "本机监听/规则不是 A→B 的连通证据，需在发起端 test。", "")
	r.Meta.Set("DefaultShell", e.host.defaultShell())
	return nil
}

func (e *Engine) serverAccountRows(o *Options, s *sshdService) error {
	r := e.Report
	account, err := e.host.account(o.Get("user", ""))
	if err != nil {
		return err
	}
	m, err := e.effective(s, account, o.Get("peer-ip", ""))
	if err != nil {
		return err
	}
	file, err := e.keyFile(m, account)
	if err != nil {
		return err
	}
	r.Add("目标账号", "PASS", fmt.Sprintf("%s / 管理员=%t / %s", account.name, account.admin, file), "")
	if isFile(file) {
		allow := keyAllowed(file, account)
		problems, err := aclIssues(file, allow, allow)
		if err != nil {
			return err
		}
		if len(problems) > 0 {
			r.Add("授权文件 ACL", "FAIL", strings.Join(problems, "；"), "")
		} else {
			r.Add("授权文件 ACL", "PASS", "复核通过。", "")
		}
		if o.Has("public-key-file") {
			text, err := readText(o.Get("public-key-file", ""))
			if err != nil {
				return err
			}
			key, err := parsePublicKey(text)
			if err != nil {
				return err
			}
			authorized, err := readText(file)
			if err != nil {
				return err
			}
			r.Add("控制端公钥", passFail(key.presentIn(authorized)), key.Fingerprint, "")
		}
	} else {
		r.Add("授权文件", "FAIL", "尚不存在。", "")
	}
	if m["pubkeyauthentication"] != "yes" {
		r.Add("公钥认证策略", "FAIL", "有效配置没有启用公钥认证。", "")
	}
	if m["forcecommand"] != "none" {
		r.Add("ForceCommand", "WARN", "检测到强制命令策略，可能无法运行通用命令。", "")
	}
	return nil
}

func (e *Engine) validateAndWrite(s *sshdService, text string) error {
	return validateAndWriteSshdConfigFile(context.Background(), s.config, text, localSandboxDir(), func(ctx context.Context, candidate string) error {
		res, err := e.runner.RunContext(ctx, s.exe, []string{"-t", "-f", candidate}, 20*time.Second, nil)
		_, checkErr := requireSuccess(res, err, "候选 sshd 配置校验")
		return checkErr
	})
}

func (e *Engine) ensureService() (*sshdService, error) {
	s, err := e.host.service()
	if err != nil {
		return nil, err
	}
	if s == nil {
		if err := e.snap.note("可能安装系统 OpenSSH 功能；恢复不会卸载。"); err != nil {
			return nil, err
		}
		if err := e.host.install(); err != nil {
			return nil, err
		}
		if s, err = e.host.service(); err != nil {
			return nil, err
		}
		if s == nil {
			return nil, errors.New("安装后未发现 sshd。")
		}
	}
	if !isFile(s.config) {
		if err := e.host.start(false, false); err != nil {
			return nil, err
		}
		return e.host.mustService()
	}
	return s, nil
}

// serviceNote records the service state before a change (file restore does not undo installs or start types).
func (e *Engine) serviceNote() (bool, error) {
	s, err := e.host.service()
	if err != nil {
		return false, err
	}
	state, start := "", ""
	if s != nil {
		state, start = strconv.Itoa(int(s.state)), strconv.Itoa(int(s.start))
	}
	return s != nil && s.state == 4, e.snap.note(fmt.Sprintf("原服务状态=%s，启动类型=%s；文件恢复不卸载组件或恢复启动类型。", state, start))
}

func (e *Engine) serverSetup(o *Options) error {
	if err := requireAdmin(); err != nil {
		return err
	}
	peer, err := o.Need("peer-ip")
	if err != nil {
		return err
	}
	port, err := portOf(o)
	if err != nil {
		return err
	}
	user, err := o.Need("user")
	if err != nil {
		return err
	}
	account, err := e.host.account(user)
	if err != nil {
		return err
	}
	key, err := e.readPublicKey(o)
	if err != nil {
		return err
	}
	if err := e.begin("本机 SSH 服务与单个控制端公钥", "允许 "+peer+" 用公钥登录本机账号 "+account.name); err != nil {
		return err
	}
	wasRunning, err := e.serviceNote()
	if err != nil {
		return err
	}
	return e.guarded(wasRunning, func() error {
		s, err := e.ensureService()
		if err != nil {
			return err
		}
		if err := e.snap.track(s.config); err != nil {
			return err
		}
		original, err := readText(s.config)
		if err != nil {
			return err
		}
		if err := e.validateAndWrite(s, serverConfig(dropStaleListen(original, localIPs()), port)); err != nil {
			return err
		}
		effective, err := e.effective(s, account, peer)
		if err != nil {
			return err
		}
		if effective["pubkeyauthentication"] != "yes" || effective["forcecommand"] != "none" {
			return errors.New("Match/Include 公钥认证或 ForceCommand 策略阻止自动配置；保留策略并停止。")
		}
		if err := e.deploy(effective, account, key); err != nil {
			return err
		}
		if err := e.ensureRule(ruleName(peer, port), peer, port); err != nil {
			return err
		}
		if err := e.restartAndListen(port); err != nil {
			return err
		}
		e.Report.Add("本机配置", "PASS", fmt.Sprintf("sshd 自动启动，IPv4:%d 正在监听；仅部署当前公钥。", port), "")
		e.Report.Add("防火墙与账号策略", "WARN", "新增专用规则仅允许指定 PeerIp；旧宽泛规则/组织策略保持原样，不代表已限制全部来源。最终需发起端认证验证。", "")
		return nil
	})
}

func (e *Engine) ensureRule(rule, ip string, port int) error {
	created, err := e.host.ensureRule(rule, ip, port)
	if err != nil || !created {
		return err
	}
	e.snap.manifest.CreatedRules = append(e.snap.manifest.CreatedRules, rule)
	return e.snap.save()
}

func (e *Engine) restartAndListen(port int) error {
	if err := e.host.start(true, true); err != nil {
		return err
	}
	s, err := e.host.mustService()
	if err != nil {
		return err
	}
	if s.state != 4 || !e.host.listens(s, port) {
		return errors.New("重启后未发现实际 sshd PID 对外监听预期 IPv4 端口。")
	}
	return nil
}

func (e *Engine) serviceHostKeys(s *sshdService) ([]HostKey, error) {
	// Keep every hostkey line; always pass -C for OpenSSH 7.7/8.1 Match Group compatibility.
	raw, err := e.runner.Must("读取有效主机密钥路径", s.exe, []string{"-T", "-f", s.config, "-C", "user=" + userName() + ",host=" + machineName() + ",addr=127.0.0.1"}, 20*time.Second, nil)
	if err != nil {
		return nil, err
	}
	var keys []HostKey
	for _, line := range strings.Split(raw.Stdout, "\n") {
		line = jsTrim(line)
		separator := strings.IndexAny(line, " \t")
		if separator < 0 || !strings.EqualFold(line[:separator], "hostkey") {
			continue
		}
		rest := line[separator:]
		file := strings.TrimSuffix(strings.TrimPrefix(jsTrim(rest), `"`), `"`)
		file = programDataToken.ReplaceAllLiteralString(file, programData()) + ".pub"
		if !isFile(file) {
			continue
		}
		text, err := readText(file)
		if err != nil {
			return nil, err
		}
		fields := strings.Fields(text)
		if len(fields) > 0 && (fields[0] == "ssh-dss" || fields[0] == "ssh-mldsa44-ed25519@openssh.com") {
			continue
		}
		pub, err := parsePublicKey(text)
		if err != nil {
			return nil, err
		}
		if err := pub.validate(e.runner); err != nil {
			return nil, err
		}
		keys = append(keys, HostKey{pub.Line, pub.Fingerprint})
	}
	if len(keys) == 0 {
		return nil, errors.New("未读取到有效主机公钥。")
	}
	return keys, nil
}

// probeAuthMethods asks which auth methods the server offers before any credential is sent (-v +
// PreferredAuthentications=none). ok=false when ssh is missing or the line is absent.
func (e *Engine) probeAuthMethods(ip string, port int, user, knownHosts string) (string, bool) {
	return e.probeAuthMethodsContext(context.Background(), ip, port, user, knownHosts)
}

func (e *Engine) probeAuthMethodsContext(ctx context.Context, ip string, port int, user, knownHosts string) (string, bool) {
	args := []string{"-v", "-F", "none", "-o", "BatchMode=yes", "-o", "PreferredAuthentications=none", "-o", "ConnectTimeout=5", "-o", "UpdateHostKeys=no"}
	if knownHosts != "" {
		args = append(args, "-o", "StrictHostKeyChecking=yes", "-o", "UserKnownHostsFile="+knownHosts, "-o", "GlobalKnownHostsFile="+knownHosts)
	} else {
		args = append(args, "-o", "StrictHostKeyChecking=no", "-o", "UserKnownHostsFile=NUL", "-o", "GlobalKnownHostsFile=NUL")
	}
	args = append(args, "-p", strconv.Itoa(port), "-l", user, dialHost(ip), "exit")
	probe, err := e.sshContext(ctx, args, 15*time.Second)
	if err != nil {
		return "", false
	}
	return authMethodsFrom(probe.Stderr)
}

func (e *Engine) serve(o *Options) error {
	if err := requireAdmin(); err != nil {
		return err
	}
	port, err := portOf(o)
	if err != nil {
		return err
	}
	peer := o.Get("peer-ip", "")
	if err := e.begin("启动本机 SSH 服务", fmt.Sprintf("开启本机 SSH 服务（端口 %d）", port)); err != nil {
		return err
	}
	wasRunning, err := e.serviceNote()
	if err != nil {
		return err
	}
	return e.guarded(wasRunning, func() error { return e.serveSteps(port, peer) })
}

func (e *Engine) serveSteps(port int, peer string) error {
	r := e.Report
	s, err := e.ensureService()
	if err != nil {
		return err
	}
	if err := e.snap.track(s.config); err != nil {
		return err
	}
	original, err := readText(s.config)
	if err != nil {
		return err
	}
	listen := dropStaleListen(original, localIPs())
	if listen != original {
		r.Add("ListenAddress", "WARN", "已注释不属于本机网卡的监听地址（常见于克隆镜像或换 IP），否则 sshd 无法启动。", "")
	}
	hadTemp := hasTempPassword(listen)
	updated := serverConfig(dropTempPassword(listen), port)
	if err := e.validateAndWrite(s, updated); err != nil {
		return err
	}
	effective, err := e.effective(s, nil, "")
	if err != nil {
		return err
	}
	if effective["pubkeyauthentication"] != "yes" {
		return errors.New("Match/Include 策略关闭了公钥认证；保留策略并停止。")
	}
	password := "on"
	if hadTemp || !effectiveAllowsPassword(effective) || hasPasswordRestriction(updated) {
		if err := e.validateAndWrite(s, enableTempPassword(updated)); err != nil {
			return err
		}
		if effective, err = e.effective(s, nil, ""); err != nil {
			return err
		}
		if effectiveAllowsPassword(effective) {
			password = "temp"
		} else {
			if err := e.validateAndWrite(s, updated); err != nil {
				return err
			}
			password = "off"
		}
	}
	if err := e.ensureRule(ruleName(peer, port), cmp.Or(peer, "Any"), port); err != nil {
		return err
	}
	if err := e.restartAndListen(port); err != nil {
		return err
	}
	if s, err = e.host.mustService(); err != nil {
		return err
	}
	liveMethods, live := "", false
	if s.exe != "fixture-sshd" {
		probeIP := "127.0.0.1"
		if !tcp("127.0.0.1", port, tcpTimeout).ok {
			if ips := localIPs(); len(ips) > 0 {
				probeIP = ips[0]
			}
		}
		liveMethods, live = e.probeAuthMethods(probeIP, port, userName(), "")
		if live && !supportsPassword(liveMethods) {
			if password == "on" {
				if err := e.validateAndWrite(s, enableTempPassword(updated)); err != nil {
					return err
				}
				if err := e.host.start(true, true); err != nil {
					return err
				}
				if s, err = e.host.mustService(); err != nil {
					return err
				}
				liveMethods, live = e.probeAuthMethods(probeIP, port, userName(), "")
			}
			password = "off"
			if live && supportsPassword(liveMethods) {
				password = "temp"
			}
		}
	}
	r.Add("SSH 服务", "PASS", fmt.Sprintf("sshd 自动启动，IPv4:%d 正在监听；防火墙允许 %s。", port, cmp.Or(peer, "任意来源")), "")
	suffix := ""
	if live {
		suffix = "（本机握手实测开放认证：" + liveMethods + "）"
	}
	switch password {
	case "temp":
		r.Add("密码登录", "WARN", "本机 sshd 原本限制了密码登录（含顶层、Match 段或 AuthenticationMethods），已临时开启，供发起端输入一次密码；connect link 装好公钥后会自动关回。"+suffix, "")
	case "on":
		r.Add("密码登录", "PASS", "服务端允许密码与公钥认证。"+suffix, "")
	default:
		only := ""
		if live {
			only = "（实测仅允许：" + liveMethods + "）"
		}
		r.Add("密码登录", "FAIL", "sshd 启动后仍拒绝密码登录"+only+"，发起端无法用密码首次连接。",
			"检查 "+s.config+" 及其 Include 子配置文件中的 Match / AuthenticationMethods 策略，或改用 accept setup/export 公钥交接流程。")
	}
	var filters []string
	for _, k := range []string{"allowusers", "denyusers", "allowgroups", "denygroups"} {
		if v := effective[k]; jsTrim(v) != "" && v != "none" {
			filters = append(filters, k+"="+v)
		}
	}
	if len(filters) > 0 {
		r.Add("账号访问限制", "WARN", "当前 sshd 配置了账号白名单/黑名单："+strings.Join(filters, "；"), "确认待登录的 Windows 账号在允许范围内。")
	}
	keys, err := e.serviceHostKeys(s)
	if err != nil {
		return err
	}
	for _, k := range keys {
		r.Add("主机指纹", "INFO", keyTypeOf(k)+" "+k.Fingerprint, "")
	}
	next := fmt.Sprintf("ssh-easy-link connect link --host <%s> --user %s --apply", strings.Join(localIPs(), " / "), userName())
	r.Meta.Set("NextCommand", next)
	r.Add("下一步", "INFO", "在发起端运行 "+next+"，输入一次密码。", "")
	return nil
}

func keyTypeOf(k HostKey) string {
	if p, err := parsePublicKey(k.Line); err == nil {
		return p.Type
	}
	return ""
}

func (e *Engine) exportTarget(o *Options) error {
	if err := requireAdmin(); err != nil {
		return err
	}
	s, err := e.host.mustService()
	if err != nil {
		return err
	}
	user, err := o.Need("user")
	if err != nil {
		return err
	}
	account, err := e.host.account(user)
	if err != nil {
		return err
	}
	peer, err := o.Need("peer-ip")
	if err != nil {
		return err
	}
	m, err := e.effective(s, account, peer)
	if err != nil {
		return err
	}
	port, _ := portOf(o)
	t := newTarget(o.Get("alias", ""), o.Get("local-ip", ""), port, account.name)
	t.Computer = machineName()
	created := time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
	t.Created = &created
	keys, err := e.serviceHostKeys(s)
	if err != nil {
		return err
	}
	for _, k := range keys {
		t.HostKeys = append(t.HostKeys, k)
		e.Report.Add("主机指纹", "INFO", keyTypeOf(k)+" "+k.Fingerprint, "")
	}
	if s.state != 4 || !e.host.listens(s, t.Port) || m["pubkeyauthentication"] != "yes" {
		return errors.New("服务、监听或公钥策略不满足导出条件；先完成本机配置。")
	}
	out, err := o.Need("out-file")
	if err != nil {
		return err
	}
	if err := createNew(out, Encode(t)); err != nil {
		return err
	}
	e.Report.Meta.Set("ExportFile", absPath(out))
	e.Report.Add("目标导出", "PASS", "已导出主机公钥与单个目标参数；在发起端从可信渠道核对指纹。", "")
	return nil
}

func (e *Engine) linkTarget(o *Options) (*Target, error) {
	ip, err := o.Need("host")
	if err != nil {
		return nil, err
	}
	user, err := o.Need("user")
	if err != nil {
		return nil, err
	}
	port, err := portOf(o)
	if err != nil {
		return nil, err
	}
	t := newTarget(o.Get("alias", "win-"+strings.ReplaceAll(ip, ".", "-")), ip, port, user)
	return t, validateTarget(t)
}

func (e *Engine) scanHostKeys(t *Target) ([]HostKey, error) {
	return e.scanHostKeysContext(context.Background(), t)
}

func parseScannedHostKeyLines(text string) ([]HostKey, error) {
	var keys []HostKey
	for _, raw := range strings.Split(text, "\n") {
		line := jsTrim(raw)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		cols := strings.Fields(line)
		if len(cols) < 3 || cols[1] == "ssh-dss" {
			continue
		}
		hk, err := parsePublicKey(cols[1] + " " + cols[2])
		if err != nil {
			return nil, err
		}
		if !slices.ContainsFunc(keys, func(k HostKey) bool { return k.Fingerprint == hk.Fingerprint }) {
			keys = append(keys, HostKey{hk.Line, hk.Fingerprint})
		}
	}
	return keys, nil
}

// fallbackScanHostKeysViaSSH recovers host keys via ssh.exe StrictHostKeyChecking=accept-new into an isolated
// temporary known_hosts file when Win11 ssh-keyscan.exe 9.5p2 aborts with "unsupported KEX method sntrup761x25519-sha512@openssh.com"
// against OpenSSH 9.9+/10.x targets.
func (e *Engine) fallbackScanHostKeysViaSSH(ctx context.Context, t *Target) ([]HostKey, error) {
	tempKnown := filepath.Join(os.TempDir(), "ssh-link-scan-"+hex32())
	defer os.Remove(tempKnown)
	args := []string{
		"-F", "none",
		"-o", "BatchMode=yes",
		"-o", "StrictHostKeyChecking=accept-new",
		"-o", "HashKnownHosts=no",
		"-o", "UpdateHostKeys=no",
		"-o", "UserKnownHostsFile=" + quotePath(tempKnown),
		"-o", "GlobalKnownHostsFile=" + os.DevNull,
		"-o", "PreferredAuthentications=none",
		"-o", "ConnectTimeout=5",
		"-p", strconv.Itoa(t.Port),
		"-l", "probe",
		dialHost(t.Ip),
		"exit",
	}
	if _, err := e.sshContext(ctx, args, 15*time.Second); err != nil {
		return nil, err
	}
	raw, err := os.ReadFile(tempKnown)
	if err != nil {
		return nil, err
	}
	return parseScannedHostKeyLines(string(raw))
}

func (e *Engine) scanHostKeysContext(ctx context.Context, t *Target) ([]HostKey, error) {
	keyscan, err := findTool("ssh-keyscan")
	if err != nil {
		return nil, err
	}
	scan, err := e.runner.RunContext(ctx, keyscan, []string{"-p", strconv.Itoa(t.Port), "-T", "5", dialHost(t.Ip)}, 30*time.Second, nil)
	if err != nil {
		return nil, err
	}
	keys, err := parseScannedHostKeyLines(scan.Stdout)
	if err != nil {
		return nil, err
	}
	if len(keys) == 0 && ctx.Err() == nil {
		if fallbackKeys, fbErr := e.fallbackScanHostKeysViaSSH(ctx, t); fbErr == nil && len(fallbackKeys) > 0 {
			return fallbackKeys, nil
		}
	}
	if len(keys) == 0 {
		return nil, errors.New("未读取到目标主机公钥：" + scan.Stderr)
	}
	return keys, nil
}

// ensureKey makes sure the key pair exists (creating a passphrase-less one if missing) and returns the public key.
func (e *Engine) ensureKey(key string) (*PublicKey, error) {
	if !isFile(key) {
		if err := e.createKey(key); err != nil {
			return nil, err
		}
		e.Report.Add("专用密钥", "PASS", "已生成无口令 Ed25519 密钥并限制私钥 ACL；私钥不导出。", "")
	}
	return e.loadPublicKey(key + ".pub")
}

var (
	permissionDenied = regexp.MustCompile(`(?i)Permission denied`)
	droppedLogin     = regexp.MustCompile(`(?i)Connection closed|timed out|Timeout before authentication|Connection reset`)
)

// passwordInstall is the single password login: OpenSSH prompts on its own console, the remote script
// installs our key and tightens the ACL. It returns the remote result, or nil after adding the FAIL row.
func (e *Engine) passwordInstall(t *Target, key string, pub *PublicKey, stage string) (map[string]any, error) {
	r := e.Report
	temp := filepath.Join(os.TempDir(), "ssh-link-known-"+hex32())
	login, err := func() (Result, error) {
		defer os.Remove(temp)
		var lines strings.Builder
		for _, k := range t.HostKeys {
			line, err := hostLine(t.HostID(), k.Line)
			if err != nil {
				return Result{}, err
			}
			lines.WriteString(line + "\n")
		}
		if err := createNew(temp, lines.String()); err != nil {
			return Result{}, err
		}
		known := quotePath(temp)
		offered, ok := e.probeAuthMethods(t.Ip, t.Port, t.User, known)
		if ok && !supportsPassword(offered) {
			r.Add("远端密码登录检查", "FAIL", fmt.Sprintf("目标电脑 %s 当前拒绝密码登录（服务端仅允许：%s），无法通过输入密码打通。", t.HostID(), offered),
				"请先在目标电脑管理员终端运行 ssh-easy-link accept serve --apply 临时开启密码登录；若组织严禁密码登录，请改用公钥交接流程。")
			return Result{ExitCode: -2}, nil
		}
		if ok {
			r.Add("远端密码登录检查", "PASS", "服务端已开放密码登录（"+offered+"）。", "")
		}
		if os.Stderr != nil {
			fmt.Fprintf(os.Stderr, "\n>>> 请输入 %s@%s 的 Windows 登录密码（输入时不显示字符，输完按回车，全程只需这一次）：\n", t.User, t.Ip)
		}
		ssh, err := findTool("ssh")
		if err != nil {
			return Result{}, err
		}
		interactiveTimeout := 300 * time.Second
		if rawMs := os.Getenv("SSH_EASY_LINK_INTERACTIVE_TIMEOUT_MS"); rawMs != "" {
			if ms, convErr := strconv.Atoi(rawMs); convErr == nil && ms > 0 {
				interactiveTimeout = time.Duration(ms) * time.Millisecond
			}
		}
		return e.runner.RunInteractive(ssh, []string{"-F", "none", "-o", "UserKnownHostsFile=" + known, "-o", "GlobalKnownHostsFile=" + known,
			"-o", "StrictHostKeyChecking=yes", "-o", "UpdateHostKeys=no", "-o", "ConnectTimeout=10", "-o", "NumberOfPasswordPrompts=3",
			"-o", "IdentitiesOnly=yes", "-o", "PreferredAuthentications=publickey,keyboard-interactive,password", "-i", key, "-p", strconv.Itoa(t.Port), "-l", t.User, t.Ip,
			encodedCommand(remoteScript(pub))}, interactiveTimeout)
	}()
	if err != nil {
		var te *TimeoutError
		if errors.As(err, &te) {
			r.Add(stage, "FAIL", "等待输入密码超时，本次连接已自动中止（尚未验证密码）。", "重新运行同一条命令，再输入一次目标电脑的登录密码即可。")
			return nil, nil
		}
		return nil, err
	}
	if login.ExitCode == -2 {
		return nil, nil
	}
	outcome, err := remoteResult(login.Stdout)
	if err != nil {
		return nil, err
	}
	if login.ExitCode != 0 || outcome.result == nil {
		switch {
		case outcome.hasError:
			r.Add(stage, "FAIL", "密码验证已通过，但远端写入公钥或权限失败："+outcome.errText,
				`确认目标账号具有修改其授权公钥文件的权限，并查看目标机 C:\ProgramData\ssh\sshd_config 的 AuthorizedKeysFile 配置。`)
		case !permissionDenied.MatchString(login.Stderr) && droppedLogin.MatchString(login.Stderr):
			r.Add(stage, "FAIL", fmt.Sprintf("等待输入密码超时，远端已断开本次连接（尚未验证密码，ssh 退出码 %d）。", login.ExitCode), "重新运行同一条命令，再输入一次目标电脑的 Windows 登录密码即可。")
		default:
			r.Add(stage, "FAIL", fmt.Sprintf("密码验证未通过（ssh 退出码 %d）：目标电脑 %s 拒绝了账号 %s 的登录密码。", login.ExitCode, t.Ip, t.User),
				fmt.Sprintf(`1) 核对 %s 在目标电脑 %s 上的 Windows 登录密码；2) 确认 %s 是该机有效登录账号（域账号请写 域名\账号 或 账号@域名）。`, t.User, t.Ip, t.User))
		}
		return nil, nil
	}
	remote := outcome.result
	added := "公钥已存在"
	if truthy(remote, "Added") {
		added = "已追加公钥"
	}
	r.Add(stage, "PASS", fmt.Sprintf("%s / 管理员=%s / %s / %s；ACL 已收紧。", field(remote, "User"), field(remote, "Admin"), field(remote, "File"), added), "")
	return remote, nil
}

func (e *Engine) link(o *Options) error {
	r := e.Report
	t, err := e.linkTarget(o)
	if err != nil {
		return err
	}
	key := e.key(o)
	pub, err := e.ensureKey(key)
	if err != nil {
		return err
	}
	reach := tcp(t.Ip, t.Port, tcpTimeout)
	if !reach.ok {
		r.Add("TCP", "FAIL", reach.detail, "先在目标电脑用管理员运行 ssh-easy-link accept serve --apply 启动 SSH 服务，再核对 IP 与网络。")
		return nil
	}
	r.Add("TCP", "PASS", reach.detail, "")
	if t.HostKeys, err = e.scanHostKeys(t); err != nil {
		return err
	}
	if o.Has("fingerprint") {
		if t.HostKeys, err = confirmed(o, t.HostKeys); err != nil {
			return err
		}
		r.Add("主机指纹", "PASS", "与指定指纹一致："+o.Get("fingerprint", ""), "")
	} else {
		shown := make([]string, len(t.HostKeys))
		for i, k := range t.HostKeys {
			shown[i] = keyTypeOf(k) + " " + k.Fingerprint
		}
		r.Add("主机指纹", "WARN", "首次信任："+strings.Join(shown, " / "), "要防中间人，在目标电脑核对该指纹，或下次带 --fingerprint。")
	}
	// Check before the password is typed that the scanned keys fit known_hosts ...
	if _, err := knownHostsWith(context.Background(), e.runner, e.paths.KnownHosts(), t.HostID(), t.HostKeys, t.HostKeys); err != nil {
		return err
	}
	remote, err := e.passwordInstall(t, key, pub, "密码登录并写入公钥")
	if err != nil || remote == nil {
		return err
	}
	// ... and compute the text again afterwards: the login can wait minutes, and other programs may have changed it.
	knownText, err := knownHostsWith(context.Background(), e.runner, e.paths.KnownHosts(), t.HostID(), t.HostKeys, t.HostKeys)
	if err != nil {
		return err
	}
	if c, ok := remote["Computer"].(string); ok {
		t.Computer = c
	}
	text, err := e.configText()
	if err != nil {
		return err
	}
	config, err := clientConfig(text, t, key)
	if err != nil {
		return err
	}
	if err := e.change("账号密码一键打通", "配对「"+t.Alias+"」", []string{e.paths.KnownHosts(), e.paths.Config()}, func() error {
		if err := e.writeKnownHosts(knownText); err != nil {
			return err
		}
		return e.writeClientConfig(config, t)
	}); err != nil {
		return err
	}
	r.Add("本机信任与别名", "PASS", "已写入 known_hosts 与 config；之后直接 ssh "+t.Alias+"。", "")
	r.Meta.Set("Alias", t.Alias)
	r.Meta.Set("TargetEndpoint", fmt.Sprintf("%s (%s:%d)", t.Computer, t.Ip, t.Port))
	if err := e.test(o, t, key); err != nil {
		return err
	}
	return e.closeTempPassword(t, key, remote)
}

func (e *Engine) closeTempPassword(t *Target, key string, remote map[string]any) error {
	r := e.Report
	const stage = "关闭临时密码登录"
	if !truthy(remote, "Admin") {
		r.Add(stage, "WARN", "目标账号不是管理员，无法检查或关闭 accept serve 临时开启的密码登录。", "在目标电脑管理员终端删除 sshd_config 顶部 ssh-link temp-password 两行并重启 sshd。")
		return nil
	}
	if !truthy(remote, "TempPassword") {
		return nil
	}
	if r.hasState("FAIL") {
		r.Add(stage, "WARN", "公钥登录未通过，暂时保留密码登录以便排查。", "修复后重跑 connect link。")
		return nil
	}
	restore, err := e.ssh(with(e.strictArgs(t.Alias, key, 5), encodedCommand(restorePasswordScript)), 60*time.Second)
	if err != nil {
		return err
	}
	outcome, _ := remoteResult(restore.Stdout)
	if restore.ExitCode != 0 || outcome.result == nil {
		r.Add(stage, "WARN", jsTrim(fmt.Sprintf("恢复脚本失败（退出码 %d）：%s", restore.ExitCode, restore.Stderr)), "在目标电脑管理员终端删除 sshd_config 顶部 ssh-link temp-password 两行并重启 sshd。")
		return nil
	}
	// sshd restarts asynchronously; wait until it advertises key-only auth, then prove the key still works.
	for i := 0; i < 10; i++ {
		time.Sleep(3 * time.Second)
		probe, err := e.ssh([]string{"-F", e.paths.Config(), "-o", "UserKnownHostsFile=" + quotePath(e.paths.KnownHosts()), "-v", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
			"-o", "PreferredAuthentications=none", "-o", "ConnectTimeout=5", t.Alias, "exit"}, 20*time.Second)
		if err != nil {
			return err
		}
		// keyboard-interactive is the password prompt on Windows, so it counts as "still open" too.
		methods, ok := authMethodsFrom(probe.Stderr)
		if !ok || supportsPassword(methods) {
			continue
		}
		who, err := e.ssh(with(e.strictArgs(t.Alias, key, 5), "whoami"), 25*time.Second)
		if err != nil {
			return err
		}
		if who.ExitCode == 0 {
			r.Add(stage, "PASS", "sshd 已重启，只接受公钥，公钥登录复测通过。", "")
		} else {
			r.Add(stage, "FAIL", "sshd 重启后公钥登录失败："+who.Stderr, "在目标电脑查看 OpenSSH/Operational 日志与 sshd_config。")
		}
		return nil
	}
	r.Add(stage, "WARN", "30 秒内未确认 sshd 已停止提供密码登录。", "稍后运行 ssh -v "+t.Alias+" 查看 Authentications that can continue；仍含 password 时在目标电脑重启 sshd。")
	return nil
}

func (e *Engine) rollback(restart bool) {
	if e.snap == nil {
		return
	}
	err := restoreFiles(&e.snap.manifest, e.snap.directory)
	for _, rule := range e.snap.manifest.CreatedRules {
		if err == nil {
			err = e.host.removeRule(rule)
		}
	}
	if err == nil && restart {
		err = e.host.start(true, false)
	}
	if err != nil {
		e.Report.Add("回退失败", "FAIL", err.Error(), "检查备份 manifest 和实际服务/规则，不要假定已恢复。")
		return
	}
	e.Report.Add("文件回退", "WARN", "已恢复记录文件/ACL及新增规则；系统功能/启动类型不自动回退，新目录可能保留。", "")
}

func (e *Engine) inspectRestoreManifest(m *manifest) (bool, error) {
	if m.MachinePath != nil {
		return true, usage("请使用 accept restore 恢复系统 Path。").withField("manifest")
	}
	adminPaths, userPaths, err := e.platform.ManagedRestorePaths(e)
	if err != nil {
		return false, err
	}
	needsAdmin := len(m.CreatedRules) > 0
	var firstErr error
	for _, f := range m.Files {
		isClient := samePath(f.Path, e.paths.Config()) || samePath(f.Path, e.paths.KnownHosts())
		isUser := f.Path == shellFile(e.paths) || slices.ContainsFunc(userPaths, func(p string) bool { return samePath(f.Path, p) })
		isAdmin := slices.ContainsFunc(adminPaths, func(p string) bool { return samePath(f.Path, p) })
		if !isClient && !isUser {
			needsAdmin = true
		}
		if !isClient && !isUser && !isAdmin && firstErr == nil {
			firstErr = errors.New("备份包含非受管路径，拒绝恢复。")
		}
	}
	for _, rule := range m.CreatedRules {
		if !rulePattern.MatchString(rule) && firstErr == nil {
			firstErr = errors.New("备份含未知规则。")
		}
	}
	return needsAdmin, firstErr
}

func (e *Engine) loadRestore(file string) (*manifest, string, error) {
	full := absPath(file)
	root := absPath(e.paths.Backups()) + string(filepath.Separator)
	if !strings.HasPrefix(strings.ToLower(full), strings.ToLower(root)) || filepath.Base(full) != "manifest.json" {
		return nil, "", usage("只恢复当前操作员的本工具备份 manifest。").withField("manifest")
	}
	if err := noLinks(full); err != nil {
		return nil, "", err
	}
	m, err := readManifest(full)
	if err != nil {
		return nil, "", err
	}
	dir := filepath.Dir(full)
	if err := validateManifest(m, dir); err != nil {
		return nil, "", err
	}
	if m.MachinePath != nil {
		return m, dir, nil
	}
	needsAdmin, err := e.inspectRestoreManifest(m)
	if err != nil {
		return nil, "", err
	}
	if needsAdmin {
		e.needsAdmin = true
		if err := requireAdmin(); err != nil {
			return nil, "", err
		}
	}
	return m, dir, nil
}

func (e *Engine) checkRestoreLockout(m *manifest, dir string) (bool, error) {
	cfgPath, keyPath, err := e.platform.InboundAuthPaths(e)
	if err != nil {
		return false, err
	}
	findTracked := func(target string) *manifestFile {
		if target == "" {
			return nil
		}
		for i := range m.Files {
			if samePath(m.Files[i].Path, target) {
				return &m.Files[i]
			}
		}
		return nil
	}
	cfgEntry := findTracked(cfgPath)
	keyEntry := findTracked(keyPath)
	if cfgEntry == nil && keyEntry == nil {
		return false, nil
	}

	var postCfgText string
	switch {
	case cfgEntry != nil && cfgEntry.Existed:
		raw, rErr := os.ReadFile(filepath.Join(dir, cfgEntry.Copy))
		if rErr != nil {
			return false, rErr
		}
		postCfgText = string(raw)
	case cfgEntry != nil && !cfgEntry.Existed:
		postCfgText = ""
	case cfgPath != "":
		raw, rErr := readTextOr(cfgPath, "")
		if rErr != nil && !errors.Is(rErr, os.ErrPermission) {
			return false, rErr
		}
		postCfgText = raw
	}
	if parseSshdPasswordLogin(postCfgText) {
		return false, nil
	}

	postKeys := 0
	switch {
	case keyEntry != nil && keyEntry.Existed:
		raw, rErr := os.ReadFile(filepath.Join(dir, keyEntry.Copy))
		if rErr != nil {
			return false, rErr
		}
		postKeys = len(parseAuthorizedKeysList(string(raw), filepath.Base(keyPath), nil, ""))
	case keyEntry != nil && !keyEntry.Existed:
		postKeys = 0
	case keyPath != "" && exists(keyPath):
		raw, rErr := readSandboxProtectedText(keyPath)
		if rErr == nil {
			postKeys = len(parseAuthorizedKeysList(raw, filepath.Base(keyPath), nil, ""))
		} else if errors.Is(rErr, os.ErrPermission) {
			postKeys = len(loadProdKeyMeta(e.paths))
		} else {
			return false, rErr
		}
	}
	return postKeys == 0, nil
}

func (e *Engine) reportRestoreLockout() {
	e.Report.Add("恢复", "FAIL", restoreLockoutMessage, "")
	e.Report.Meta.Set("needsAdmin", e.needsAdmin)
	e.Report.Meta.Set("reason", "NO_AUTHORIZED_KEYS")
}

func (e *Engine) restore(o *Options) error {
	file, err := o.Need("manifest")
	if err != nil {
		return err
	}
	m, dir, err := e.loadRestore(file)
	if err != nil {
		return err
	}
	if m.MachinePath != nil {
		_, err = e.restoreMachinePath(o, m.MachinePath, true)
		return err
	}
	blocked, lockErr := e.checkRestoreLockout(m, dir)
	if lockErr != nil {
		return lockErr
	}
	if blocked {
		e.reportRestoreLockout()
		return nil
	}
	if err := e.begin("恢复之前的现状", "恢复备份 "+filepath.Base(dir)); err != nil {
		return err
	}
	for _, f := range m.Files {
		if err := e.snap.track(f.Path); err != nil {
			return err
		}
	}
	if err := restoreFiles(m, dir); err != nil {
		return err
	}
	if _, err := e.platform.AfterRestore(e, m); err != nil {
		return err
	}
	e.Report.Add("恢复", "PASS", "文件/ACL及该次新增规则已恢复；恢复前状态已另存。未卸载功能或恢复启动类型。", "")
	return nil
}
