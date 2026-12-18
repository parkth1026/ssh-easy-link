package engine

// ~/.ssh/config reading and in-place editing.
// Managed blocks keep the C# v2.1 format byte for byte:
//
//	# BEGIN WINDOWS-SSH-LINK <alias lowercased>
//	[# os: windows|macos|linux]
//	Host <alias> … Host *
//	# END WINDOWS-SSH-LINK <alias lowercased>
//
// Edits work on a line list that remembers every line's own terminator, so untouched bytes stay identical.

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"
)

const managedMark = "WINDOWS-SSH-LINK"

func tagOf(alias string) string { return managedMark + " " + strings.ToLower(alias) }

type Target struct {
	Format   string    `json:"Format"`
	Version  int       `json:"Version"`
	Computer string    `json:"Computer"`
	Alias    string    `json:"Alias"`
	Ip       string    `json:"Ip"`
	Port     int       `json:"Port"`
	User     string    `json:"User"`
	HostKeys []HostKey `json:"HostKeys"`
	Created  *string   `json:"Created"`
}

func newTarget(alias, ip string, port int, user string) *Target {
	return &Target{Format: "WindowsSshLinkTarget", Version: 1, Alias: alias, Ip: ip, Port: port, User: user, HostKeys: []HostKey{}}
}

func hostIDOf(ip string, port int) string {
	if port == 22 {
		return ip
	}
	return fmt.Sprintf("[%s]:%d", ip, port)
}

func (t *Target) HostID() string { return hostIDOf(t.Ip, t.Port) }

var targetUser = regexp.MustCompile(`^[\p{L}\p{N}_.@\\-]+$`)

func validateTarget(t *Target) error {
	if !isV4(t.Ip) {
		return usage("目标必须为单一有效 IPv4。").withField("ip")
	}
	if problem := aliasProblem(t.Alias); problem != "" {
		return usage(problem).withField("alias")
	}
	if !targetUser.MatchString(t.User) {
		return usage("目标用户名包含不支持字符。").withField("user")
	}
	if t.Port < 1 || t.Port > 65535 {
		return usage("端口范围 1–65535。").withField("port")
	}
	return nil
}

// pick reads a property case-insensitively, as System.Text.Json was configured.
func pick(obj map[string]any, name string) (any, bool) {
	for k, v := range obj {
		if strings.EqualFold(k, name) {
			return v, v != nil
		}
	}
	return nil, false
}

func pickString(obj map[string]any, name, fallback string) string {
	v, ok := pick(obj, name)
	if !ok {
		return fallback
	}
	s, _ := v.(string)
	return s
}

// pickInt returns the integer, or math.MinInt when the value is present but not an integer.
func pickInt(obj map[string]any, name string, fallback int) int {
	v, ok := pick(obj, name)
	if !ok {
		return fallback
	}
	if f, isNumber := v.(float64); isNumber && f == math.Trunc(f) && math.Abs(f) < 1e9 {
		return int(f)
	}
	return math.MinInt
}

// loadTarget reads a WindowsSshLinkTarget v1 JSON file.
func loadTarget(file string) (*Target, error) {
	info, err := os.Stat(file)
	if err != nil {
		return nil, err
	}
	if info.Size() > 1024*1024 {
		return nil, errors.New("目标文件过大。")
	}
	text, err := readText(file)
	if err != nil {
		return nil, err
	}
	var raw map[string]any
	if err := json.Unmarshal([]byte(text), &raw); err != nil {
		return nil, fail("目标文件不是有效 JSON：%s", err.Error())
	}
	t := newTarget(pickString(raw, "Alias", ""), pickString(raw, "Ip", ""), pickInt(raw, "Port", 22), pickString(raw, "User", ""))
	t.Format = pickString(raw, "Format", "WindowsSshLinkTarget")
	t.Version = pickInt(raw, "Version", 1)
	t.Computer = pickString(raw, "Computer", "")
	if created, ok := pick(raw, "Created"); ok {
		s := fmt.Sprint(created)
		t.Created = &s
	}
	if t.Format != "WindowsSshLinkTarget" && t.Format != "WindowsSshWizardTarget" || t.Version != 1 {
		return nil, errors.New("目标文件格式不支持。")
	}
	if err := validateTarget(t); err != nil {
		return nil, err
	}
	rawKeys, _ := pick(raw, "HostKeys")
	list, isList := rawKeys.([]any)
	if !isList || len(list) < 1 || len(list) > 10 {
		return nil, errors.New("主机密钥数量异常。")
	}
	for _, item := range list {
		obj, _ := item.(map[string]any)
		k := HostKey{Line: pickString(obj, "Line", ""), Fingerprint: pickString(obj, "Fingerprint", "")}
		pub, err := parsePublicKey(k.Line)
		if obj == nil || k.Line == "" || err != nil || pub.Fingerprint != k.Fingerprint {
			return nil, errors.New("目标文件公钥/指纹不一致。")
		}
		t.HostKeys = append(t.HostKeys, k)
	}
	return t, nil
}

