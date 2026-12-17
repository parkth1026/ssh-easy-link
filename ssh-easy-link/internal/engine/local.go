package engine

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

const defaultSandboxSshdConfig = "Port 22\r\nPubkeyAuthentication yes\r\nPasswordAuthentication yes\r\nAuthorizedKeysFile __PROGRAMDATA__/ssh/administrators_authorized_keys\r\n"

const (
	revokeLastKeyLockoutMessage = "当前已关闭密码登录，删除最后一把免密钥匙后任何电脑都无法连入本机。请先开启密码登录或添加新钥匙。"
	restoreLockoutMessage       = "恢复这份备份后本机将既无免密钥匙、也未开启密码登录，任何电脑都无法连入本机。请先开启密码登录或保留至少一把钥匙。"
)

const firewallPeersScript = `$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
try {
  $p=$env:SSH_LINK_FIREWALL_M4_INPUT|ConvertFrom-Json
  $ra=if(@($p.Peers).Count -gt 0){[string[]]@($p.Peers)}else{@('Any')}
  $r=Get-NetFirewallRule -Name $p.Name -ErrorAction SilentlyContinue
  if($r){
    Set-NetFirewallRule -Name $p.Name -Enabled True -Direction Inbound -Action Allow -Protocol TCP -LocalPort $p.Port -RemoteAddress $ra -Profile Any|Out-Null
    @{Created=$false}|ConvertTo-Json -Compress
  } else {
    New-NetFirewallRule -Name $p.Name -DisplayName ('SSH Link port '+$p.Port) -Enabled True -Direction Inbound -Action Allow -Protocol TCP -LocalPort $p.Port -RemoteAddress $ra -Profile Any|Out-Null
    @{Created=$true}|ConvertTo-Json -Compress
  }
} catch { [Console]::Error.WriteLine($_.Exception.Message);exit 1 }`

var (
	sandboxKeyMu   sync.Mutex
	sandboxStateMu sync.Mutex
	prodKeyMetaMu  sync.Mutex
)

type LocalIP struct {
	Addr      string `json:"addr"`
	Label     string `json:"label"`
	Preferred bool   `json:"preferred"`
}

type LocalService struct {
	Installed bool   `json:"installed"`
	Running   bool   `json:"running"`
	Autostart *bool  `json:"autostart,omitempty"`
	Port      int    `json:"port"`
	ManagedBy string `json:"managedBy,omitempty"`
}

type LocalKey struct {
	Comment     string `json:"comment"`
	Source      string `json:"source"`
	Added       string `json:"added"`
	Fingerprint string `json:"fingerprint"`
	File        string `json:"file"`
}

type LocalStatusPayload struct {
	Platform      string       `json:"platform"`
	Computer      string       `json:"computer"`
	User          string       `json:"user"`
	IPs           []LocalIP    `json:"ips"`
	Service       LocalService `json:"service"`
	PasswordLogin bool         `json:"passwordLogin"`
	Peers         []string     `json:"peers"`
	Keys          []LocalKey   `json:"keys"`
}

type sandboxLocalState struct {
	Platform       string              `json:"platform"`
	Computer       string              `json:"computer"`
	User           string              `json:"user"`
	IPs            []LocalIP           `json:"ips,omitempty"`
	Installed      bool                `json:"installed"`
	Running        bool                `json:"running"`
	Autostart      bool                `json:"autostart"`
	Port           int                 `json:"port"`
	Peers          []string            `json:"peers"`
	SshdConfigPath string              `json:"sshdConfigPath"`
	AdminKeysPath  string              `json:"adminKeysPath"`
	KeyMeta        map[string]LocalKey `json:"keyMeta,omitempty"`
	ListenOK       *bool               `json:"listenOk,omitempty"`
	FirewallOK     *bool               `json:"firewallOk,omitempty"`
	KeysACLOK      *bool               `json:"keysAclOk,omitempty"`
}

type rawNICAddr struct {
	ifaceName string
	ip        net.IP
}

func localSandboxDir() string {
	raw := strings.TrimSpace(os.Getenv("SSH_EASY_LINK_LOCAL_SANDBOX"))
	if raw == "" {
		return ""
	}
	return absPath(raw)
}

var virtualNICTokens = []string{
	"vethernet", "wsl", "hyper-v", "tailscale", "zerotier", "wireguard", "wintun",
	"tap", "tun", "utun", "vpn", "vmnet", "vmware", "virtualbox", "vboxnet",
	"docker", "radmin", "hamachi", "loopback",
}

func isVirtualOrVPNAdapter(ifaceName string, v4 net.IP) bool {
	lower := strings.ToLower(ifaceName)
	for _, tok := range virtualNICTokens {
		if strings.Contains(lower, tok) {
			return true
		}
	}
	if len(v4) == 4 {
		if v4[0] == 100 && v4[1] >= 64 && v4[1] <= 127 {
			return true
		}
		if v4[0] == 198 && (v4[1] == 18 || v4[1] == 19) {
			return true
		}
	}
	return false
}

func nicTier(ifaceName string, v4 net.IP) int {
	if isVirtualOrVPNAdapter(ifaceName, v4) {
		return 3
	}
	if len(v4) == 4 {
		switch {
		case v4[0] == 192 && v4[1] == 168:
			return 0
		case v4[0] == 10, v4[0] == 172 && v4[1] >= 16 && v4[1] <= 31:
			return 1
		}
	}
	return 2
}

func classifyNICAddrs(entries []rawNICAddr) []LocalIP {
	return classifyNICAddrsWithRoute(entries, "")
}

func classifyNICAddrsWithRoute(entries []rawNICAddr, outboundIP string) []LocalIP {
	type candidate struct {
		addr string
		tier int
	}
	seen := map[string]bool{}
	var candidates []candidate
	for _, entry := range entries {
		v4 := entry.ip.To4()
		if v4 == nil || v4.IsLoopback() || v4.IsLinkLocalUnicast() {
			continue
		}
		addr := v4.String()
		if seen[addr] {
			continue
		}
		seen[addr] = true
		candidates = append(candidates, candidate{addr: addr, tier: nicTier(entry.ifaceName, v4)})
	}
	rankKey := func(c candidate) (int, int, int) {
		virtualGroup := 0
		if c.tier >= 3 {
			virtualGroup = 1
		}
		routeMiss := 1
		if virtualGroup == 0 && outboundIP != "" && c.addr == outboundIP {
			routeMiss = 0
		}
		return virtualGroup, routeMiss, c.tier
	}
	slices.SortStableFunc(candidates, func(a, b candidate) int {
		av, ar, at := rankKey(a)
		bv, br, bt := rankKey(b)
		if c := cmp.Compare(av, bv); c != 0 {
			return c
		}
		if c := cmp.Compare(ar, br); c != 0 {
			return c
		}
		return cmp.Compare(at, bt)
	})
	out := make([]LocalIP, 0, len(candidates))
	preferredAssigned := false
	for _, c := range candidates {
		if c.tier < 3 {
			if !preferredAssigned {
				preferredAssigned = true
				out = append(out, LocalIP{Addr: c.addr, Label: "局域网 · 推荐", Preferred: true})
			} else {
				out = append(out, LocalIP{Addr: c.addr, Label: "局域网", Preferred: false})
			}
		} else {
			out = append(out, LocalIP{Addr: c.addr, Label: "VPN / 虚拟网卡", Preferred: false})
		}
	}
	return out
}

