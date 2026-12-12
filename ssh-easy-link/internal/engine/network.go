package engine

import (
	"cmp"
	"context"
	"errors"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"
)

func probeOutboundSourceIP() string {
	conn, err := net.DialTimeout("udp4", "192.0.2.1:9", 100*time.Millisecond)
	if err != nil {
		return ""
	}
	defer conn.Close()
	udpAddr, ok := conn.LocalAddr().(*net.UDPAddr)
	if !ok || udpAddr == nil {
		return ""
	}
	v4 := udpAddr.IP.To4()
	if v4 == nil || v4.IsLoopback() || v4.IsLinkLocalUnicast() {
		return ""
	}
	return v4.String()
}

func localIPs() []string {
	classified := classifyLocalIPs()
	ips := make([]string, 0, len(classified))
	for _, item := range classified {
		ips = append(ips, item.Addr)
	}
	return ips
}

var v4Shape = regexp.MustCompile(`^\d{1,3}(\.\d{1,3}){3}$`)

func isV4(ip string) bool {
	if !v4Shape.MatchString(ip) {
		return false
	}
	for _, part := range strings.Split(ip, ".") {
		if n, _ := strconv.Atoi(part); n > 255 {
			return false
		}
	}
	return true
}

func normalizeFirewallPeers(items []string, allowEmpty bool) ([]string, bool) {
	seen := map[string]bool{}
	cleaned := make([]string, 0, len(items))
	for _, item := range items {
		ip := strings.TrimSpace(item)
		if ip == "" {
			if allowEmpty {
				continue
			}
			return nil, false
		}
		if !isV4(ip) {
			return nil, false
		}
		if !seen[ip] {
			seen[ip] = true
			cleaned = append(cleaned, ip)
		}
	}
	return cleaned, true
}

// Winsock error numbers (Go does not map them to the POSIX names on Windows).
var tcpReasons = map[syscall.Errno]string{
	10061: "连接被拒绝（端口没开）。",
	10065: "主机不可达。",
	10051: "网络不可达。",
	10054: "连接被重置。",
	111:   "连接被拒绝（端口没开）。",
	113:   "主机不可达。",
	101:   "网络不可达。",
	104:   "连接被重置。",
}

type reach struct {
	ok     bool
	detail string
}

func dialHost(ip string) string {
	if override := os.Getenv("SSH_EASY_LINK_TEST_DIAL_HOST"); override != "" {
		return override
	}
	return ip
}

func tcpContext(ctx context.Context, ip string, port int, timeout time.Duration) reach {
	if ctx == nil {
		ctx = context.Background()
	}
	d := net.Dialer{Timeout: timeout}
	conn, err := d.DialContext(ctx, "tcp", net.JoinHostPort(dialHost(ip), strconv.Itoa(port)))
	if err == nil {
		conn.Close()
		return reach{true, "TCP 已连通；尚未证明 SSH 认证成功。"}
	}
	if errors.Is(err, context.Canceled) {
		return reach{false, "已取消。"}
	}
	var ne net.Error
	if errors.As(err, &ne) && ne.Timeout() {
		return reach{false, "TCP 超时。"}
	}
	var errno syscall.Errno
	if errors.As(err, &errno) {
		if reason, ok := tcpReasons[errno]; ok {
			return reach{false, reason}
		}
	}
	return reach{false, err.Error()}
}

func tcp(ip string, port int, timeout time.Duration) reach {
	return tcpContext(context.Background(), ip, port, timeout)
}

const tcpTimeout = 4 * time.Second

func findTool(name string) (string, error) {
	if override := os.Getenv("SSH_EASY_LINK_" + strings.ReplaceAll(strings.ToUpper(name), "-", "_")); override != "" {
		return override, nil
	}
	dirs := append(toolSearchDirs(), filepath.SplitList(os.Getenv("PATH"))...)
	suffix := toolExeSuffix()
	for _, dir := range dirs {
		dir = strings.Trim(dir, `"`)
		if dir == "" {
			continue
		}
		if candidate := filepath.Join(dir, name+suffix); exists(candidate) {
			return candidate, nil
		}
	}
	return "", fail("找不到 %s%s，请检查系统 OpenSSH 安装。", name, suffix)
}

func systemRoot() string  { return cmp.Or(os.Getenv("SystemRoot"), os.Getenv("windir"), `C:\Windows`) }
func system32() string    { return filepath.Join(systemRoot(), "System32") }
func programData() string { return cmp.Or(os.Getenv("ProgramData"), `C:\ProgramData`) }
