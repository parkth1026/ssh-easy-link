package engine

import (
	"context"
	"crypto/hmac"
	"crypto/sha1"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"
)

type PublicKey struct {
	Line, Type, Blob, Comment, Fingerprint string
}

var publicKeyShape = regexp.MustCompile(`^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com)\s+([A-Za-z0-9+/]+={0,2})(?:\s+([^\r\n]*))?$`)
var revokeFingerprintShape = regexp.MustCompile(`^SHA256:[A-Za-z0-9+/]{16,64}=*$`)

func ValidRevokeFingerprint(fp string) bool {
	return revokeFingerprintShape.MatchString(fp)
}

func parsePublicKey(text string) (*PublicKey, error) {
	line := jsTrim(text)
	if strings.Contains(line, "PRIVATE KEY") || strings.ContainsAny(line, "\r\n") {
		return nil, errors.New("只接受完整单行 .pub 公钥，不能是私钥或多行。")
	}
	m := publicKeyShape.FindStringSubmatch(line)
	if m == nil {
		return nil, errors.New("不支持或无效的公钥格式。")
	}
	// Padding optional, like Node's Buffer.from(…, 'base64').
	raw, err := base64.RawStdEncoding.DecodeString(strings.TrimRight(m[2], "="))
	if err != nil || len(raw) < 8 {
		return nil, errors.New("公钥过短。")
	}
	size := binary.BigEndian.Uint32(raw)
	if size > 80 || int(size)+4 >= len(raw) || string(raw[4:4+size]) != m[1] {
		return nil, errors.New("公钥类型与内容不一致。")
	}
	sum := sha256.Sum256(raw)
	return &PublicKey{Line: line, Type: m[1], Blob: m[2], Comment: jsTrim(m[3]), Fingerprint: "SHA256:" + base64.RawStdEncoding.EncodeToString(sum[:])}, nil
}

// presentIn reports whether the same type+blob is already present (ignoring comments, keeping options such as from=).
func (k *PublicKey) presentIn(existing string) bool {
	for _, line := range strings.Split(existing, "\n") {
		if strings.HasPrefix(strings.TrimLeft(line, " \t\r\v\f"), "#") {
			continue
		}
		fields := strings.Fields(line)
		for i := 0; i+1 < len(fields); i++ {
			if fields[i] == k.Type && fields[i+1] == k.Blob {
				return true
			}
		}
	}
	return false
}

func mergeKey(existing string, k *PublicKey) string {
	if k.presentIn(existing) {
		return existing
	}
	sep := "\r\n"
	if jsTrim(existing) == "" {
		sep = ""
	}
	return trimEOL(existing) + sep + k.Line + "\r\n"
}

func isSupportedKeyAlgo(token string) bool {
	switch token {
	case "ssh-ed25519", "ssh-rsa", "ecdsa-sha2-nistp256", "ecdsa-sha2-nistp384", "ecdsa-sha2-nistp521",
		"sk-ssh-ed25519@openssh.com", "sk-ecdsa-sha2-nistp256@openssh.com":
		return true
	}
	return false
}

func parseAuthorizedKeyLine(rawLine string) (*PublicKey, bool) {
	trimmed := jsTrim(rawLine)
	if trimmed == "" || strings.HasPrefix(trimmed, "#") {
		return nil, false
	}
	if pub, err := parsePublicKey(trimmed); err == nil {
		return pub, true
	}
	inQuotes := false
	escaped := false
	tokenStart := 0
	for i := 0; i <= len(trimmed); i++ {
		atEnd := i == len(trimmed)
		ch := byte(0)
		if !atEnd {
			ch = trimmed[i]
		}
		if !atEnd && escaped {
			escaped = false
			continue
		}
		if !atEnd && ch == '\\' && inQuotes {
			escaped = true
			continue
		}
		if !atEnd && ch == '"' {
			inQuotes = !inQuotes
			continue
		}
		if atEnd || (!inQuotes && (ch == ' ' || ch == '\t')) {
			if i > tokenStart {
				tok := trimmed[tokenStart:i]
				if isSupportedKeyAlgo(tok) {
					if pub, err := parsePublicKey(trimmed[tokenStart:]); err == nil {
						return pub, true
					}
				}
			}
			tokenStart = i + 1
		}
	}
	return nil, false
}

func removeKeyByFingerprint(existing, fingerprint string) (string, *PublicKey, bool) {
	if jsTrim(existing) == "" {
		return existing, nil, false
	}
	eol := eolOf(existing)
	rawLines := strings.Split(strings.ReplaceAll(existing, "\r\n", "\n"), "\n")
	hadTrailingNewline := len(rawLines) > 0 && rawLines[len(rawLines)-1] == ""
	if hadTrailingNewline {
		rawLines = rawLines[:len(rawLines)-1]
	}
	kept := make([]string, 0, len(rawLines))
	var removed *PublicKey
	found := false
	for _, line := range rawLines {
		if pub, ok := parseAuthorizedKeyLine(line); ok && pub.Fingerprint == fingerprint {
			if removed == nil {
				removed = pub
			}
			found = true
			continue
		}
		kept = append(kept, line)
	}
	if !found {
		return existing, nil, false
	}
	if len(kept) == 0 {
		return "", removed, true
	}
	return strings.Join(kept, eol) + eol, removed, true
}

// validate cross-checks parsing and fingerprint with the real ssh-keygen.
func (k *PublicKey) validate(runner Runner) error {
	temp := filepath.Join(os.TempDir(), "ssh-link-key-"+hex32())
	defer os.Remove(temp)
	if err := createNew(temp, k.Line+"\n"); err != nil {
		return err
	}
	keygen, err := findTool("ssh-keygen")
	if err != nil {
		return err
	}
	r, err := runner.Must("OpenSSH 公钥校验", keygen, []string{"-lf", temp, "-E", "sha256"}, 20*time.Second, nil)
	if err != nil {
		return err
	}
	if !strings.Contains(r.Stdout, k.Fingerprint) {
		return errors.New("OpenSSH 指纹不一致。")
	}
	return nil
}

