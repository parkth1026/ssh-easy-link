package engine

import (
	"bytes"
	"encoding/json"
	"errors"
	"math"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"unicode/utf16"
	"unicode/utf8"
)

type WebResponse struct {
	Status int
	Body   []byte
}

type webErrorDetail struct {
	Code    string            `json:"code"`
	Message string            `json:"message"`
	Fields  map[string]string `json:"fields,omitempty"`
}

type webErrorBody struct {
	Error webErrorDetail `json:"error"`
}

type fieldFlag struct {
	field string
	flag  string
}

var changeActionFields = map[string][]fieldFlag{
	"rename":  {{field: "newAlias", flag: "new-alias"}},
	"edit":    {{field: "ip", flag: "host"}, {field: "port", flag: "port"}, {field: "user", flag: "user"}, {field: "fingerprint", flag: "fingerprint"}},
	"retrust": {{field: "fingerprint", flag: "fingerprint"}},
	"remove":  {{field: "revokeRemote", flag: "revoke-remote"}},
	"adopt":   {},
	"repair":  {},
}

func WebJSON(status int, value any) WebResponse {
	raw, err := Marshal(value)
	if err != nil {
		return WebResponse{
			Status: 500,
			Body:   []byte(`{"error":{"code":"INTERNAL","message":"本机服务暂时无法处理此请求。"}}`),
		}
	}
	return WebResponse{Status: status, Body: raw}
}

func WebError(status int, code, message string, fields map[string]string) WebResponse {
	return WebJSON(status, webErrorBody{
		Error: webErrorDetail{
			Code:    code,
			Message: message,
			Fields:  fields,
		},
	})
}

func ExceedsUTF16Units(s string, maxUnits int) bool {
	if maxUnits < 0 {
		return true
	}
	units := 0
	for _, r := range s {
		n := utf16.RuneLen(r)
		if n < 0 {
			n = 1
		}
		units += n
		if units > maxUnits {
			return true
		}
	}
	return false
}

func WebInvalid(field, message string) WebResponse {
	return WebError(400, "INVALID_FIELD", message, map[string]string{field: message})
}

func webCodeError(code, field, message string) (WebResponse, bool) {
	switch code {
	case "NO_SUCH_HOST", "NOT_FOUND":
		return WebError(404, code, message, nil), true
	case "INVALID_FIELD":
		if field == "" {
			field = "request"
		}
		return WebInvalid(field, message), true
	case "NOT_MANAGED", "BUSY":
		return WebError(409, code, message, nil), true
	default:
		return WebResponse{}, false
	}
}

func webUsageOrInternal(err error) WebResponse {
	var u *UsageError
	if errors.As(err, &u) {
		if res, ok := webCodeError(u.Code, u.Field, u.Message); ok {
			return res
		}
	}
	return WebError(500, "INTERNAL", "本机服务暂时无法处理此请求。", nil)
}

func webReportResponse(raw []byte) WebResponse {
	trimmed := bytes.TrimSpace(raw)
	var check struct {
		Success *bool `json:"Success"`
		Rows    []Row `json:"Rows"`
		Meta    struct {
			Code  string `json:"code"`
			Field string `json:"field"`
		} `json:"Meta"`
	}
	if err := json.Unmarshal(trimmed, &check); err == nil && check.Success != nil && !*check.Success && check.Meta.Code != "" {
		msg := "操作未完成。"
		for _, r := range check.Rows {
			if r.State == "FAIL" && r.Detail != "" {
				msg = r.Detail
				break
			}
		}
		if res, ok := webCodeError(check.Meta.Code, check.Meta.Field, msg); ok {
			return res
		}
	}
	return WebResponse{Status: 200, Body: trimmed}
}

func runCommandJSON(args []string) WebResponse {
	full := args
	if !slices.Contains(args, "--lang") {
		full = append(slices.Clone(args), "--lang", "zh")
	}
	var out bytes.Buffer
	RunCommand(full, &out)
	return webReportResponse(out.Bytes())
}

func WebGetHosts() WebResponse {
	return runCommandJSON([]string{"connect", "list", "--json"})
}