func classifyLocalIPs() []LocalIP {
	var raw []rawNICAddr
	interfaces, _ := net.Interfaces()
	for _, iface := range interfaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, _ := iface.Addrs()
		for _, a := range addrs {
			if ipnet, ok := a.(*net.IPNet); ok {
				raw = append(raw, rawNICAddr{ifaceName: iface.Name, ip: ipnet.IP})
			}
		}
	}
	return classifyNICAddrsWithRoute(raw, probeOutboundSourceIP())
}

func sandboxStateFile(sandboxDir string) string {
	return filepath.Join(sandboxDir, "local-state.json")
}

func saveSandboxStateLocked(sandboxDir string, st *sandboxLocalState) error {
	if st.Peers == nil {
		st.Peers = []string{}
	}
	return atomicWrite(sandboxStateFile(sandboxDir), Encode(st))
}

func saveSandboxState(sandboxDir string, st *sandboxLocalState) error {
	sandboxStateMu.Lock()
	defer sandboxStateMu.Unlock()
	return saveSandboxStateLocked(sandboxDir, st)
}

func loadOrInitSandboxStateLocked(sandboxDir string) (*sandboxLocalState, error) {
	if err := noLinks(sandboxDir); err != nil {
		return nil, err
	}
	if err := os.MkdirAll(sandboxDir, 0o755); err != nil {
		return nil, err
	}
	cfgPath := filepath.Join(sandboxDir, "sshd_config")
	if !exists(cfgPath) {
		if err := createNew(cfgPath, defaultSandboxSshdConfig); err != nil && !errors.Is(err, os.ErrExist) {
			return nil, err
		}
	}
	statePath := sandboxStateFile(sandboxDir)
	if !exists(statePath) {
		seeded := &sandboxLocalState{
			Platform:       "windows",
			Computer:       machineName(),
			User:           userName(),
			IPs:            classifyLocalIPs(),
			Installed:      true,
			Running:        true,
			Autostart:      true,
			Port:           22,
			Peers:          []string{},
			SshdConfigPath: cfgPath,
			AdminKeysPath:  filepath.Join(sandboxDir, "administrators_authorized_keys"),
			KeyMeta:        map[string]LocalKey{},
		}
		if err := createNew(statePath, Encode(seeded)); err != nil && !errors.Is(err, os.ErrExist) {
			return nil, err
		}
	}
	text, err := readText(statePath)
	if err != nil {
		return nil, err
	}
	var st sandboxLocalState
	if err := json.Unmarshal([]byte(text), &st); err != nil {
		return nil, fail("沙箱状态无法解析：%s", err.Error())
	}
	if st.Platform == "" {
		st.Platform = "windows"
	}
	if st.Computer == "" {
		st.Computer = machineName()
	}
	if st.User == "" {
		st.User = userName()
	}
	if st.Port < 1 || st.Port > 65535 {
		st.Port = 22
	}
	if st.Peers == nil {
		st.Peers = []string{}
	}
	if st.SshdConfigPath == "" {
		st.SshdConfigPath = cfgPath
	}
	if st.AdminKeysPath == "" {
		st.AdminKeysPath = filepath.Join(sandboxDir, "administrators_authorized_keys")
	}
	if st.KeyMeta == nil {
		st.KeyMeta = map[string]LocalKey{}
	}
	return &st, nil
}

func loadOrInitSandboxState(sandboxDir string) (*sandboxLocalState, error) {
	sandboxStateMu.Lock()
	defer sandboxStateMu.Unlock()
	return loadOrInitSandboxStateLocked(sandboxDir)
}

func readSandboxProtectedText(file string) (string, error) {
	if !useWindowsSandboxDACLLock() {
		return readTextOr(file, "")
	}
	sandboxKeyMu.Lock()
	defer sandboxKeyMu.Unlock()
	text, err := readTextOr(file, "")
	if err == nil {
		return text, nil
	}
	origSddl, sddlErr := getSddl(file)
	if sddlErr != nil {
		return "", err
	}
	if uErr := grantOwnerTrioDACL(file); uErr != nil {
		return "", err
	}
	text, readErr := readTextOr(file, "")
	relockErr := setSddl(file, origSddl, false, false)
	if readErr != nil {
		return "", readErr
	}
	if relockErr != nil {
		return "", relockErr
	}
	return text, nil
}

func writeLocalProtectedFile(file, content string) error {
	sandboxKeyMu.Lock()
	defer sandboxKeyMu.Unlock()
	var origSddl string
	unlocked := false
	if useWindowsSandboxDACLLock() && exists(file) {
		var err error
		origSddl, err = getSddl(file)
		if err != nil {
			return err
		}
		if err := grantOwnerTrioDACL(file); err != nil {
			return err
		}
		unlocked = true
	}
	if err := atomicWrite(file, content); err != nil {
		if unlocked {
			_ = setSddl(file, origSddl, false, false)
		}
		return err
	}
	if err := lockAuthorizedKeysACL(file); err != nil {
		if unlocked {
			_ = setSddl(file, origSddl, false, false)
		}
		return err
	}
	return nil
}

func prodKeyMetaPath(p Paths) string {
	return filepath.Join(p.Data, "local-keys.json")
}

func loadProdKeyMetaLocked(p Paths) map[string]LocalKey {
	out := map[string]LocalKey{}
	if text, err := readText(prodKeyMetaPath(p)); err == nil {
		_ = json.Unmarshal([]byte(text), &out)
	}
	return out
}

func saveProdKeyMetaLocked(p Paths, meta map[string]LocalKey) {
	path := prodKeyMetaPath(p)
	if err := atomicWrite(path, Encode(meta)); err == nil && supported {
		_ = ownerOnly(path)
	}
}

func loadProdKeyMeta(p Paths) map[string]LocalKey {
	prodKeyMetaMu.Lock()
	defer prodKeyMetaMu.Unlock()
	return loadProdKeyMetaLocked(p)
}

func saveProdKeyMeta(p Paths, meta map[string]LocalKey) {
	prodKeyMetaMu.Lock()
	defer prodKeyMetaMu.Unlock()
	saveProdKeyMetaLocked(p, meta)
}

func newManualLocalKey(pub *PublicKey, targetFile string) LocalKey {
	return LocalKey{
		Comment:     cmp.Or(pub.Comment, pub.Type),
		Source:      "manual",
		Added:       time.Now().Format("2006-01-02"),
		Fingerprint: pub.Fingerprint,
		File:        filepath.Base(targetFile),
	}
}

func (e *Engine) updateLocalKeyMeta(mutate func(meta map[string]LocalKey) bool) error {
	if sandboxDir := localSandboxDir(); sandboxDir != "" {
		sandboxStateMu.Lock()
		defer sandboxStateMu.Unlock()
		st, err := loadOrInitSandboxStateLocked(sandboxDir)
		if err != nil {
			return err
		}
		if mutate(st.KeyMeta) {
			return saveSandboxStateLocked(sandboxDir, st)
		}
		return nil
	}
	prodKeyMetaMu.Lock()
	defer prodKeyMetaMu.Unlock()
	meta := loadProdKeyMetaLocked(e.paths)
	if mutate(meta) {
		saveProdKeyMetaLocked(e.paths, meta)
	}
	return nil
}

