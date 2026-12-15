package engine

// PowerShell that runs on the target through one SSH login (-EncodedCommand, so it works whether the target's
// default shell is cmd or PowerShell). Must stay Windows PowerShell 5.1 compatible and below cmd.exe's 8191-character
// limit. The texts live in remotescripts_text.go.

import (
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"strconv"
	"strings"
	"unicode/utf16"
)

const (
	resultMarker = "SSH-LINK-RESULT:"
	errorMarker  = "SSH-LINK-ERROR:"
)

func fillKey(template string, k *PublicKey) string {
	s := strings.Replace(template, "@LINE@", strings.ReplaceAll(k.Line, "'", "''"), 1)
	s = strings.Replace(s, "@TYPE@", k.Type, 1)
	return strings.Replace(s, "@BLOB@", k.Blob, 1)
}

// remoteScript adds our public key to the right authorized_keys file and tightens its ACL.
func remoteScript(k *PublicKey) string { return fillKey(addKeyTemplate, k) }

// revokeScript removes our public key from the target's authorized_keys (connect remove --revoke-remote); keeps a
// .ssh-link-bak copy.
func revokeScript(k *PublicKey) string { return fillKey(revokeKeyTemplate, k) }

func safeRevokeScript(k *PublicKey) string { return fillKey(safeRevokeKeyTemplate, k) }

func encodePowerShell(script string) string {
	units := utf16.Encode([]rune(script))
	raw := make([]byte, 2*len(units))
	for i, u := range units {
		binary.LittleEndian.PutUint16(raw[2*i:], u)
	}
	return base64.StdEncoding.EncodeToString(raw)
}

func encodedCommand(script string) string {
	return "powershell -NoProfile -NonInteractive -EncodedCommand " + encodePowerShell(script)
}

// remoteResult is the last SSH-LINK-RESULT JSON (parsed) and SSH-LINK-ERROR text a remote script printed.
type remoteOutcome struct {
	result   map[string]any
	errText  string
	hasError bool
}

func remoteResult(stdout string) (remoteOutcome, error) {
	var out remoteOutcome
	var resultPayload string
	for _, raw := range strings.Split(stdout, "\n") {
		line := jsTrim(raw)
		if rest, ok := strings.CutPrefix(line, resultMarker); ok {
			resultPayload = rest
		}
		if rest, ok := strings.CutPrefix(line, errorMarker); ok {
			out.errText, out.hasError = rest, true
		}
	}
	if resultPayload != "" {
		if err := json.Unmarshal([]byte(resultPayload), &out.result); err != nil {
			return out, err
		}
		if out.result == nil {
			out.result = map[string]any{}
		}
	}
	return out, nil
}

// field formats a remote result value the way a JS template literal would.
func field(m map[string]any, key string) string {
	switch v := m[key].(type) {
	case nil:
		return "undefined"
	case string:
		return v
	case bool:
		return strconv.FormatBool(v)
	case float64:
		return strconv.FormatFloat(v, 'f', -1, 64)
	default:
		raw, _ := marshal(v)
		return string(raw)
	}
}

func truthy(m map[string]any, key string) bool {
	switch v := m[key].(type) {
	case bool:
		return v
	case float64:
		return v != 0
	case string:
		return v != ""
	case nil:
		return false
	}
	return true
}