func WebQuickCheck() WebResponse {
	var out bytes.Buffer
	RunCommand([]string{"connect", "list", "--check", "--json", "--lang", "zh"}, &out)
	trimmed := bytes.TrimSpace(out.Bytes())
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(trimmed, &raw); err == nil {
		if results, ok := raw["results"]; ok {
			body := make([]byte, 0, len(results)+13)
			body = append(body, `{"results":`...)
			body = append(body, bytes.TrimSpace(results)...)
			body = append(body, '}')
			return WebResponse{Status: 200, Body: body}
		}
	}
	return webReportResponse(trimmed)
}

func validateRouteAlias(alias string) *WebResponse {
	if alias == "" || strings.ContainsAny(alias, "\r\n\x00") {
		res := WebInvalid("alias", "请输入有效值。")
		return &res
	}
	if strings.HasPrefix(alias, "--") {
		if _, err := New(CurrentPaths()).resolveHost(alias); err != nil {
			res := webUsageOrInternal(err)
			return &res
		}
	}
	return nil
}

func WebTestHost(alias string) WebResponse {
	if errResp := validateRouteAlias(alias); errResp != nil {
		return *errResp
	}
	return runCommandJSON([]string{"connect", "test", "--alias", alias, "--json"})
}

func ParseBodyPort(value any) (int, bool) {
	switch v := value.(type) {
	case float64:
		if math.IsNaN(v) || math.IsInf(v, 0) || math.Trunc(v) != v || v < 1 || v > 65535 {
			return 0, false
		}
		return int(v), true
	case int:
		if v < 1 || v > 65535 {
			return 0, false
		}
		return v, true
	case int64:
		if v < 1 || v > 65535 {
			return 0, false
		}
		return int(v), true
	case json.Number:
		s := v.String()
		if strings.ContainsAny(s, ".eE") {
			return 0, false
		}
		n, err := strconv.Atoi(s)
		if err != nil || n < 1 || n > 65535 {
			return 0, false
		}
		return n, true
	default:
		return 0, false
	}
}

