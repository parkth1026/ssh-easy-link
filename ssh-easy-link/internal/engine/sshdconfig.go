package engine

// sshd_config rewrites (C# Config.Server / DropStaleListen / temp password markers). The marker texts are read by
// target machines and by the C# version, so they must stay byte-identical. Go's RE2 has no lookaround, so the JS
// patterns that used it are applied line by line here.

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

const (
	tempPasswordMark   = "# ssh-link temp-password: removed by 'ssh-link connect link' after key login works"
	tempDisabledPrefix = "# ssh-link temp-disabled: "
)

var (
	tempHeader      = regexp.MustCompile(`(?m)^# ssh-link temp-password:[^\r\n]*\r?\n[ \t]*PasswordAuthentication[ \t]+yes[ \t]*(?:\r?\n[ \t]*AuthenticationMethods[ \t]+any[ \t]*)?(?:\r?\n|$)`)
	tempDisabled    = regexp.MustCompile(`(?m)^# ssh-link temp-disabled: ([^\r\n]*)`)
	oldServerBlocks = regexp.MustCompile(`(?m)^# BEGIN WINDOWS-SSH-(?:LINK|WIZARD)\r?\n[\s\S]*?^# END WINDOWS-SSH-(?:LINK|WIZARD)\r?\n?`)
	matchLine       = regexp.MustCompile(`(?i)^\s*Match\s`)
	portOrPubkey    = regexp.MustCompile(`(?i)^\s*(Port|PubkeyAuthentication)\s`)
	listenLine      = regexp.MustCompile(`(?i)^([ \t]*ListenAddress[ \t]+(\S+)[ \t]*)$`)
	passwordNo      = regexp.MustCompile(`(?im)^[ \t]*PasswordAuthentication[ \t]+no(?:[ \t]+|#|\r?$)`)
	methodsLine     = regexp.MustCompile(`(?i)^[ \t]*AuthenticationMethods[ \t]+(\S.*)$`)
	passwordLines   = regexp.MustCompile(`(?im)^([ \t]*(?:PasswordAuthentication|AuthenticationMethods)[ \t]+\S[^\r\n]*)`)
	rulePattern     = regexp.MustCompile(`^WindowsSshLink-(?:\d+-\d+-\d+-\d+|Any)-\d+$`)
	firewallPattern = regexp.MustCompile(`^WindowsSshLink-(?:Http-)?(?:\d+-\d+-\d+-\d+|Any)-\d+$`)
)

// mapLines applies f to every line body (without its \r\n or \n) and keeps the terminators.
func mapLines(text string, f func(string) string) string {
	parts := strings.Split(text, "\n")
	for i, part := range parts {
		body, cr := strings.CutSuffix(part, "\r")
		parts[i] = f(body)
		if cr {
			parts[i] += "\r"
		}
	}
	return strings.Join(parts, "\n")
}

func serverConfig(existing string, port int) string {
	clean := oldServerBlocks.ReplaceAllLiteralString(existing, "")
	match := false
	lines := strings.Split(strings.ReplaceAll(clean, "\r\n", "\n"), "\n")
	for i, line := range lines {
		if matchLine.MatchString(line) {
			match = true
		}
		if !match && portOrPubkey.MatchString(line) {
			lines[i] = "# ssh-link previous: " + line
		}
	}
	return fmt.Sprintf("# BEGIN WINDOWS-SSH-LINK\r\nPort %d\r\nPubkeyAuthentication yes\r\n# END WINDOWS-SSH-LINK\r\n", port) + strings.Join(lines, "\r\n")
}

// dropStaleListen comments out a ListenAddress copied from an older image/IP (sshd fails to bind it); wildcard,
// loopback and current NIC addresses stay.
func dropStaleListen(existing string, ips []string) string {
	keep := []string{"0.0.0.0", "::", "127.0.0.1", "::1", "localhost"}
	for _, ip := range ips {
		keep = append(keep, strings.ToLower(ip))
	}
	return mapLines(existing, func(line string) string {
		m := listenLine.FindStringSubmatch(line)
		if m == nil {
			return line
		}
		value, address := m[2], m[2]
		if strings.HasPrefix(value, "[") {
			end := strings.IndexByte(value, ']')
			if end < 0 {
				end = len(value) - 1 // JS slice(1, -1)
			}
			address = value[1:max(end, 1)]
		} else if strings.Count(value, ":") == 1 {
			address = value[:strings.IndexByte(value, ':')]
		}
		if slices.Contains(keep, strings.ToLower(address)) {
			return line
		}
		return "# ssh-link stale: " + strings.TrimSpace(m[1])
	})
}

