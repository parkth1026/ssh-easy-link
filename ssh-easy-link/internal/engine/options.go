package engine

import (
	"cmp"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"
)

var (
	actions    = []string{"serve", "link", "check", "setup", "export", "trust", "test", "keygen", "agent", "restore", "list", "rename", "edit", "retrust", "repair", "remove", "adopt", "stop", "autostart", "password-login", "firewall", "port", "revoke", "status"}
	flagNames  = []string{"apply", "json", "no-passphrase", "check-codex", "check", "revoke-remote"}
	valueNames = []string{"host", "peer-ip", "local-ip", "user", "alias", "new-alias", "port", "key-path", "public-key-file", "target-file",
		"fingerprint", "out-file", "manifest", "report-file", "enabled"}
)

// Options holds one parsed command line: no positional arguments, no duplicates, no unknown names, values without
// newlines/NUL.
type Options struct {
	Role, Action string
	values       map[string]string
}

func (o *Options) Has(key string) bool { _, ok := o.values[key]; return ok }

func (o *Options) Get(key, fallback string) string {
	if v, ok := o.values[key]; ok {
		return v
	}
	return fallback
}

// Need returns a non-empty value or a UsageError naming the field in camelCase.
func (o *Options) Need(key string) (string, error) {
	if v := o.values[key]; v != "" {
		return v, nil
	}
	return "", usage("需要 --" + key + "。").withField(camel(key))
}

func camel(key string) string {
	parts := strings.Split(key, "-")
	for i := 1; i < len(parts); i++ {
		if parts[i] != "" {
			parts[i] = strings.ToUpper(parts[i][:1]) + parts[i][1:]
		}
	}
	return strings.Join(parts, "")
}

func ParseOptions(args []string) (*Options, error) {
	var o *Options
	start := 2
	if len(args) > 0 && args[0] == "backups" {
		o, start = &Options{Action: "backups"}, 1
	} else {
		if len(args) < 2 || (args[0] != "connect" && args[0] != "accept") {
			return nil, errors.New("用法：ssh-easy-link <connect|accept> <action>，查看 --help。")
		}
		if !slices.Contains(actions, args[1]) {
			return nil, errors.New("未知 action。")
		}
		o = &Options{Role: args[0], Action: args[1]}
	}
	o.values = map[string]string{}
	for i := start; i < len(args); i++ {
		key, ok := strings.CutPrefix(args[i], "--")
		if !ok {
			return nil, errors.New("未知位置参数。")
		}
		if o.Has(key) {
			return nil, errors.New("重复选项 --" + key + "。")
		}
		switch {
		case slices.Contains(flagNames, key):
			o.values[key] = "true"
		case slices.Contains(valueNames, key) && i+1 < len(args) && !strings.HasPrefix(args[i+1], "--"):
			i++
			if strings.ContainsAny(args[i], "\r\n\x00") {
				return nil, errors.New("参数不能包含换行或 NUL。")
			}
			o.values[key] = args[i]
		default:
			return nil, errors.New("未知选项或缺值：--" + key + "。")
		}
	}
	return o, nil
}

// Alias rule: Unicode letters/digits (Chinese included) plus _ - . , 1–63
// characters, not starting with '-'. Whitespace, # * ? ! " ' and commas are rejected because ssh_config treats them
// as pattern syntax or separators. Every alias valid under the C# rule stays valid.
var aliasChars = regexp.MustCompile(`^[\p{L}\p{N}_.-]+$`)

func aliasProblem(alias string) string {
	switch {
	case alias == "":
		return "连接名不能为空。"
	case utf8.RuneCountInString(alias) > 63:
		return "连接名最多 63 个字。"
	case strings.HasPrefix(alias, "-"):
		return "连接名不能以短横线开头。"
	case !aliasChars.MatchString(alias):
		return "连接名只能用文字、数字、下划线、短横线和点，不能有空格或 # * ? ! \" ' , 这些符号。"
	}
	return ""
}

// sameAlias compares lower-cased names like the JS version (toLowerCase). strings.EqualFold would also fold
// s/ſ and k/K (Kelvin sign) together and resolve an alias to a different connection.
func sameAlias(a, b string) bool { return strings.ToLower(a) == strings.ToLower(b) }

// Paths says where the tool reads and writes. Production: the user's profile and %LOCALAPPDATA%\WindowsSshLink
// (shared with the C# version so its backups stay visible). Tests point SSH_EASY_LINK_HOME / SSH_EASY_LINK_DATA at a
// sandbox.
type Paths struct {
	Home, Data string
	sandbox    bool
}

func (p Paths) SSHDir() string     { return filepath.Join(p.Home, ".ssh") }
func (p Paths) Config() string     { return filepath.Join(p.SSHDir(), "config") }
func (p Paths) KnownHosts() string { return filepath.Join(p.SSHDir(), "known_hosts") }
func (p Paths) DefaultKey() string { return filepath.Join(p.SSHDir(), "id_ed25519_ssh_link") }
func (p Paths) Backups() string    { return filepath.Join(p.Data, "backups") }
func (p Paths) LastTests() string  { return filepath.Join(p.Data, "last-tests.json") }
func (p Paths) MutationMutex() string {
	if !p.sandbox {
		return mutationMutex
	}
	key := strings.ToLower(p.Home) + "\x00" + strings.ToLower(p.Data)
	return `Local\WindowsSshWizardMutation-` + sha256Hex([]byte(key))[:32]
}

func CurrentPaths() Paths {
	userHome, _ := os.UserHomeDir()
	envHome, envData := os.Getenv("SSH_EASY_LINK_HOME"), os.Getenv("SSH_EASY_LINK_DATA")
	local := cmp.Or(os.Getenv("LOCALAPPDATA"), filepath.Join(userHome, "AppData", "Local"))
	home := cmp.Or(envHome, userHome)
	data := cmp.Or(envData, filepath.Join(local, "WindowsSshLink"))
	return Paths{Home: absPath(home), Data: absPath(data), sandbox: envHome != "" || envData != ""}
}

func absPath(p string) string {
	if full, err := filepath.Abs(p); err == nil {
		return full
	}
	return p
}
