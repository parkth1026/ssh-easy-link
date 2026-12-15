package engine

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

const (
	ElevatedChildEnv       = "SSH_EASY_LINK_ELEVATED_CHILD"
	maxElevatedReportBytes = 1024 * 1024
)

var errElevationCancelled = errors.New("elevation cancelled")

type elevateLogEntry struct {
	Args []string `json:"args"`
	Mode string   `json:"mode"`
}

func elevationFailureResponse(role, action, detail string, cancelled bool) WebResponse {
	r := NewReport()
	r.Role = role
	r.Action = action
	r.Executed = false
	r.Add("提权", "FAIL", detail, "")
	r.Meta.Set("needsAdmin", true)
	if cancelled {
		r.Meta.Set("cancelled", true)
	}
	return WebJSON(200, r)
}

func uacCancelledResponse(role, action string) WebResponse {
	return elevationFailureResponse(role, action, "你取消了管理员确认，什么都没有改。", true)
}

func elevatedChildEnv(base []string) []string {
	out := make([]string, 0, len(base)+3)
	for _, kv := range base {
		k, _, _ := strings.Cut(kv, "=")
		if strings.EqualFold(k, "SSH_EASY_LINK_FAKE_ADMIN") ||
			strings.EqualFold(k, "SSH_EASY_LINK_FAKE_ELEVATE") ||
			strings.EqualFold(k, LangEnv) ||
			strings.EqualFold(k, ElevatedChildEnv) {
			continue
		}
		out = append(out, kv)
	}
	return append(out,
		"SSH_EASY_LINK_FAKE_ADMIN=1",
		"SSH_EASY_LINK_FAKE_ELEVATE=",
		LangEnv+"=zh",
		ElevatedChildEnv+"=1",
	)
}

func readElevatedReportFile(reportPath string) ([]byte, error) {
	raw, err := readBoundedRegularFile(reportPath, maxElevatedReportBytes)
	if err != nil || len(raw) == 0 {
		return nil, errors.New("invalid report payload")
	}
	return raw, nil
}

func runWithElevatedReportFile(
	ctx context.Context,
	args []string,
	role, action string,
	useFakeHook bool,
	invoke func(ctx context.Context, exePath string, fullArgs []string, reportPath string) *WebResponse,
) WebResponse {
	if ctx == nil {
		ctx = context.Background()
	}
	tempDir := filepath.Join(CurrentPaths().Data, "elevate-"+hex32())
	if err := PreparePrivateDir(tempDir); err != nil {
		return WebError(500, "INTERNAL", "本机服务暂时无法处理此请求。", nil)
	}
	defer os.RemoveAll(tempDir)

	reportPath := filepath.Join(tempDir, "report.json")
	fullArgs := make([]string, 0, len(args)+6)
	fullArgs = append(fullArgs, args...)
	fullArgs = append(fullArgs, "--apply", "--json", "--report-file", reportPath, "--lang", "zh")

	if useFakeHook && localSandboxDir() != "" {
		if mode := strings.ToLower(strings.TrimSpace(os.Getenv("SSH_EASY_LINK_FAKE_ELEVATE"))); mode != "" {
			if logPath := strings.TrimSpace(os.Getenv("SSH_EASY_LINK_ELEVATE_LOG")); logPath != "" {
				if rawLine, err := Marshal(elevateLogEntry{Args: fullArgs, Mode: mode}); err == nil {
					_ = appendLineFile(logPath, append(rawLine, '\n'))
				}
			}
			switch mode {
			case "cancel":
				return uacCancelledResponse(role, action)
			case "allow":
				exePath, err := os.Executable()
				if err != nil {
					return WebError(500, "INTERNAL", "本机服务暂时无法处理此请求。", nil)
				}
				cmd := exec.Command(exePath, fullArgs...)
				hideWindow(cmd)
				cmd.Env = elevatedChildEnv(os.Environ())
				_, _ = collectContext(ctx, cmd, exePath, 2*time.Minute)
				if ctx.Err() != nil {
					return WebError(500, "INTERNAL", "本机服务暂时无法处理此请求。", nil)
				}
				raw, err := readElevatedReportFile(reportPath)
				if err != nil {
					return WebError(500, "INTERNAL", "本机服务暂时无法处理此请求。", nil)
				}
				return webReportResponse(raw)
			default:
				return WebError(500, "INTERNAL", "本机服务暂时无法处理此请求。", nil)
			}
		}
	}

	exePath, err := os.Executable()
	if err != nil {
		return WebError(500, "INTERNAL", "本机服务暂时无法处理此请求。", nil)
	}
	if errResp := invoke(ctx, exePath, fullArgs, reportPath); errResp != nil {
		return *errResp
	}
	raw, err := readElevatedReportFile(reportPath)
	if err != nil {
		return WebError(500, "INTERNAL", "本机服务暂时无法处理此请求。", nil)
	}
	return webReportResponse(raw)
}

func RunElevatedCLI(ctx context.Context, args []string, role, action string) WebResponse {
	return runWithElevatedReportFile(ctx, args, role, action, true, func(ctx context.Context, exePath string, fullArgs []string, _ string) *WebResponse {
		if err := runShellExecuteElevated(ctx, exePath, fullArgs); err != nil {
			if errors.Is(err, errElevationCancelled) {
				res := uacCancelledResponse(role, action)
				return &res
			}
			res := WebError(500, "INTERNAL", "本机服务暂时无法处理此请求。", nil)
			return &res
		}
		return nil
	})
}