func dropTempPassword(text string) string {
	return tempDisabled.ReplaceAllString(tempHeader.ReplaceAllLiteralString(text, ""), "${1}")
}

func hasTempPassword(text string) bool {
	return tempHeader.MatchString(text) || strings.Contains(text, tempDisabledPrefix)
}

func hasPasswordRestriction(text string) bool {
	clean := dropTempPassword(text)
	if passwordNo.MatchString(clean) {
		return true
	}
	for _, raw := range strings.Split(clean, "\n") {
		if m := methodsLine.FindStringSubmatch(strings.TrimSuffix(raw, "\r")); m != nil {
			value := strings.ToLower(m[1])
			if !(strings.HasPrefix(value, "any") && (len(value) == 3 || strings.ContainsRune(" \t#", rune(value[3])))) {
				return true
			}
		}
	}
	return false
}

func enableTempPassword(text string) string {
	commented := passwordLines.ReplaceAllString(dropTempPassword(text), tempDisabledPrefix+"${1}")
	return tempPasswordMark + "\r\nPasswordAuthentication yes\r\nAuthenticationMethods any\r\n" + commented
}

// authMethodsFrom reads the methods from ssh -v "Authentications that can continue: a,b" (ok=false when absent).
func authMethodsFrom(stderr string) (string, bool) {
	const prefix = "Authentications that can continue:"
	for _, line := range strings.Split(stderr, "\n") {
		if _, after, ok := strings.Cut(line, prefix); ok {
			return jsTrim(after), true
		}
	}
	return "", false
}

func supportsPassword(methods string) bool {
	for _, m := range strings.Split(methods, ",") {
		if m = strings.ToLower(jsTrim(m)); m == "password" || m == "keyboard-interactive" {
			return true
		}
	}
	return false
}

// sshdAuthMethodsAllowPasswordAlone follows sshd_config(5) AuthenticationMethods:
// whitespace separates alternatives (OR), and commas within an alternative require every listed method (AND).
func sshdAuthMethodsAllowPasswordAlone(methods string) bool {
	trimmed := strings.ToLower(strings.TrimSpace(methods))
	if trimmed == "" || trimmed == "any" {
		return true
	}
	for _, alt := range strings.Fields(trimmed) {
		if alt == "any" {
			return true
		}
		allPassword := true
		for _, m := range strings.Split(alt, ",") {
			m = strings.TrimSpace(m)
			if m != "password" && !strings.HasPrefix(m, "keyboard-interactive") {
				allPassword = false
				break
			}
		}
		if allPassword {
			return true
		}
	}
	return false
}

func effectiveAllowsPassword(m map[string]string) bool {
	password, methods := "yes", "any"
	if v, ok := m["passwordauthentication"]; ok {
		password = v
	}
	if v, ok := m["authenticationmethods"]; ok {
		methods = v
	}
	return password == "yes" && strings.ToLower(methods) == "any"
}

// ruleName is WindowsSshLink-<peer with dashes | Any>-<port>; restore only removes rules matching this shape.
func ruleName(peer string, port int) string {
	if peer == "" {
		peer = "Any"
	}
	return fmt.Sprintf("WindowsSshLink-%s-%d", strings.ReplaceAll(peer, ".", "-"), port)
}

func stripSshdInlineComment(line string) string {
	if idx := strings.IndexByte(line, '#'); idx >= 0 {
		return strings.TrimSpace(line[:idx])
	}
	return strings.TrimSpace(line)
}

func parseSshdPort(text string, fallback int) int {
	if fallback < 1 || fallback > 65535 {
		fallback = 22
	}
	for _, raw := range strings.Split(text, "\n") {
		line := strings.TrimSpace(strings.TrimSuffix(raw, "\r"))
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if matchLine.MatchString(line) {
			break
		}
		fields := strings.Fields(stripSshdInlineComment(line))
		if len(fields) >= 2 && strings.EqualFold(fields[0], "Port") {
			if p, err := strconv.Atoi(fields[1]); err == nil && p >= 1 && p <= 65535 {
				return p
			}
		}
	}
	return fallback
}