// hostLine is one known_hosts line for a host id and a public key line (comment dropped).
func hostLine(hostID, keyLine string) (string, error) {
	pub, err := parsePublicKey(keyLine)
	if err != nil {
		return "", err
	}
	return hostID + " " + pub.Type + " " + pub.Blob, nil
}

// fieldMatches says whether one known_hosts host field (comma list, plain or |1|salt|hash) names this host id.
func fieldMatches(field, hostID string) bool {
	for _, entry := range strings.Split(field, ",") {
		if strings.HasPrefix(entry, "|1|") {
			parts := strings.Split(entry, "|")
			if len(parts) < 4 {
				continue
			}
			salt, err := base64.StdEncoding.DecodeString(parts[2])
			if err != nil {
				continue
			}
			mac := hmac.New(sha1.New, salt)
			mac.Write([]byte(hostID))
			if base64.StdEncoding.EncodeToString(mac.Sum(nil)) == parts[3] {
				return true
			}
			continue
		}
		if strings.EqualFold(entry, hostID) {
			return true
		}
	}
	return false
}

type knownEntry struct {
	index                    int
	marker, keyType, keyBlob string
}

// entriesFor lists the known_hosts lines that name the host.
func entriesFor(text, hostID string) []knownEntry {
	var found []knownEntry
	for index, raw := range strings.Split(text, "\n") {
		line := jsTrim(raw)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		cols := strings.Fields(line)
		marker := ""
		if strings.HasPrefix(cols[0], "@") {
			marker, cols = cols[0], cols[1:]
		}
		if len(cols) >= 1 && fieldMatches(cols[0], hostID) {
			e := knownEntry{index: index, marker: marker}
			if len(cols) > 1 {
				e.keyType = cols[1]
			}
			if len(cols) > 2 {
				e.keyBlob = cols[2]
			}
			found = append(found, e)
		}
	}
	return found
}

// HostKey is a target host key entry ({ Line, Fingerprint }).
type HostKey struct {
	Line        string `json:"Line"`
	Fingerprint string `json:"Fingerprint"`
}

// knownHostsWith is C# Engine.KnownHostsWith: known_hosts text with the confirmed keys appended. Any existing entry
// for the host that is not one of allowed stops the operation — a host identity is never silently replaced.
func knownHostsWith(ctx context.Context, runner Runner, knownHostsPath, hostID string, allowed, keys []HostKey) (string, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := noLinks(knownHostsPath); err != nil {
		return "", err
	}
	text, err := readTextOr(knownHostsPath, "")
	if err != nil {
		return "", err
	}
	if jsTrim(text) != "" {
		keygen, err := findTool("ssh-keygen")
		if err != nil {
			return "", err
		}
		found, err := runner.RunContext(ctx, keygen, []string{"-F", hostID, "-f", knownHostsPath}, 20*time.Second, nil)
		if err != nil {
			return "", err
		}
		if found.ExitCode != 0 && found.ExitCode != 1 {
			if _, err := requireSuccess(found, nil, "查询 known_hosts"); err != nil {
				return "", err
			}
		}
		for _, line := range strings.Split(found.Stdout, "\n") {
			if jsTrim(line) == "" || strings.HasPrefix(line, "#") {
				continue
			}
			cols := strings.Fields(line)
			if strings.HasPrefix(cols[0], "@") {
				return "", errors.New("该主机已有 CA/撤销策略，需人工核实。")
			}
			if len(cols) < 3 || !slices.ContainsFunc(allowed, func(k HostKey) bool {
				p, err := parsePublicKey(k.Line)
				return err == nil && p.Type == cols[1] && p.Blob == cols[2]
			}) {
				return "", errors.New("已有主机指纹冲突；不自动删除或覆盖，请在目标本机确认是否重装/换机/IP复用。")
			}
		}
	}
	for _, k := range keys {
		line, err := hostLine(hostID, k.Line)
		if err != nil {
			return "", err
		}
		if !slices.ContainsFunc(strings.Split(text, "\n"), func(l string) bool { return strings.TrimSuffix(l, "\r") == line }) {
			sep := "\r\n"
			if text == "" {
				sep = ""
			}
			text = trimEOL(text) + sep + line + "\r\n"
		}
	}
	return text, nil
}

// withoutHost is known_hosts text without any line for the host. CA / revoked markers are refused (those are policy,
// not ours to drop).
func withoutHost(text, hostID string) (string, error) {
	drop := map[int]bool{}
	for _, e := range entriesFor(text, hostID) {
		if e.marker != "" {
			return "", errors.New("该主机已有 CA/撤销策略，需人工核实。")
		}
		drop[e.index] = true
	}
	var keep []string
	for i, line := range strings.Split(text, "\n") {
		if !drop[i] {
			keep = append(keep, line)
		}
	}
	return strings.Join(keep, "\n"), nil
}

// trustedKeys lists the trusted keys for a host as target HostKeys entries.
func trustedKeys(text, hostID string) []HostKey {
	var keys []HostKey
	for _, e := range entriesFor(text, hostID) {
		if e.marker != "" || e.keyType == "" || e.keyBlob == "" {
			continue
		}
		if p, err := parsePublicKey(e.keyType + " " + e.keyBlob); err == nil {
			keys = append(keys, HostKey{p.Line, p.Fingerprint})
		}
	}
	return keys
}