func validateApplyEnvelope(body map[string]any, isAllowed func(key string, apply bool) bool) (bool, *WebResponse) {
	if body == nil {
		res := WebInvalid("apply", "需要明确选择是否执行。")
		return false, &res
	}
	applyVal, hasApply := body["apply"]
	apply, applyIsBool := applyVal.(bool)
	if !hasApply || !applyIsBool {
		res := WebInvalid("apply", "需要明确选择是否执行。")
		return false, &res
	}
	keys := make([]string, 0, len(body))
	for k := range body {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	for _, k := range keys {
		if k == "apply" || isAllowed(k, apply) {
			continue
		}
		res := WebInvalid(k, "这个操作不接受该字段。")
		return false, &res
	}
	return apply, nil
}

func ValidateChangeEnvelope(action string, body map[string]any) (bool, *WebResponse) {
	allowed, ok := changeActionFields[action]
	if !ok {
		res := WebError(404, "NOT_FOUND", "没有这个接口。", nil)
		return false, &res
	}
	apply, errResp := validateApplyEnvelope(body, func(k string, apply bool) bool {
		if action == "repair" && apply && k == "password" {
			return true
		}
		return slices.ContainsFunc(allowed, func(f fieldFlag) bool { return f.field == k })
	})
	if errResp != nil {
		return false, errResp
	}
	if action == "repair" && apply {
		pw, ok := body["password"].(string)
		if !ok || !ValidPairPassword(pw) {
			res := WebInvalid("password", "请输入对方电脑的登录密码。")
			return false, &res
		}
	}
	return apply, nil
}

func ChangeArguments(alias, action string, body map[string]any) ([]string, *WebResponse) {
	apply, errResp := ValidateChangeEnvelope(action, body)
	if errResp != nil {
		return nil, errResp
	}
	allowed := changeActionFields[action]
	args := []string{"connect", action, "--alias", alias}
	for _, spec := range allowed {
		val, present := body[spec.field]
		if !present {
			continue
		}
		switch spec.field {
		case "revokeRemote":
			b, ok := val.(bool)
			if !ok {
				res := WebInvalid(spec.field, "需要布尔值。")
				return nil, &res
			}
			if b {
				args = append(args, "--revoke-remote")
			}
		case "port":
			port, ok := ParseBodyPort(val)
			if !ok {
				res := WebInvalid(spec.field, "端口范围 1–65535。")
				return nil, &res
			}
			args = append(args, "--port", strconv.Itoa(port))
		default:
			s, ok := val.(string)
			if !ok || s == "" || !utf8.ValidString(s) || ExceedsUTF16Units(s, 500) || strings.ContainsAny(s, "\x00\r\n") {
				res := WebInvalid(spec.field, "请输入有效值。")
				return nil, &res
			}
			if strings.HasPrefix(s, "--") {
				msg := "请输入有效值。"
				if spec.field == "newAlias" {
					msg = aliasProblem(s)
				}
				res := WebInvalid(spec.field, msg)
				return nil, &res
			}
			args = append(args, "--"+spec.flag, s)
		}
	}
	if apply {
		args = append(args, "--apply")
	}
	args = append(args, "--json")
	return args, nil
}

func WebChangeHost(alias, action string, body map[string]any) WebResponse {
	if errResp := validateRouteAlias(alias); errResp != nil {
		return *errResp
	}
	if action == "repair" {
		apply, errResp := ValidateChangeEnvelope(action, body)
		if errResp != nil {
			return *errResp
		}
		if apply {
			return WebRepairHost(alias, body["password"].(string))
		}
	}
	args, errResp := ChangeArguments(alias, action, body)
	if errResp != nil {
		return *errResp
	}
	return runCommandJSON(args)
}

func preferEd25519Key(keys []HostKey) *HostKey {
	for i := range keys {
		if keyTypeOf(keys[i]) == "ssh-ed25519" {
			return &keys[i]
		}
	}
	if len(keys) > 0 {
		return &keys[0]
	}
	return nil
}

func WebGetFingerprint(alias string) WebResponse {
	e := New(CurrentPaths())
	entry, err := e.resolveHost(alias)
	if err != nil {
		return webUsageOrInternal(err)
	}
	known, err := e.knownHostsText()
	if err != nil {
		return WebError(500, "INTERNAL", "本机服务暂时无法处理此请求。", nil)
	}
	oldKey := preferEd25519Key(trustedKeys(known, entry.HostID()))

	type fingerprintPayload struct {
		Old *string `json:"old"`
		New *string `json:"new"`
	}
	var oldFP *string
	if oldKey != nil {
		fp := oldKey.Fingerprint
		oldFP = &fp
	}
	if !entry.Managed || !isV4(entry.IP) {
		return WebJSON(200, fingerprintPayload{Old: oldFP, New: nil})
	}
	keys, err := e.scanHostKeys(targetOf(entry))
	if err != nil || len(keys) == 0 {
		return WebJSON(200, fingerprintPayload{Old: oldFP, New: nil})
	}
	var preferred *HostKey
	if oldKey != nil {
		wantType := keyTypeOf(*oldKey)
		for i := range keys {
			if keyTypeOf(keys[i]) == wantType {
				preferred = &keys[i]
				break
			}
		}
	}
	if preferred == nil {
		preferred = preferEd25519Key(keys)
	}
	newFP := preferred.Fingerprint
	return WebJSON(200, fingerprintPayload{Old: oldFP, New: &newFP})
}

func sanitizeDesktopLaunchError(action string, err error) string {
	var errno syscall.Errno
	if errors.As(err, &errno) {
		return "本机服务暂时无法处理此请求（" + action + "失败，系统错误码 " + strconv.FormatUint(uint64(errno), 10) + "）。"
	}
	return "本机服务暂时无法处理此请求。"
}

func WebOpenTerminal(alias string) WebResponse {
	paths := CurrentPaths()
	e := New(paths)
	entry, err := e.resolveHost(alias)
	if err != nil {
		return webUsageOrInternal(err)
	}
	if aliasProblem(entry.Alias) != "" {
		return WebInvalid("alias", "此原有连接名不能安全地从网页启动，请在自己的终端使用。")
	}
	sshPath, err := findTool("ssh")
	if err != nil {
		return WebError(500, "INTERNAL", "本机服务暂时无法处理此请求（未找到系统 OpenSSH 客户端 ssh）。", nil)
	}
	if rec := os.Getenv("SSH_EASY_LINK_FAKE_TERMINAL"); rec != "" {
		if err := appendLineFile(rec, []byte("ssh "+entry.Alias+"\n")); err != nil {
			return WebError(500, "INTERNAL", "本机服务暂时无法处理此请求。", nil)
		}
		return WebJSON(200, ActionAck{OK: true})
	}
	sshArgs := []string{entry.Alias}
	if os.Getenv("SSH_EASY_LINK_HOME") != "" {
		sshArgs = []string{"-F", paths.Config(), "-o", "UserKnownHostsFile=" + quotePath(paths.KnownHosts()), entry.Alias}
	}
	message, err := startDetachedTerminal(sshPath, sshArgs, shellPreference(paths))
	if err != nil {
		return WebError(500, "INTERNAL", sanitizeDesktopLaunchError("启动终端", err), nil)
	}
	return WebJSON(200, ActionAck{OK: true, Message: message})
}

func WebGetIdentity() WebResponse {
	type identityPayload struct {
		Computer string   `json:"computer"`
		User     string   `json:"user"`
		IPs      []string `json:"ips"`
	}
	return WebJSON(200, identityPayload{
		Computer: machineName(),
		User:     userName(),
		IPs:      localIPs(),
	})
}

const maxPublicKeyFileBytes = 64 * 1024

func WebGetPublicKey() WebResponse {
	type keyPayload struct {
		Name      string  `json:"name"`
		PublicKey *string `json:"publicKey"`
	}
	paths := CurrentPaths()
	name := filepath.Base(paths.DefaultKey())
	pubFile := paths.DefaultKey() + ".pub"
	raw, err := readBoundedRegularFile(pubFile, maxPublicKeyFileBytes)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return WebJSON(200, keyPayload{Name: name, PublicKey: nil})
		}
		return WebError(500, "INTERNAL", "本机服务暂时无法处理此请求。", nil)
	}
	parsed, err := parsePublicKey(decodeTextBytes(raw))
	if err != nil {
		return WebError(500, "INTERNAL", "本机服务暂时无法处理此请求。", nil)
	}
	line := parsed.Line
	return WebJSON(200, keyPayload{Name: name, PublicKey: &line})
}