type configLine struct{ text, eol string }

func splitLines(text string) []configLine {
	var lines []configLine
	for i := 0; i < len(text); {
		j := strings.IndexByte(text[i:], '\n')
		if j < 0 {
			lines = append(lines, configLine{text[i:], ""})
			break
		}
		j += i
		if j > i && text[j-1] == '\r' {
			lines = append(lines, configLine{text[i : j-1], "\r\n"})
		} else {
			lines = append(lines, configLine{text[i:j], "\n"})
		}
		i = j + 1
	}
	return lines
}

func joinLines(lines []configLine) string {
	var b strings.Builder
	for _, l := range lines {
		b.WriteString(l.text + l.eol)
	}
	return b.String()
}

// splitArgs is the OpenSSH-style argument split: whitespace separated, double/single quotes, backslash escapes.
func splitArgs(text string) []string {
	out := []string{}
	var current strings.Builder
	has := false
	var quote rune
	runes := []rune(text)
	for i := 0; i < len(runes); i++ {
		c := runes[i]
		switch {
		case quote != 0:
			if c == '\\' && i+1 < len(runes) && (runes[i+1] == quote || runes[i+1] == '\\') {
				i++
				current.WriteRune(runes[i])
			} else if c == quote {
				quote = 0
			} else {
				current.WriteRune(c)
			}
		case unicode.IsSpace(c) || c == 0xFEFF:
			if has {
				out, has = append(out, current.String()), false
				current.Reset()
			}
		case c == '"' || c == '\'':
			quote, has = c, true
		case c == '\\' && i+1 < len(runes) && strings.ContainsRune(`\"' `, runes[i+1]):
			i++
			current.WriteRune(runes[i])
			has = true
		default:
			current.WriteRune(c)
			has = true
		}
	}
	if has {
		out = append(out, current.String())
	}
	return out
}

func firstArg(text string) string {
	if args := splitArgs(text); len(args) > 0 {
		return args[0]
	}
	return ""
}

type directive struct {
	indent, keyword, separator, value, key string
	args                                   []string
	included                               []*parsedConfig
}

var directiveShape = regexp.MustCompile(`^(\s*)([A-Za-z][A-Za-z0-9]*)(\s*=\s*|\s+)(.*)$`)

// parseDirective gives the keyword/value of a config line, or nil for blank and comment lines. Accepts `Key value`
// and `Key=value`.
func parseDirective(text string) *directive {
	m := directiveShape.FindStringSubmatch(text)
	if m == nil || strings.HasPrefix(strings.TrimLeftFunc(text, unicode.IsSpace), "#") {
		return nil
	}
	return &directive{indent: m[1], keyword: m[2], separator: m[3], value: m[4], key: strings.ToLower(m[2])}
}

var (
	beginShape = regexp.MustCompile(`^# BEGIN WINDOWS-SSH-LINK (.+)$`)
	endShape   = regexp.MustCompile(`^# END WINDOWS-SSH-LINK (.+)$`)
	osLine     = regexp.MustCompile(`(?i)^#\s*os:\s*(windows|macos|linux)\s*$`)
)

func concrete(pattern string) bool {
	return pattern != "" && !strings.ContainsAny(pattern, "*?") && !strings.HasPrefix(pattern, "!")
}

type block struct {
	tag        string
	begin, end int
	os         string
}

type option struct {
	value string
	line  int
}

