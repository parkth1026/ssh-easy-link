package engine

import (
	"context"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode"
)

type ProbeHostKey struct {
	Fingerprint string `json:"fingerprint"`
}

type ProbeReadyPayload struct {
	Ready      bool          `json:"ready"`
	Reason     string        `json:"reason,omitempty"`
	DetectedOS string        `json:"detectedOs,omitempty"`
	HostKey    *ProbeHostKey `json:"hostKey,omitempty"`
}

const selfIPMessage = "这是本机地址，请填对方电脑的。"

func isLocalInterfaceIP(target net.IP) bool {
	interfaces, err := net.Interfaces()
	if err != nil {
		return false
	}
	for _, iface := range interfaces {
		if iface.Flags&net.FlagUp == 0 {
			continue
		}
		addrs, _ := iface.Addrs()
		for _, a := range addrs {
			switch v := a.(type) {
			case *net.IPNet:
				if v.IP.Equal(target) {
					return true
				}
			case *net.IPAddr:
				if v.IP.Equal(target) {
					return true
				}
			}
		}
	}
	return false
}

func validatePairTargetIP(ip string) *WebResponse {
	if ip == "" || strings.HasPrefix(ip, "-") {
		res := WebInvalid("ip", "请输入有效的对方电脑地址。")
		return &res
	}
	for _, r := range ip {
		if r <= 0x1f || r == 0x7f || unicode.IsSpace(r) {
			res := WebInvalid("ip", "请输入有效的对方电脑地址。")
			return &res
		}
	}
	if strings.EqualFold(ip, "localhost") {
		res := WebInvalid("ip", selfIPMessage)
		return &res
	}
	parsed := net.ParseIP(ip)
	if parsed != nil && (parsed.IsLoopback() || isLocalInterfaceIP(parsed)) {
		res := WebInvalid("ip", selfIPMessage)
		return &res
	}
	if !isV4(ip) || parsed == nil {
		res := WebInvalid("ip", "目标必须为单一有效 IPv4。")
		return &res
	}
	v4 := parsed.To4()
	if v4 == nil || v4.IsUnspecified() || v4.IsMulticast() || ip == "255.255.255.255" {
		res := WebInvalid("ip", "请输入有效的对方电脑地址。")
		return &res
	}
	return nil
}

func inferBannerOS(banner string) string {
	lower := strings.ToLower(banner)
	switch {
	case strings.Contains(lower, "openssh_for_windows") || strings.Contains(lower, "windows"):
		return "windows"
	case strings.Contains(lower, "apple") || strings.Contains(lower, "macos") || strings.Contains(lower, "darwin"):
		return "macos"
	}
	for _, tok := range []string{
		"ubuntu", "debian", "raspbian", "fedora", "redhat", "rhel",
		"centos", "alma", "rocky", "suse", "arch", "alpine",
		"gentoo", "dropbear", "linux",
	} {
		if strings.Contains(lower, tok) {
			return "linux"
		}
	}
	return ""
}

func classifyBannerChunk(chunk string, eof bool) (done bool, ok bool, reason string, detectedOS string) {
	if idx := strings.Index(chunk, "SSH-"); idx >= 0 {
		rest := chunk[idx:]
		if nl := strings.IndexByte(rest, '\n'); nl >= 0 {
			line := strings.TrimRight(rest[:nl], "\r\n")
			return true, true, "", inferBannerOS(line)
		}
		if eof {
			line := strings.TrimRight(rest, "\r\n")
			return true, true, "", inferBannerOS(line)
		}
		return false, false, "", ""
	}
	if strings.HasPrefix(chunk, "HTTP/") || strings.Contains(chunk, "\nHTTP/") {
		return true, false, "NOT_SSH", ""
	}
	if eof {
		return true, false, "NOT_SSH", ""
	}
	return false, false, "", ""
}

func probeSSHBanner(ctx context.Context, ip string, port int) (bool, string, string) {
	dialer := net.Dialer{Timeout: 1500 * time.Millisecond}
	conn, err := dialer.DialContext(ctx, "tcp", net.JoinHostPort(dialHost(ip), strconv.Itoa(port)))
	if err != nil {
		return false, "PORT_CLOSED", ""
	}
	defer conn.Close()
	stop := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer stop()

	_ = conn.SetDeadline(time.Now().Add(1200 * time.Millisecond))
	_, _ = conn.Write([]byte("SSH-2.0-SSHEasyLinkProbe\r\n"))

	var buf [256]byte
	total := 0
	for total < len(buf) {
		n, readErr := conn.Read(buf[total:])
		total += n
		done, ok, reason, detectedOS := classifyBannerChunk(string(buf[:total]), readErr != nil || total == len(buf))
		if done {
			return ok, reason, detectedOS
		}
	}
	return false, "NOT_SSH", ""
}

func writeTempKnownHosts(ip string, port int, keys []HostKey) (string, error) {
	temp := filepath.Join(os.TempDir(), "ssh-link-known-"+hex32())
	hostIDs := []string{hostIDOf(ip, port)}
	if dial := dialHost(ip); dial != ip {
		dialID := hostIDOf(dial, port)
		if dialID != hostIDs[0] {
			hostIDs = append(hostIDs, dialID)
		}
	}
	var lines strings.Builder
	for _, hid := range hostIDs {
		for _, k := range keys {
			line, err := hostLine(hid, k.Line)
			if err != nil {
				return "", err
			}
			lines.WriteString(line + "\n")
		}
	}
	if err := createNew(temp, lines.String()); err != nil {
		return "", err
	}
	return temp, nil
}

func WebProbeReady(parentCtx context.Context, ip string, port int, optionalUser ...string) WebResponse {
	if parentCtx == nil {
		parentCtx = context.Background()
	}
	if errResp := validatePairTargetIP(ip); errResp != nil {
		return *errResp
	}
	if port < 1 || port > 65535 {
		return WebInvalid("port", "端口范围 1–65535。")
	}

	probeUser := "probe"
	if len(optionalUser) > 0 && ValidPairUser(strings.TrimSpace(optionalUser[0])) {
		probeUser = strings.TrimSpace(optionalUser[0])
	}

	ctx, cancel := context.WithTimeout(parentCtx, 8*time.Second)
	defer cancel()

	ok, reason, detectedOS := probeSSHBanner(ctx, ip, port)
	if !ok {
		return WebJSON(200, ProbeReadyPayload{Ready: false, Reason: reason})
	}

	e := New(CurrentPaths())
	keys, err := e.scanHostKeysContext(ctx, newTarget("probe", ip, port, "probe"))
	if err != nil || len(keys) == 0 {
		return WebJSON(200, ProbeReadyPayload{Ready: false, Reason: "NOT_SSH"})
	}

	tempKnown, err := writeTempKnownHosts(ip, port, keys)
	if err != nil {
		return WebError(500, "INTERNAL", "本机服务暂时无法处理此请求。", nil)
	}
	defer os.Remove(tempKnown)

	offered, authOK := e.probeAuthMethodsContext(ctx, ip, port, probeUser, quotePath(tempKnown))
	if authOK && !supportsPassword(offered) {
		return WebJSON(200, ProbeReadyPayload{Ready: false, Reason: "PASSWORD_DISABLED"})
	}

	preferred := preferEd25519Key(keys)
	if preferred == nil {
		return WebJSON(200, ProbeReadyPayload{Ready: false, Reason: "NOT_SSH"})
	}
	return WebJSON(200, ProbeReadyPayload{
		Ready:      true,
		DetectedOS: detectedOS,
		HostKey:    &ProbeHostKey{Fingerprint: preferred.Fingerprint},
	})
}