func (e *Engine) syncProdKeyMetaFromFile(file, addFP string, addedEntry LocalKey) {
	prodKeyMetaMu.Lock()
	defer prodKeyMetaMu.Unlock()
	prev := loadProdKeyMetaLocked(e.paths)
	if addFP != "" {
		if _, ok := prev[addFP]; !ok {
			prev[addFP] = addedEntry
		}
	}
	if !exists(file) {
		saveProdKeyMetaLocked(e.paths, map[string]LocalKey{})
		return
	}
	text, err := readTextOr(file, "")
	if err != nil {
		if addFP != "" {
			saveProdKeyMetaLocked(e.paths, prev)
		}
		return
	}
	parsed := parseAuthorizedKeysList(text, filepath.Base(file), prev, fileDateOrToday(file))
	next := make(map[string]LocalKey, len(parsed))
	for _, k := range parsed {
		next[k.Fingerprint] = k
	}
	saveProdKeyMetaLocked(e.paths, next)
}

func (e *Engine) syncSandboxKeyMetaFromFile(sandboxDir string, st *sandboxLocalState) {
	if !exists(st.AdminKeysPath) {
		st.KeyMeta = map[string]LocalKey{}
		_ = saveSandboxState(sandboxDir, st)
		return
	}
	text, err := readSandboxProtectedText(st.AdminKeysPath)
	if err != nil {
		return
	}
	parsed := parseAuthorizedKeysList(text, filepath.Base(st.AdminKeysPath), st.KeyMeta, fileDateOrToday(st.AdminKeysPath))
	next := make(map[string]LocalKey, len(parsed))
	for _, k := range parsed {
		next[k.Fingerprint] = k
	}
	st.KeyMeta = next
	_ = saveSandboxState(sandboxDir, st)
}

func fileDateOrToday(file string) string {
	if info, err := os.Stat(file); err == nil {
		return info.ModTime().Format("2006-01-02")
	}
	return time.Now().Format("2006-01-02")
}

func parseAuthorizedKeysList(text, baseFile string, meta map[string]LocalKey, fallbackDate string) []LocalKey {
	keys := []LocalKey{}
	seen := map[string]bool{}
	for _, raw := range strings.Split(text, "\n") {
		pub, ok := parseAuthorizedKeyLine(raw)
		if !ok || seen[pub.Fingerprint] {
			continue
		}
		seen[pub.Fingerprint] = true
		recorded := meta[pub.Fingerprint]
		comment := cmp.Or(pub.Comment, recorded.Comment, pub.Type)
		source := recorded.Source
		if source == "" {
			if strings.HasPrefix(comment, "ssh-link-") {
				source = "pair"
			} else {
				source = "manual"
			}
		}
		added := cmp.Or(recorded.Added, fallbackDate)
		keys = append(keys, LocalKey{
			Comment:     comment,
			Source:      source,
			Added:       added,
			Fingerprint: pub.Fingerprint,
			File:        cmp.Or(baseFile, "administrators_authorized_keys"),
		})
	}
	return keys
}

func (e *Engine) prodAuthorizedKeysPath() string {
	if account, err := e.host.account(userName()); err == nil && !account.admin && account.profile != "" {
		return filepath.Join(account.profile, ".ssh", "authorized_keys")
	}
	return e.host.adminKeysFile()
}

func (e *Engine) localStatus() (LocalStatusPayload, error) {
	return e.platform.Status(e)
}

func (e *Engine) windowsLocalStatus() (LocalStatusPayload, error) {
	if sandboxDir := localSandboxDir(); sandboxDir != "" {
		st, err := loadOrInitSandboxState(sandboxDir)
		if err != nil {
			return LocalStatusPayload{}, err
		}
		cfgText, err := readTextOr(st.SshdConfigPath, "")
		if err != nil {
			return LocalStatusPayload{}, err
		}
		port := parseSshdPort(cfgText, st.Port)
		passwordLogin := parseSshdPasswordLogin(cfgText)
		keysText, err := readSandboxProtectedText(st.AdminKeysPath)
		if err != nil {
			return LocalStatusPayload{}, err
		}
		keys := parseAuthorizedKeysList(keysText, filepath.Base(st.AdminKeysPath), st.KeyMeta, fileDateOrToday(st.AdminKeysPath))
		ips := st.IPs
		if len(ips) == 0 {
			ips = classifyLocalIPs()
		}
		if ips == nil {
			ips = []LocalIP{}
		}
		peers := st.Peers
		if peers == nil {
			peers = []string{}
		}
		var svc LocalService
		if st.Platform == "macos" {
			svc = LocalService{
				Installed: st.Installed,
				Running:   st.Running,
				Port:      port,
				ManagedBy: "system-settings",
			}
		} else {
			auto := st.Autostart
			svc = LocalService{
				Installed: st.Installed,
				Running:   st.Running,
				Autostart: &auto,
				Port:      port,
			}
		}
		return LocalStatusPayload{
			Platform:      st.Platform,
			Computer:      st.Computer,
			User:          st.User,
			IPs:           ips,
			Service:       svc,
			PasswordLogin: passwordLogin,
			Peers:         peers,
			Keys:          keys,
		}, nil
	}

	ips := classifyLocalIPs()
	if ips == nil {
		ips = []LocalIP{}
	}
	s, err := e.host.service()
	if err != nil {
		s = nil
	}
	if s == nil {
		auto := false
		return LocalStatusPayload{
			Platform:      "windows",
			Computer:      machineName(),
			User:          userName(),
			IPs:           ips,
			Service:       LocalService{Installed: false, Running: false, Autostart: &auto, Port: 22},
			PasswordLogin: true,
			Peers:         []string{},
			Keys:          []LocalKey{},
		}, nil
	}
	cfgText, cfgErr := readTextOr(s.config, "")
	if cfgErr != nil && !errors.Is(cfgErr, os.ErrPermission) {
		return LocalStatusPayload{}, cfgErr
	}
	port := parseSshdPort(cfgText, 22)
	passwordLogin := parseSshdPasswordLogin(cfgText)
	auto := s.start == 2
	peers := []string{}
	if fwPeers, ok := firewallRulePeers(ruleName("", port), port); ok && len(fwPeers) > 0 {
		peers = fwPeers
	}

	keyPath := e.prodAuthorizedKeysPath()
	meta := loadProdKeyMeta(e.paths)
	keys := []LocalKey{}
	if exists(keyPath) {
		keysText, kErr := readTextOr(keyPath, "")
		if kErr == nil {
			keys = parseAuthorizedKeysList(keysText, filepath.Base(keyPath), meta, fileDateOrToday(keyPath))
		} else if errors.Is(kErr, os.ErrPermission) {
			keys = make([]LocalKey, 0, len(meta))
			for _, k := range meta {
				keys = append(keys, k)
			}
			slices.SortFunc(keys, func(a, b LocalKey) int {
				return cmp.Or(cmp.Compare(a.Added, b.Added), cmp.Compare(a.Fingerprint, b.Fingerprint))
			})
		}
	}

	return LocalStatusPayload{
		Platform: "windows",
		Computer: machineName(),
		User:     userName(),
		IPs:      ips,
		Service: LocalService{
			Installed: true,
			Running:   s.state == 4,
			Autostart: &auto,
			Port:      port,
		},
		PasswordLogin: passwordLogin,
		Peers:         peers,
		Keys:          keys,
	}, nil
}

func boolOption(o *Options, key string) (bool, error) {
	raw, err := o.Need(key)
	if err != nil {
		return false, err
	}
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "true":
		return true, nil
	case "false":
		return false, nil
	default:
		return false, usage("需要 --" + key + " true|false。").withField(camel(key))
	}
}