type section struct {
	kind     string
	line     int
	dir      *directive
	patterns []string
	block    *block
	options  map[string]option
	end      int // exclusive; -1 while open
}

type parsedConfig struct {
	lines      []configLine
	blocks     []*block
	sections   []*section
	directives []*directive
}

// parseConfig splits one config text into blocks (managed regions) and sections (Host/Match … up to the next
// Host/Match). A section never extends across a managed-block boundary for editing purposes (end is exclusive).
func parseConfig(text string) *parsedConfig {
	p := &parsedConfig{lines: splitLines(text)}
	for i := 0; i < len(p.lines); i++ {
		begin := beginShape.FindStringSubmatch(p.lines[i].text)
		if begin == nil {
			continue
		}
		tag, end := begin[1], -1
		for j := i + 1; j < len(p.lines); j++ {
			if m := endShape.FindStringSubmatch(p.lines[j].text); m != nil && m[1] == tag {
				end = j
				break
			}
		}
		if end < 0 {
			continue
		}
		b := &block{tag: tag, begin: i, end: end}
		for _, l := range p.lines[i+1 : end] {
			if m := osLine.FindStringSubmatch(l.text); m != nil {
				b.os = strings.ToLower(m[1])
				break
			}
		}
		p.blocks = append(p.blocks, b)
		i = end
	}
	blockAt := func(index int) *block {
		for _, b := range p.blocks {
			if index > b.begin && index < b.end {
				return b
			}
		}
		return nil
	}
	closeAt := func(s *section, index int) {
		if s.end < 0 || index < s.end {
			s.end = index
		}
	}
	var current *section
	for index, l := range p.lines {
		d := parseDirective(l.text)
		if current != nil && (beginShape.MatchString(l.text) || endShape.MatchString(l.text)) {
			closeAt(current, index)
		}
		if d == nil {
			continue
		}
		p.directives = append(p.directives, d)
		d.args = splitArgs(d.value)
		switch d.key {
		case "host", "match":
			if current != nil {
				closeAt(current, index)
			}
			current = &section{kind: d.key, line: index, dir: d, patterns: []string{}, block: blockAt(index), options: map[string]option{}, end: -1}
			if d.key == "host" {
				current.patterns = d.args
			}
			p.sections = append(p.sections, current)
			continue
		case "include":
			continue
		}
		if current != nil {
			if _, seen := current.options[d.key]; !seen {
				current.options[d.key] = option{value: firstArg(d.value), line: index}
			}
		}
	}
	for _, s := range p.sections {
		if s.end < 0 {
			s.end = len(p.lines)
		}
	}
	return p
}

func (p *parsedConfig) sectionManaging(alias string) *section {
	for _, s := range p.sections {
		if s.kind == "host" && s.block != nil && s.block.tag == strings.ToLower(alias) &&
			slices.ContainsFunc(s.patterns, func(x string) bool { return sameAlias(x, alias) }) {
			return s
		}
	}
	return nil
}

// HostEntry is one concrete Host of the config.
type HostEntry struct {
	Alias, IP    string
	Port         int
	User         *string
	OS           *string
	Managed      bool
	IdentityFile *string
	Included     bool
	File         string
}

func (e HostEntry) HostID() string { return hostIDOf(e.IP, e.Port) }

// parseIntLoose is JS parseInt(text, 10): leading digits after optional spaces and sign; ok=false when none.
func parseIntLoose(text string) (int, bool) {
	s := strings.TrimLeftFunc(text, unicode.IsSpace)
	sign, i := 1, 0
	if i < len(s) && (s[i] == '+' || s[i] == '-') {
		if s[i] == '-' {
			sign = -1
		}
		i++
	}
	start := i
	for i < len(s) && s[i] >= '0' && s[i] <= '9' {
		i++
	}
	if i == start {
		return 0, false
	}
	n, err := strconv.Atoi(s[start:i])
	if err != nil {
		return 0, false
	}
	return sign * n, true
}