func WebOpenSSHFolder() WebResponse {
	sshDir := CurrentPaths().SSHDir()
	info, err := os.Stat(sshDir)
	if err != nil || !info.IsDir() {
		return WebJSON(200, ActionAck{OK: false, Message: "尚未创建 SSH 配置目录。"})
	}
	if err := noLinks(sshDir); err != nil {
		return WebError(500, "INTERNAL", "本机服务暂时无法处理此请求。", nil)
	}
	if rec := os.Getenv("SSH_EASY_LINK_FAKE_EXPLORER"); rec != "" {
		if err := appendLineFile(rec, []byte(sshDir+"\n")); err != nil {
			return WebError(500, "INTERNAL", "本机服务暂时无法处理此请求。", nil)
		}
		return WebJSON(200, ActionAck{OK: true})
	}
	if err := startDetachedExplorer(sshDir); err != nil {
		return WebError(500, "INTERNAL", sanitizeDesktopLaunchError("打开 SSH 目录", err), nil)
	}
	return WebJSON(200, ActionAck{OK: true})
}

func PreparePrivateDir(dir string) error {
	if err := noLinks(dir); err != nil {
		return err
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	if err := noLinks(dir); err != nil {
		return err
	}
	if !supported {
		return nil
	}
	trio, err := ownerTrio()
	if err != nil {
		return err
	}
	return setACL(dir, trio[0], trio, true)
}

func OpenDefaultBrowser(rawURL string) error {
	parsed, err := url.Parse(rawURL)
	if err != nil || parsed.Scheme != "http" || parsed.Hostname() != "127.0.0.1" || !strings.HasPrefix(parsed.Fragment, "t=") {
		return errors.New("无效的本地网页地址。")
	}
	if rec := os.Getenv("SSH_EASY_LINK_FAKE_BROWSER"); rec != "" {
		return appendLineFile(rec, []byte(rawURL+"\n"))
	}
	if !supported {
		return nil
	}
	return openDefaultBrowserNative(rawURL)
}