func parseFirewallPeersOption(o *Options) ([]string, error) {
	if !o.Has("peer-ip") {
		return []string{}, nil
	}
	raw := strings.TrimSpace(o.Get("peer-ip", ""))
	if raw == "" || strings.EqualFold(raw, "any") {
		return []string{}, nil
	}
	peers, ok := normalizeFirewallPeers(strings.Split(raw, ","), false)
	if !ok || len(peers) == 0 {
		return nil, usage("请输入有效的 IPv4 地址（逗号分隔）。").withField("peers")
	}
	return peers, nil
}

func (e *Engine) localTargetKeyPath() (string, error) {
	if sandboxDir := localSandboxDir(); sandboxDir != "" {
		st, err := loadOrInitSandboxState(sandboxDir)
		if err != nil {
			return "", err
		}
		return st.AdminKeysPath, nil
	}
	return e.prodAuthorizedKeysPath(), nil
}

func (e *Engine) planLocalAddKey(o *Options) ([]string, error) {
	e.needsAdmin = true
	if _, err := e.readPublicKey(o); err != nil {
		return nil, usage("请输入有效的 OpenSSH 公钥（一整行）。").withField("publicKey")
	}
	targetFile, err := e.localTargetKeyPath()
	if err != nil {
		return nil, err
	}
	return []string{fmt.Sprintf("追加到 %s 并修权限（先备份）", filepath.Base(targetFile))}, nil
}

func (e *Engine) planLocal(o *Options) ([]string, error) {
	switch o.Action {
	case "status":
		return nil, nil
	case "stop":
		e.needsAdmin = true
		return []string{"停止本机 SSH 服务（sshd）"}, nil
	case "autostart":
		e.needsAdmin = true
		enabled, err := boolOption(o, "enabled")
		if err != nil {
			return nil, err
		}
		if enabled {
			return []string{"将 SSH 服务设为开机自动启动"}, nil
		}
		return []string{"将 SSH 服务改为手动启动（重启后不自动开启）"}, nil
	case "password-login":
		e.needsAdmin = true
		enabled, err := boolOption(o, "enabled")
		if err != nil {
			return nil, err
		}
		if !enabled {
			st, err := e.localStatus()
			if err != nil {
				return nil, err
			}
			if len(st.Keys) == 0 {
				e.Report.Add("密码登录", "FAIL", "目前没有免密钥匙，关闭密码登录后任何电脑都无法连入本机。请先添加至少一把钥匙。", "")
				e.Report.Meta.Set("needsAdmin", true)
				e.Report.Meta.Set("reason", "NO_AUTHORIZED_KEYS")
				return nil, nil
			}
		}
		directive := "PasswordAuthentication no"
		if enabled {
			directive = "PasswordAuthentication yes"
		}
		return []string{
			fmt.Sprintf("sshd_config：%s（先自动备份）", directive),
			"重启 SSH 服务并自检",
		}, nil
	case "firewall":
		e.needsAdmin = true
		peers, err := parseFirewallPeersOption(o)
		if err != nil {
			return nil, err
		}
		st, err := e.localStatus()
		if err != nil {
			return nil, err
		}
		port := st.Service.Port
		if port < 1 || port > 65535 {
			port = 22
		}
		scope := "同网络任何电脑"
		if len(peers) > 0 {
			scope = "仅允许 " + strings.Join(peers, ", ")
		}
		return []string{fmt.Sprintf("更新防火墙规则 %s（%s）", ruleName("", port), scope)}, nil
	case "port":
		e.needsAdmin = true
		if !o.Has("port") {
			return nil, usage("端口范围 1–65535。").withField("port")
		}
		port, err := portOf(o)
		if err != nil {
			return nil, err
		}
		return []string{
			fmt.Sprintf("sshd_config：Port %d（先自动备份）", port),
			fmt.Sprintf("新建防火墙规则 %s", ruleName("", port)),
			"重启 SSH 并自检（已配对设备需同步改端口）",
		}, nil
	case "revoke":
		e.needsAdmin = true
		fp, err := o.Need("fingerprint")
		if err != nil {
			return nil, err
		}
		fp = strings.TrimSpace(fp)
		if !ValidRevokeFingerprint(fp) {
			return nil, usage("无效的公钥指纹。").withField("fingerprint")
		}
		st, err := e.localStatus()
		if err != nil {
			return nil, err
		}
		targetFile, err := e.localTargetKeyPath()
		if err != nil {
			return nil, err
		}
		var found *LocalKey
		for i := range st.Keys {
			if st.Keys[i].Fingerprint == fp {
				found = &st.Keys[i]
				break
			}
		}
		if found == nil {
			if localSandboxDir() != "" || isElevated() || !exists(targetFile) {
				return nil, usage("找不到这把授权钥匙。").withCode("NOT_FOUND").withField("fingerprint")
			}
			return []string{fmt.Sprintf("从 %s 删除并修权限（先备份）", filepath.Base(targetFile))}, nil
		}
		if !st.PasswordLogin {
			remaining := 0
			for i := range st.Keys {
				if st.Keys[i].Fingerprint != fp {
					remaining++
				}
			}
			if remaining == 0 {
				e.Report.Add("授权钥匙", "FAIL", revokeLastKeyLockoutMessage, "")
				e.Report.Meta.Set("needsAdmin", true)
				e.Report.Meta.Set("reason", "NO_AUTHORIZED_KEYS")
				return nil, nil
			}
		}
		return []string{fmt.Sprintf("从 %s 删除并修权限（先备份）", found.File)}, nil
	}
	return nil, nil
}

func (e *Engine) localServe(o *Options) error {
	if err := requireAdmin(); err != nil {
		return err
	}
	e.Report.Meta.Set("needsAdmin", true)
	sandboxDir := localSandboxDir()
	st, err := loadOrInitSandboxState(sandboxDir)
	if err != nil {
		return err
	}
	port := st.Port
	if o.Has("port") {
		port, err = portOf(o)
		if err != nil {
			return err
		}
	}
	if err := e.begin("启动本机 SSH 服务", fmt.Sprintf("开启本机 SSH 服务（端口 %d）", port)); err != nil {
		return err
	}
	if err := e.snap.track(st.SshdConfigPath); err != nil {
		return err
	}
	cfgText, err := readTextOr(st.SshdConfigPath, "")
	if err != nil {
		return err
	}
	if parseSshdPort(cfgText, port) != port {
		if err := atomicWrite(st.SshdConfigPath, setSshdPort(cfgText, port)); err != nil {
			return err
		}
	}
	st.Installed = true
	st.Running = true
	st.Port = port
	if err := saveSandboxState(sandboxDir, st); err != nil {
		return err
	}
	e.Report.Add("SSH 服务", "PASS", "SSH 服务已开启", "")
	return nil
}