func hostEntries(p *parsedConfig, included bool) []HostEntry {
	var entries []HostEntry
	for _, s := range p.sections {
		if s.kind != "host" {
			continue
		}
		optionPtr := func(key string) *string {
			if o, ok := s.options[key]; ok {
				v := o.value
				return &v
			}
			return nil
		}
		for _, pattern := range s.patterns {
			if !concrete(pattern) {
				continue
			}
			managed := !included && s.block != nil && s.block.tag == strings.ToLower(pattern)
			e := HostEntry{Alias: pattern, IP: pattern, Port: 22, User: optionPtr("user"), Managed: managed, IdentityFile: optionPtr("identityfile"), Included: included}
			if h := optionPtr("hostname"); h != nil {
				e.IP = *h
			}
			portText := "22"
			if v := optionPtr("port"); v != nil {
				portText = *v
			}
			if port, ok := parseIntLoose(portText); ok {
				e.Port = port
			}
			if managed {
				os := "windows"
				if s.block.os != "" {
					os = s.block.os
				}
				e.OS = &os
			}
			entries = append(entries, e)
		}
	}
	return entries
}

func isAbsWindows(p string) bool {
	return filepath.IsAbs(p) || strings.HasPrefix(p, `\`) || strings.HasPrefix(p, "/")
}

func expandInclude(pattern, sshDir, home string) []string {
	p := pattern
	if strings.HasPrefix(p, "~") {
		p = filepath.Join(home, p[1:])
	}
	if !isAbsWindows(p) {
		p = filepath.Join(sshDir, p)
	}
	dir, base := filepath.Dir(p), filepath.Base(p)
	if !strings.ContainsAny(base, "*?") {
		return []string{p}
	}
	var re strings.Builder
	re.WriteString("(?i)^")
	for _, c := range base {
		switch c {
		case '*':
			re.WriteString(".*")
		case '?':
			re.WriteString(".")
		default:
			re.WriteString(regexp.QuoteMeta(string(c)))
		}
	}
	re.WriteString("$")
	match := regexp.MustCompile(re.String())
	items, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	var names []string
	for _, item := range items {
		if match.MatchString(item.Name()) {
			names = append(names, item.Name())
		}
	}
	slices.Sort(names)
	files := make([]string, len(names))
	for i, name := range names {
		files[i] = filepath.Join(dir, name)
	}
	return files
}

type hostLookup struct{ sshDir, home string }

// listHosts gives every concrete Host in the config, in file order, first definition wins. Files pulled in through
// Include are listed read-only (treated like hand-written entries).
func listHosts(text string, where *hostLookup) []HostEntry {
	hosts, _ := parseHostInventory(text, where)
	return hosts
}

func parseHostInventory(text string, where *hostLookup) ([]HostEntry, *parsedConfig) {
	parsed := parseConfig(text)
	entries := hostEntries(parsed, false)
	if where != nil {
		files := map[string]*parsedConfig{}
		var visit func(p *parsedConfig, depth int)
		visit = func(p *parsedConfig, depth int) {
			if depth > 4 {
				return
			}
			for _, d := range p.directives {
				if d.key != "include" {
					continue
				}
				for _, pattern := range d.args {
					for _, file := range expandInclude(pattern, where.sshDir, where.home) {
						key := strings.ToLower(file)
						if sub, seen := files[key]; seen {
							if sub != nil {
								d.included = append(d.included, sub)
							}
							continue
						}
						files[key] = nil
						content, err := readText(file)
						if err != nil {
							continue
						}
						sub := parseConfig(content)
						files[key] = sub
						d.included = append(d.included, sub)
						for _, e := range hostEntries(sub, true) {
							e.File = file
							entries = append(entries, e)
						}
						visit(sub, depth+1)
					}
				}
			}
		}
		visit(parsed, 0)
	}
	seen := map[string]bool{}
	var unique []HostEntry
	for _, e := range entries {
		if key := strings.ToLower(e.Alias); !seen[key] {
			seen[key] = true
			unique = append(unique, e)
		}
	}
	return unique, parsed
}

// PublicHost is the host shape of `connect list` and the web API.
type PublicHost struct {
	Alias    string    `json:"alias"`
	IP       string    `json:"ip"`
	Port     int       `json:"port"`
	User     *string   `json:"user"`
	OS       *string   `json:"os"`
	Managed  bool      `json:"managed"`
	LastTest *LastTest `json:"lastTest"`
}

func clientConfig(existing string, t *Target, key string) (string, error) {
	return clientConfigWithOS(existing, t, key, "")
}

func clientConfigWithOS(existing string, t *Target, key, targetOS string) (string, error) {
	if err := validateTarget(t); err != nil {
		return "", err
	}
	if strings.ContainsAny(key, "\r\n\"\x00") {
		return "", errors.New("私钥路径含非法字符。")
	}
	tag := tagOf(t.Alias)
	pattern := regexp.MustCompile(`(?m)^# BEGIN ` + regexp.QuoteMeta(tag) + `\r?\n[\s\S]*?^# END ` + regexp.QuoteMeta(tag) + `\r?\n?`)
	found := pattern.FindAllString(existing, -1)
	if len(found) > 1 {
		return "", errors.New("重复受管区块。")
	}
	osText := ""
	if ValidPairOS(targetOS) {
		osText = "# os: " + targetOS
	} else if len(found) == 1 {
		for _, l := range splitLines(found[0]) {
			if osLine.MatchString(l.text) {
				osText = l.text
				break
			}
		}
	}
	clean := pattern.ReplaceAllLiteralString(existing, "")
	for _, s := range parseConfig(clean).sections {
		if s.kind == "host" && slices.ContainsFunc(s.patterns, func(p string) bool { return sameAlias(p, t.Alias) }) {
			return "", usage("别名已由其他配置管理；换唯一别名或人工合并，不覆盖。").withField("alias")
		}
	}
	n := eolOf(existing)
	body := []string{"# BEGIN " + tag}
	if osText != "" {
		body = append(body, osText)
	}
	body = append(body, "Host "+t.Alias, "    HostName "+t.Ip, "    User "+strings.ReplaceAll(t.User, `\`, `\\`),
		fmt.Sprintf("    Port %d", t.Port), `    IdentityFile "`+strings.ReplaceAll(key, `\`, "/")+`"`, "    IdentitiesOnly yes",
		"    ServerAliveInterval 30", "    ServerAliveCountMax 3", "Host *", "# END "+tag)
	return strings.Join(body, n) + n + clean, nil
}

func findHost(text, alias string, where *hostLookup) *HostEntry {
	for _, e := range listHosts(text, where) {
		if sameAlias(e.Alias, alias) {
			return &e
		}
	}
	return nil
}

// aliasTaken says whether name is already used by some Host (or managed tag) other than except.
func aliasTaken(text, name, except string, where *hostLookup) bool {
	for _, b := range parseConfig(text).blocks {
		if b.tag == strings.ToLower(name) && !(except != "" && b.tag == strings.ToLower(except)) {
			return true
		}
	}
	for _, e := range listHosts(text, where) {
		if sameAlias(e.Alias, name) && !(except != "" && sameAlias(e.Alias, except)) {
			return true
		}
	}
	return false
}

func notManaged(alias string) error {
	return usage("「" + alias + "」不是本程序管理的连接。").withCode("NOT_MANAGED")
}

func renameManaged(text, alias, newAlias string) (string, error) {
	parsed := parseConfig(text)
	s := parsed.sectionManaging(alias)
	if s == nil {
		return "", notManaged(alias)
	}
	lines := slices.Clone(parsed.lines)
	lines[s.block.begin].text = "# BEGIN " + tagOf(newAlias)
	lines[s.block.end].text = "# END " + tagOf(newAlias)
	patterns := make([]string, len(s.patterns))
	for i, p := range s.patterns {
		patterns[i] = p
		if sameAlias(p, alias) {
			patterns[i] = newAlias
		}
	}
	lines[s.line].text = s.dir.indent + s.dir.keyword + s.dir.separator + strings.Join(patterns, " ")
	return joinLines(lines), nil
}

func isBlankOrComment(text string) bool {
	trimmed := strings.TrimLeftFunc(text, unicode.IsSpace)
	return strings.TrimSpace(text) == "" || strings.HasPrefix(trimmed, "#")
}

// adoptHost wraps a hand-written single-name Host section in managed markers without moving or rewriting its lines.
func adoptHost(text, alias string) (string, error) {
	parsed := parseConfig(text)
	var s *section
	for _, candidate := range parsed.sections {
		if candidate.kind == "host" && candidate.block == nil && slices.ContainsFunc(candidate.patterns, func(p string) bool { return sameAlias(p, alias) }) {
			s = candidate
			break
		}
	}
	if s == nil {
		return "", usage("在 ~/.ssh/config 里找不到可接管的「" + alias + "」。").withCode("NO_SUCH_HOST")
	}
	if len(s.patterns) != 1 {
		return "", usage("「" + alias + "」和其他名字写在同一行 Host 里（" + strings.Join(s.patterns, " ") + "），先手动拆成单独的一段再接管。")
	}
	last := s.end - 1
	for last > s.line && isBlankOrComment(parsed.lines[last].text) {
		last--
	}
	lines := slices.Clone(parsed.lines)
	n := cmp.Or(lines[s.line].eol, eolOf(text))
	tag := tagOf(s.patterns[0])
	endLine := configLine{"# END " + tag, lines[last].eol}
	if lines[last].eol == "" {
		lines[last].eol = n
	}
	lines = slices.Insert(lines, last+1, endLine)
	lines = slices.Insert(lines, s.line, configLine{"# BEGIN " + tag, n})
	return joinLines(lines), nil
}

// hostChanges are the HostName / User / Port values to set; nil leaves one alone.
type hostChanges struct{ ip, user, port *string }

// editManaged changes HostName / User / Port of a managed section in place; missing directives are added after the
// Host line.
func editManaged(text, alias string, changes hostChanges) (string, error) {
	parsed := parseConfig(text)
	s := parsed.sectionManaging(alias)
	if s == nil {
		return "", notManaged(alias)
	}
	lines := slices.Clone(parsed.lines)
	n := cmp.Or(lines[s.line].eol, eolOf(text))
	if changes.user != nil {
		escaped := strings.ReplaceAll(*changes.user, `\`, `\\`)
		changes.user = &escaped
	}
	keys := []struct {
		key, name string
		value     *string
	}{{"hostname", "HostName", changes.ip}, {"user", "User", changes.user}, {"port", "Port", changes.port}}
	var inserts []configLine
	anchor := s.line
	for _, k := range keys {
		if o, ok := s.options[k.key]; ok {
			anchor = max(anchor, o.line)
		}
		if k.value == nil {
			continue
		}
		if o, ok := s.options[k.key]; ok {
			d := parseDirective(lines[o.line].text)
			lines[o.line].text = d.indent + d.keyword + d.separator + *k.value
		} else {
			inserts = append(inserts, configLine{"    " + k.name + " " + *k.value, n})
		}
	}
	if len(inserts) > 0 {
		if lines[anchor].eol == "" {
			lines[anchor].eol = n
			inserts[len(inserts)-1].eol = ""
		}
		lines = slices.Insert(lines, anchor+1, inserts...)
	}
	return joinLines(lines), nil
}

// removeManaged deletes a managed block (and one blank line right after it, so blank lines do not pile up).
func removeManaged(text, alias string) (string, error) {
	parsed := parseConfig(text)
	s := parsed.sectionManaging(alias)
	if s == nil {
		return "", notManaged(alias)
	}
	stop := s.block.end + 1
	if stop < len(parsed.lines) && strings.TrimSpace(parsed.lines[stop].text) == "" {
		stop++
	}
	return joinLines(append(slices.Clone(parsed.lines[:s.block.begin]), parsed.lines[stop:]...)), nil
}

// sshMap turns `ssh -G` output into the first value per keyword (C# Config.Map).
func sshMap(text string) map[string]string {
	m := map[string]string{}
	for _, line := range strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n") {
		k, v, ok := strings.Cut(line, " ")
		if !ok {
			continue
		}
		key := strings.ToLower(k)
		if _, exists := m[key]; !exists {
			m[key] = v
		}
	}
	return m
}

func matchEffective(m map[string]string, t *Target) error {
	if m["hostname"] != t.Ip || !strings.EqualFold(m["user"], t.User) || m["port"] != strconv.Itoa(t.Port) {
		return errors.New("ssh -G 实际地址/账号/端口与目标不同；先核对 config/Include/Match。")
	}
	return nil
}