func parseSshdPasswordLogin(text string) bool {
	password := ""
	methods := ""
	for _, raw := range strings.Split(text, "\n") {
		line := strings.TrimSpace(strings.TrimSuffix(raw, "\r"))
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if matchLine.MatchString(line) {
			break
		}
		fields := strings.Fields(stripSshdInlineComment(line))
		if len(fields) < 2 {
			continue
		}
		if password == "" && strings.EqualFold(fields[0], "PasswordAuthentication") {
			password = strings.ToLower(fields[1])
		} else if methods == "" && strings.EqualFold(fields[0], "AuthenticationMethods") {
			methods = strings.ToLower(strings.Join(fields[1:], " "))
		}
	}
	if password == "" {
		password = "yes"
	}
	return password == "yes" && sshdAuthMethodsAllowPasswordAlone(methods)
}

func setSshdPasswordLogin(existing string, enabled bool) string {
	val := "no"
	if enabled {
		val = "yes"
	}
	directive := "PasswordAuthentication " + val
	eol := eolOf(existing)
	clean := dropTempPassword(existing)
	rawLines := strings.Split(strings.ReplaceAll(clean, "\r\n", "\n"), "\n")
	inMatch := false
	replaced := false
	matchIdx := -1
	for i, line := range rawLines {
		trimmed := strings.TrimSpace(line)
		if !inMatch && matchLine.MatchString(line) {
			inMatch = true
			matchIdx = i
		}
		if inMatch || trimmed == "" || strings.HasPrefix(trimmed, "#") {
			continue
		}
		fields := strings.Fields(stripSshdInlineComment(trimmed))
		if len(fields) >= 2 && strings.EqualFold(fields[0], "PasswordAuthentication") {
			if !replaced {
				rawLines[i] = directive
				replaced = true
			} else {
				rawLines[i] = "# ssh-link previous: " + line
			}
		} else if enabled && len(fields) >= 2 && strings.EqualFold(fields[0], "AuthenticationMethods") {
			rest := strings.ToLower(strings.Join(fields[1:], " "))
			if !sshdAuthMethodsAllowPasswordAlone(rest) {
				rawLines[i] = "# ssh-link previous: " + line
			}
		}
	}
	if !replaced {
		switch {
		case matchIdx >= 0:
			rawLines = slices.Insert(rawLines, matchIdx, directive)
		case len(rawLines) > 0 && rawLines[len(rawLines)-1] == "":
			rawLines = slices.Insert(rawLines, len(rawLines)-1, directive)
		default:
			rawLines = append(rawLines, directive, "")
		}
	}
	return strings.Join(rawLines, eol)
}

func setSshdPort(existing string, port int) string {
	directive := fmt.Sprintf("Port %d", port)
	eol := eolOf(existing)
	rawLines := strings.Split(strings.ReplaceAll(existing, "\r\n", "\n"), "\n")
	inMatch := false
	replaced := false
	for i, line := range rawLines {
		trimmed := strings.TrimSpace(line)
		if !inMatch && matchLine.MatchString(line) {
			inMatch = true
		}
		if inMatch || trimmed == "" || strings.HasPrefix(trimmed, "#") {
			continue
		}
		fields := strings.Fields(stripSshdInlineComment(trimmed))
		if len(fields) >= 2 && strings.EqualFold(fields[0], "Port") {
			if !replaced {
				rawLines[i] = directive
				replaced = true
			} else {
				rawLines[i] = "# ssh-link previous: " + line
			}
		}
	}
	if !replaced {
		rawLines = slices.Insert(rawLines, 0, directive)
	}
	return strings.Join(rawLines, eol)
}

func ensureLinuxSshdPrivSepDir(sandboxDir string) {
	if sandboxDir == "" && posixModeModel && os.Geteuid() == 0 && exists("/run") && !exists("/run/sshd") {
		_ = os.MkdirAll("/run/sshd", 0o755)
	}
}

func validateAndWriteSshdConfigFile(ctx context.Context, cfgPath, updated, sandboxDir string, check func(context.Context, string) error) error {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := os.MkdirAll(filepath.Dir(cfgPath), 0o755); err != nil {
		return err
	}
	candidate := cfgPath + ".ssh-link-check-" + hex32()
	if err := createNewMode(candidate, updated, 0o600); err != nil {
		return err
	}
	defer os.Remove(candidate)
	if check != nil {
		ensureLinuxSshdPrivSepDir(sandboxDir)
		if err := check(ctx, candidate); err != nil {
			return err
		}
	}
	return atomicWrite(cfgPath, updated)
}