func (e *Engine) localAddKey(o *Options) error {
	if err := requireAdmin(); err != nil {
		return err
	}
	e.Report.Meta.Set("needsAdmin", true)
	pub, err := e.readPublicKey(o)
	if err != nil {
		return usage("请输入有效的 OpenSSH 公钥（一整行）。").withField("publicKey")
	}
	targetFile, err := e.localTargetKeyPath()
	if err != nil {
		return err
	}
	label := cmp.Or(pub.Comment, pub.Fingerprint)
	if err := e.begin("添加授权公钥", "添加授权钥匙 "+label); err != nil {
		return err
	}
	entry := newManualLocalKey(pub, targetFile)
	if err := e.guarded(false, func() error {
		if err := e.snap.track(targetFile); err != nil {
			return err
		}
		existing, err := readSandboxProtectedText(targetFile)
		if err != nil {
			return err
		}
		return writeLocalProtectedFile(targetFile, mergeKey(existing, pub))
	}); err != nil {
		return err
	}
	if localSandboxDir() != "" {
		if err := e.updateLocalKeyMeta(func(meta map[string]LocalKey) bool {
			if _, exists := meta[pub.Fingerprint]; exists {
				return false
			}
			meta[pub.Fingerprint] = entry
			return true
		}); err != nil {
			return err
		}
	} else {
		e.syncProdKeyMetaFromFile(targetFile, pub.Fingerprint, entry)
	}
	e.Report.Meta.Set("fingerprint", pub.Fingerprint)
	e.Report.Add("授权钥匙", "PASS", fmt.Sprintf("已添加 %s 并修复 SYSTEM / Administrators 权限", label), "")
	return nil
}

func (e *Engine) setFirewallPeersRule(name string, peers []string, port int) (bool, error) {
	if !firewallPattern.MatchString(name) {
		return false, errors.New("规则名不受本工具管理。")
	}
	if peers == nil {
		peers = []string{}
	}
	input, _ := marshal(struct {
		Name  string   `json:"Name"`
		Port  int      `json:"Port"`
		Peers []string `json:"Peers"`
	}{Name: name, Port: port, Peers: peers})
	r, err := e.runner.Must("防火墙操作", filepath.Join(system32(), "WindowsPowerShell", "v1.0", "powershell.exe"),
		[]string{"-NoProfile", "-NonInteractive", "-EncodedCommand", encodePowerShell(firewallPeersScript)}, 45*time.Second,
		map[string]string{"SSH_LINK_FIREWALL_M4_INPUT": string(input)})
	if err != nil {
		return false, err
	}
	var res struct{ Created bool }
	_ = json.Unmarshal([]byte(strings.TrimSpace(r.Stdout)), &res)
	return res.Created, nil
}

func (e *Engine) applyLocal(o *Options) error {
	switch o.Action {
	case "status":
		st, err := e.localStatus()
		if err != nil {
			return err
		}
		e.Payload = st
		return nil

	case "stop":
		if err := requireAdmin(); err != nil {
			return err
		}
		e.Report.Meta.Set("needsAdmin", true)
		if sandboxDir := localSandboxDir(); sandboxDir != "" {
			st, err := loadOrInitSandboxState(sandboxDir)
			if err != nil {
				return err
			}
			st.Running = false
			if err := saveSandboxState(sandboxDir, st); err != nil {
				return err
			}
			e.Report.Add("SSH 服务", "PASS", "SSH 服务已停止", "")
			return nil
		}
		if err := e.host.stop(); err != nil {
			return err
		}
		e.Report.Add("SSH 服务", "PASS", "SSH 服务已停止", "")
		return nil

	case "autostart":
		if err := requireAdmin(); err != nil {
			return err
		}
		e.Report.Meta.Set("needsAdmin", true)
		enabled, err := boolOption(o, "enabled")
		if err != nil {
			return err
		}
		detail := "已关闭开机自动启动"
		if enabled {
			detail = "已设为开机自动启动"
		}
		if sandboxDir := localSandboxDir(); sandboxDir != "" {
			st, err := loadOrInitSandboxState(sandboxDir)
			if err != nil {
				return err
			}
			st.Autostart = enabled
			if err := saveSandboxState(sandboxDir, st); err != nil {
				return err
			}
			e.Report.Add("开机自启", "PASS", detail, "")
			return nil
		}
		if _, err := e.host.mustService(); err != nil {
			return err
		}
		mode := "demand"
		if enabled {
			mode = "auto"
		}
		res, err := e.host.sc("config", "sshd", "start=", mode)
		if _, err := requireSuccess(res, err, "sshd 启动类型"); err != nil {
			return err
		}
		e.Report.Add("开机自启", "PASS", detail, "")
		return nil

	case "password-login":
		if err := requireAdmin(); err != nil {
			return err
		}
		e.Report.Meta.Set("needsAdmin", true)
		enabled, err := boolOption(o, "enabled")
		if err != nil {
			return err
		}
		if !enabled {
			st, err := e.localStatus()
			if err != nil {
				return err
			}
			if len(st.Keys) == 0 {
				e.Report.Add("密码登录", "FAIL", "目前没有免密钥匙，关闭密码登录后任何电脑都无法连入本机。请先添加至少一把钥匙。", "")
				e.Report.Meta.Set("reason", "NO_AUTHORIZED_KEYS")
				return nil
			}
		}
		what, passDetail := "关闭本机密码登录", "已关闭本机密码登录"
		if enabled {
			what, passDetail = "开启本机密码登录", "已开启本机密码登录"
		}
		if sandboxDir := localSandboxDir(); sandboxDir != "" {
			st, err := loadOrInitSandboxState(sandboxDir)
			if err != nil {
				return err
			}
			if err := e.begin("修改本机密码登录", what); err != nil {
				return err
			}
			if err := e.snap.track(st.SshdConfigPath); err != nil {
				return err
			}
			text, err := readTextOr(st.SshdConfigPath, "")
			if err != nil {
				return err
			}
			if err := atomicWrite(st.SshdConfigPath, setSshdPasswordLogin(text, enabled)); err != nil {
				return err
			}
			e.Report.Add("密码登录", "PASS", passDetail, "")
			return nil
		}
		s, err := e.host.mustService()
		if err != nil {
			return err
		}
		if err := e.begin("修改本机密码登录", what); err != nil {
			return err
		}
		wasRunning, err := e.serviceNote()
		if err != nil {
			return err
		}
		return e.guarded(wasRunning, func() error {
			if err := e.snap.track(s.config); err != nil {
				return err
			}
			text, err := readText(s.config)
			if err != nil {
				return err
			}
			updated := setSshdPasswordLogin(text, enabled)
			if err := e.validateAndWrite(s, updated); err != nil {
				return err
			}
			if wasRunning {
				port := parseSshdPort(updated, 22)
				if err := e.restartAndListen(port); err != nil {
					return err
				}
			}
			e.Report.Add("密码登录", "PASS", passDetail, "")
			return nil
		})

	case "firewall":
		if err := requireAdmin(); err != nil {
			return err
		}
		e.Report.Meta.Set("needsAdmin", true)
		peers, err := parseFirewallPeersOption(o)
		if err != nil {
			return err
		}
		if sandboxDir := localSandboxDir(); sandboxDir != "" {
			st, err := loadOrInitSandboxState(sandboxDir)
			if err != nil {
				return err
			}
			cfgText, _ := readTextOr(st.SshdConfigPath, "")
			port := parseSshdPort(cfgText, st.Port)
			st.Peers = peers
			if err := saveSandboxState(sandboxDir, st); err != nil {
				return err
			}
			e.Report.Add("防火墙规则", "PASS", fmt.Sprintf("已更新 %s", ruleName("", port)), "")
			return nil
		}
		st, err := e.localStatus()
		if err != nil {
			return err
		}
		port := st.Service.Port
		if port < 1 || port > 65535 {
			port = 22
		}
		name := ruleName("", port)
		if _, err := e.setFirewallPeersRule(name, peers, port); err != nil {
			return err
		}
		e.Report.Add("防火墙规则", "PASS", "已更新 "+name, "")
		return nil

	case "port":
		if err := requireAdmin(); err != nil {
			return err
		}
		e.Report.Meta.Set("needsAdmin", true)
		port, err := portOf(o)
		if err != nil {
			return err
		}
		what := fmt.Sprintf("修改本机 SSH 端口为 %d", port)
		if sandboxDir := localSandboxDir(); sandboxDir != "" {
			st, err := loadOrInitSandboxState(sandboxDir)
			if err != nil {
				return err
			}
			if err := e.begin("修改本机 SSH 端口", what); err != nil {
				return err
			}
			if err := e.snap.track(st.SshdConfigPath); err != nil {
				return err
			}
			text, err := readTextOr(st.SshdConfigPath, "")
			if err != nil {
				return err
			}
			if err := atomicWrite(st.SshdConfigPath, setSshdPort(text, port)); err != nil {
				return err
			}
			st.Port = port
			if err := saveSandboxState(sandboxDir, st); err != nil {
				return err
			}
			e.Report.Add("端口", "PASS", fmt.Sprintf("已切换到端口 %d", port), "")
			return nil
		}
		s, err := e.host.mustService()
		if err != nil {
			return err
		}
		st, _ := e.localStatus()
		if err := e.begin("修改本机 SSH 端口", what); err != nil {
			return err
		}
		wasRunning, err := e.serviceNote()
		if err != nil {
			return err
		}
		return e.guarded(wasRunning, func() error {
			if err := e.snap.track(s.config); err != nil {
				return err
			}
			text, err := readText(s.config)
			if err != nil {
				return err
			}
			updated := setSshdPort(dropStaleListen(text, localIPs()), port)
			if err := e.validateAndWrite(s, updated); err != nil {
				return err
			}
			rule := ruleName("", port)
			created, err := e.setFirewallPeersRule(rule, st.Peers, port)
			if err != nil {
				return err
			}
			if created {
				e.snap.manifest.CreatedRules = append(e.snap.manifest.CreatedRules, rule)
				if err := e.snap.save(); err != nil {
					return err
				}
			}
			if wasRunning {
				if err := e.restartAndListen(port); err != nil {
					return err
				}
			}
			e.Report.Add("端口", "PASS", fmt.Sprintf("已切换到端口 %d", port), "")
			return nil
		})

	case "revoke":
		if err := requireAdmin(); err != nil {
			return err
		}
		e.Report.Meta.Set("needsAdmin", true)
		fp, err := o.Need("fingerprint")
		if err != nil {
			return err
		}
		fp = strings.TrimSpace(fp)
		if !ValidRevokeFingerprint(fp) {
			return usage("无效的公钥指纹。").withField("fingerprint")
		}
		targetFile, err := e.localTargetKeyPath()
		if err != nil {
			return err
		}
		existing, err := readSandboxProtectedText(targetFile)
		if err != nil {
			return err
		}
		updated, removed, found := removeKeyByFingerprint(existing, fp)
		if !found {
			return usage("找不到这把授权钥匙。").withCode("NOT_FOUND").withField("fingerprint")
		}
		if len(parseAuthorizedKeysList(updated, filepath.Base(targetFile), nil, "")) == 0 {
			st, stErr := e.localStatus()
			if stErr != nil {
				return stErr
			}
			if !st.PasswordLogin {
				e.Report.Add("授权钥匙", "FAIL", revokeLastKeyLockoutMessage, "")
				e.Report.Meta.Set("reason", "NO_AUTHORIZED_KEYS")
				return nil
			}
		}
		label := cmp.Or(removed.Comment, fp)
		if err := e.begin("删除授权公钥", "删除授权钥匙 "+label); err != nil {
			return err
		}
		if err := e.guarded(false, func() error {
			if err := e.snap.track(targetFile); err != nil {
				return err
			}
			return writeLocalProtectedFile(targetFile, updated)
		}); err != nil {
			return err
		}
		if localSandboxDir() != "" {
			if err := e.updateLocalKeyMeta(func(meta map[string]LocalKey) bool {
				if _, has := meta[fp]; !has {
					return false
				}
				delete(meta, fp)
				return true
			}); err != nil {
				return err
			}
		} else {
			e.syncProdKeyMetaFromFile(targetFile, "", LocalKey{})
		}
		e.Report.Add("授权钥匙", "PASS", fmt.Sprintf("已删除 %s 并修复权限", label), "")
		return nil
	}
	return usage("未知 action。")
}

func validateLocalBodyFields(body map[string]any, allowedFields ...string) (bool, *WebResponse) {
	return validateApplyEnvelope(body, func(k string, _ bool) bool {
		return slices.Contains(allowedFields, k)
	})
}

func parseEnabledApplyBody(body map[string]any) (bool, bool, *WebResponse) {
	apply, errResp := validateLocalBodyFields(body, "enabled")
	if errResp != nil {
		return false, false, errResp
	}
	enabled, ok := body["enabled"].(bool)
	if !ok {
		res := WebInvalid("enabled", "请求字段不正确。")
		return false, false, &res
	}
	return enabled, apply, nil
}

func runLocalMutatingCLI(ctx context.Context, args []string, role, action string, apply, needsAdmin bool) WebResponse {
	if !apply {
		return runCommandJSON(append(slices.Clone(args), "--json"))
	}
	platform := currentPlatformAdapter(CurrentPaths())
	if needsAdmin && !isElevated() {
		return platform.RunElevatedCLI(ctx, args, role, action)
	}
	return runCommandJSON(append(slices.Clone(args), "--apply", "--json"))
}

func WebGetLocal() WebResponse {
	return runCommandJSON([]string{"accept", "status", "--json"})
}

func WebLocalCheck() WebResponse {
	e := New(CurrentPaths())
	return e.platform.LocalCheck(e)
}

func (e *Engine) windowsLocalCheck() WebResponse {
	r := NewReport()
	r.Role = "accept"
	r.Action = "check"
	r.Executed = true

	if sandboxDir := localSandboxDir(); sandboxDir != "" {
		st, err := loadOrInitSandboxState(sandboxDir)
		if err != nil {
			return WebError(500, "INTERNAL", "本机服务暂时无法处理此请求。", nil)
		}
		cfgText, _ := readTextOr(st.SshdConfigPath, "")
		port := parseSshdPort(cfgText, st.Port)

		switch {
		case !st.Installed:
			r.Add("SSH 服务", "FAIL", "未安装 OpenSSH Server", "")
		case !st.Running:
			r.Add("SSH 服务", "FAIL", "sshd 未运行", "")
		default:
			autoText := "手动启动"
			if st.Autostart {
				autoText = "自动启动"
			}
			r.Add("SSH 服务", "PASS", "sshd · "+autoText, "")
		}

		listenOK := st.Installed && st.Running
		if st.ListenOK != nil {
			listenOK = *st.ListenOK
		}
		if listenOK {
			r.Add("端口监听", "PASS", fmt.Sprintf("TCP %d", port), "")
		} else {
			r.Add("端口监听", "FAIL", fmt.Sprintf("TCP %d 未在监听", port), "")
		}

		firewallOK := true
		if st.FirewallOK != nil {
			firewallOK = *st.FirewallOK
		}
		rule := ruleName("", port)
		if firewallOK {
			r.Add("防火墙规则", "PASS", rule, "")
		} else {
			r.Add("防火墙规则", "FAIL", "缺少 "+rule, "")
		}

		baseKeyFile := filepath.Base(st.AdminKeysPath)
		keysOK := true
		keysDetail := baseKeyFile
		if st.KeysACLOK != nil {
			keysOK = *st.KeysACLOK
			if !keysOK {
				keysDetail = baseKeyFile + " 权限过宽"
			}
		} else if supported {
			sandboxKeyMu.Lock()
			if exists(st.AdminKeysPath) {
				allowed := []string{sidAdmins, sidSystem}
				if problems, err := daclIssues(st.AdminKeysPath, allowed, allowed); err == nil && len(problems) > 0 {
					keysOK = false
					keysDetail = strings.Join(problems, "；")
				}
			}
			sandboxKeyMu.Unlock()
		}
		r.Add("钥匙文件权限", passFail(keysOK), keysDetail, "")
		return WebJSON(200, r)
	}

	s, err := e.host.service()
	if err != nil {
		s = nil
	}
	port := 22
	if s == nil {
		r.Add("SSH 服务", "FAIL", "未安装 OpenSSH Server", "")
		r.Add("端口监听", "FAIL", "TCP 22 未在监听", "")
	} else {
		cfgText, _ := readTextOr(s.config, "")
		port = parseSshdPort(cfgText, 22)
		if s.state == 4 {
			autoText := "手动启动"
			if s.start == 2 {
				autoText = "自动启动"
			}
			r.Add("SSH 服务", "PASS", "sshd · "+autoText, "")
		} else {
			r.Add("SSH 服务", "FAIL", "sshd 未运行", "")
		}
		if e.host.listens(s, port) {
			r.Add("端口监听", "PASS", fmt.Sprintf("TCP %d", port), "")
		} else {
			r.Add("端口监听", "FAIL", fmt.Sprintf("TCP %d 未在监听", port), "")
		}
	}

	rule := ruleName("", port)
	if _, ok := firewallRulePeers(rule, port); ok {
		r.Add("防火墙规则", "PASS", rule, "")
	} else {
		r.Add("防火墙规则", "FAIL", "缺少 "+rule, "")
	}

	keyPath := e.prodAuthorizedKeysPath()
	baseKeyFile := filepath.Base(keyPath)
	if !exists(keyPath) {
		r.Add("钥匙文件权限", "PASS", baseKeyFile, "")
	} else {
		allowed := []string{sidAdmins, sidSystem}
		if !strings.EqualFold(baseKeyFile, "administrators_authorized_keys") {
			if me, err := currentUserSid(); err == nil {
				allowed = []string{me, sidAdmins, sidSystem}
			}
		}
		problems, aclErr := daclIssues(keyPath, allowed, allowed)
		switch {
		case aclErr == nil && len(problems) == 0:
			r.Add("钥匙文件权限", "PASS", baseKeyFile, "")
		case aclErr == nil && len(problems) > 0:
			r.Add("钥匙文件权限", "FAIL", strings.Join(problems, "；"), "")
		default:
			r.Add("钥匙文件权限", "PASS", baseKeyFile, "")
		}
	}
	return WebJSON(200, r)
}

func WebOpenSystemSettings() WebResponse {
	return currentPlatformAdapter(CurrentPaths()).OpenSystemSettings()
}

func WebLocalService(ctx context.Context, body map[string]any) WebResponse {
	enabled, apply, errResp := parseEnabledApplyBody(body)
	if errResp != nil {
		return *errResp
	}
	action := "stop"
	if enabled {
		action = "serve"
	}
	needsAdmin := currentPlatformAdapter(CurrentPaths()).NeedsAdminForWeb(action)
	return runLocalMutatingCLI(ctx, []string{"accept", action}, "accept", action, apply, needsAdmin)
}

func WebLocalAutostart(ctx context.Context, body map[string]any) WebResponse {
	enabled, apply, errResp := parseEnabledApplyBody(body)
	if errResp != nil {
		return *errResp
	}
	args := []string{"accept", "autostart", "--enabled", strconv.FormatBool(enabled)}
	needsAdmin := currentPlatformAdapter(CurrentPaths()).NeedsAdminForWeb("autostart")
	return runLocalMutatingCLI(ctx, args, "accept", "autostart", apply, needsAdmin)
}

func WebLocalPasswordLogin(ctx context.Context, body map[string]any) WebResponse {
	enabled, apply, errResp := parseEnabledApplyBody(body)
	if errResp != nil {
		return *errResp
	}
	args := []string{"accept", "password-login", "--enabled", strconv.FormatBool(enabled)}
	platform := currentPlatformAdapter(CurrentPaths())
	needsAdmin := platform.NeedsAdminForWeb("password-login")
	if apply && needsAdmin && !isElevated() && !enabled {
		paths := CurrentPaths()
		e := New(paths)
		if st, err := e.localStatus(); err == nil && len(st.Keys) == 0 {
			return runCommandJSON(append(slices.Clone(args), "--json"))
		}
	}
	return runLocalMutatingCLI(ctx, args, "accept", "password-login", apply, needsAdmin)
}

func WebLocalPeers(ctx context.Context, body map[string]any) WebResponse {
	apply, errResp := validateLocalBodyFields(body, "peers")
	if errResp != nil {
		return *errResp
	}
	rawPeers, exists := body["peers"]
	if !exists || rawPeers == nil {
		return WebInvalid("peers", "请输入有效的 IPv4 地址。")
	}
	var items []string
	switch v := rawPeers.(type) {
	case []any:
		items = make([]string, 0, len(v))
		for _, elem := range v {
			s, ok := elem.(string)
			if !ok {
				return WebInvalid("peers", "请输入有效的 IPv4 地址（逗号分隔）。")
			}
			items = append(items, s)
		}
	case []string:
		items = v
	default:
		return WebInvalid("peers", "请输入有效的 IPv4 地址。")
	}
	cleaned, ok := normalizeFirewallPeers(items, true)
	if !ok {
		return WebInvalid("peers", "请输入有效的 IPv4 地址（逗号分隔）。")
	}
	args := []string{"accept", "firewall"}
	if len(cleaned) > 0 {
		args = append(args, "--peer-ip", strings.Join(cleaned, ","))
	}
	needsAdmin := currentPlatformAdapter(CurrentPaths()).NeedsAdminForWeb("firewall")
	return runLocalMutatingCLI(ctx, args, "accept", "firewall", apply, needsAdmin)
}

func WebLocalPort(ctx context.Context, body map[string]any) WebResponse {
	apply, errResp := validateLocalBodyFields(body, "port")
	if errResp != nil {
		return *errResp
	}
	port, ok := ParseBodyPort(body["port"])
	if !ok {
		return WebInvalid("port", "端口范围 1–65535。")
	}
	args := []string{"accept", "port", "--port", strconv.Itoa(port)}
	needsAdmin := currentPlatformAdapter(CurrentPaths()).NeedsAdminForWeb("port")
	return runLocalMutatingCLI(ctx, args, "accept", "port", apply, needsAdmin)
}

func WebLocalAddKey(ctx context.Context, body map[string]any) WebResponse {
	apply, errResp := validateLocalBodyFields(body, "publicKey")
	if errResp != nil {
		return *errResp
	}
	rawKey, ok := body["publicKey"].(string)
	if !ok || !utf8.ValidString(rawKey) || ExceedsUTF16Units(rawKey, 16384) {
		return WebInvalid("publicKey", "请输入有效的 OpenSSH 公钥（一整行）。")
	}
	pub, err := parsePublicKey(rawKey)
	if err != nil {
		return WebInvalid("publicKey", "请输入有效的 OpenSSH 公钥（一整行）。")
	}
	if apply && !isElevated() {
		if err := pub.validate(Runner{}); err != nil {
			return WebInvalid("publicKey", "请输入有效的 OpenSSH 公钥（一整行）。")
		}
	}
	tempDir := filepath.Join(CurrentPaths().Data, "pubkey-"+hex32())
	if err := PreparePrivateDir(tempDir); err != nil {
		return WebError(500, "INTERNAL", "本机服务暂时无法处理此请求。", nil)
	}
	defer os.RemoveAll(tempDir)
	keyFile := filepath.Join(tempDir, "key.pub")
	if err := createNew(keyFile, pub.Line+"\n"); err != nil {
		return WebError(500, "INTERNAL", "本机服务暂时无法处理此请求。", nil)
	}
	args := []string{"accept", "setup", "--public-key-file", keyFile}
	needsAdmin := currentPlatformAdapter(CurrentPaths()).NeedsAdminForWeb("setup")
	return runLocalMutatingCLI(ctx, args, "accept", "setup", apply, needsAdmin)
}

func webReportSucceeded(raw []byte) bool {
	var check struct {
		Success *bool `json:"Success"`
	}
	return json.Unmarshal(raw, &check) == nil && check.Success != nil && *check.Success
}

func WebLocalRemoveKey(ctx context.Context, fingerprint string, body map[string]any) WebResponse {
	apply, errResp := validateLocalBodyFields(body)
	if errResp != nil {
		return *errResp
	}
	fp := strings.TrimSpace(fingerprint)
	if !ValidRevokeFingerprint(fp) {
		return WebInvalid("fingerprint", "请求字段不正确。")
	}
	args := []string{"accept", "revoke", "--fingerprint", fp}
	needsAdmin := currentPlatformAdapter(CurrentPaths()).NeedsAdminForWeb("revoke")
	if apply && needsAdmin && !isElevated() {
		precheck := runCommandJSON(append(slices.Clone(args), "--json"))
		if precheck.Status != 200 || !webReportSucceeded(precheck.Body) {
			return precheck
		}
	}
	return runLocalMutatingCLI(ctx, args, "accept", "revoke", apply, needsAdmin)
}

func WebGetBackups() WebResponse {
	return runCommandJSON([]string{"backups", "--json"})
}

func WebRestoreBackup(ctx context.Context, id string, body map[string]any) WebResponse {
	apply, errResp := validateLocalBodyFields(body)
	if errResp != nil {
		return *errResp
	}
	if id == "" || strings.ContainsAny(id, "/\\\r\n\x00") {
		return WebInvalid("id", "请求字段不正确。")
	}
	backups := listBackups(CurrentPaths())
	var target *BackupItem
	for i := range backups {
		if backups[i].ID == id {
			target = &backups[i]
			break
		}
	}
	if target == nil {
		return WebError(404, "NOT_FOUND", "找不到这份备份。", nil)
	}
	if !target.Restorable || target.Format != 2 {
		r := NewReport()
		r.Role = "restore"
		r.Action = "restore"
		r.Executed = false
		r.Add("恢复", "FAIL", "旧版 v1 备份只能查看，不支持自动恢复。", "")
		r.Meta.Set("needsAdmin", false)
		return WebJSON(200, r)
	}
	m, err := readManifest(target.Manifest)
	if err != nil {
		return WebError(500, "INTERNAL", "本机服务暂时无法处理此请求。", nil)
	}
	if m.MachinePath != nil {
		r := NewReport()
		r.Role = "restore"
		r.Action = "restore"
		r.Add("恢复", "FAIL", "系统 Path 备份只能在管理员终端恢复。请先运行 accept restore --manifest <manifest.json> --json 预览。", "")
		r.Meta.Set("needsAdmin", true)
		return WebJSON(200, r)
	}
	e := New(CurrentPaths())
	needsAdmin, inspectErr := e.inspectRestoreManifest(m)
	if apply && inspectErr != nil {
		r := NewReport()
		r.Role = "restore"
		r.Action = "restore"
		r.Executed = false
		r.Add("恢复", "FAIL", inspectErr.Error(), "")
		r.Meta.Set("needsAdmin", needsAdmin)
		return WebJSON(200, r)
	}
	if inspectErr == nil {
		e.needsAdmin = needsAdmin
		blocked, lockErr := e.checkRestoreLockout(m, filepath.Dir(target.Manifest))
		if lockErr != nil {
			return WebError(500, "INTERNAL", "本机服务暂时无法处理此请求。", nil)
		}
		if blocked {
			e.Report.Role = "restore"
			e.Report.Action = "restore"
			e.Report.Executed = false
			e.reportRestoreLockout()
			return WebJSON(200, e.Report)
		}
	}
	if !apply {
		r := NewReport()
		r.Role = "restore"
		r.Action = "restore"
		r.Executed = false
		r.Plan(target.Files)
		r.Meta.Set("needsAdmin", needsAdmin)
		return WebJSON(200, r)
	}
	args := []string{"connect", "restore", "--manifest", target.Manifest}
	return runLocalMutatingCLI(ctx, args, "restore", "restore", true, needsAdmin)
}

func printLocalStatus(lang Lang, p LocalStatusPayload, out func(string)) {
	if lang == LangEN {
		state := "stopped"
		if p.Service.Running {
			state = "running"
		} else if !p.Service.Installed {
			state = "not installed"
		}
		out(fmt.Sprintf("Platform: %s  Computer: %s  User: %s", p.Platform, p.Computer, p.User))
		out(fmt.Sprintf("Service: %s  Port: %d  Password login: %t", state, p.Service.Port, p.PasswordLogin))
		for _, ip := range p.IPs {
			out(fmt.Sprintf("Address: %s (%s)", ip.Addr, ip.Label))
		}
		if len(p.Peers) == 0 {
			out("Allowed sources: Any computer on the same network")
		} else {
			out("Allowed sources: " + strings.Join(p.Peers, ", "))
		}
		out(fmt.Sprintf("Authorized keys: %d", len(p.Keys)))
		for _, k := range p.Keys {
			out(fmt.Sprintf("  %s  %s  %s  %s", k.Comment, k.Fingerprint, k.Source, k.Added))
		}
		return
	}
	state := "未开启"
	if p.Service.Running {
		state = "运行中"
	} else if !p.Service.Installed {
		state = "未安装"
	}
	out(fmt.Sprintf("平台：%s  电脑：%s  账号：%s", p.Platform, p.Computer, p.User))
	out(fmt.Sprintf("服务：%s  端口：%d  密码登录：%t", state, p.Service.Port, p.PasswordLogin))
	for _, ip := range p.IPs {
		out(fmt.Sprintf("地址：%s（%s）", ip.Addr, ip.Label))
	}
	if len(p.Peers) == 0 {
		out("允许来源：同网络任何电脑")
	} else {
		out("允许来源：" + strings.Join(p.Peers, ", "))
	}
	out(fmt.Sprintf("授权钥匙：%d 把", len(p.Keys)))
	for _, k := range p.Keys {
		out(fmt.Sprintf("  %s  %s  %s  %s", k.Comment, k.Fingerprint, k.Source, k.Added))
	}
}
