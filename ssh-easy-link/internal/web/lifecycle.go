package web

import (
	"encoding/hex"
	"errors"
	"net/http"
	"os"

	"ssh-easy-link/internal/engine"
)

var (
	errBusy   = errors.New("请等待旧实例完成任务后重试。")
	errActive = errors.New("请保存内容，从旧页面退出程序后重试。")
	errLegacy = errors.New("请关闭旧版所有页面，等待约 60 秒后重试。")
)

func (s *Server) instanceRequest(r *http.Request, body map[string]any) engine.WebResponse {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.stopped {
		return engine.WebError(503, "STOPPING", "程序正在退出。", nil)
	}
	if len(r.Header.Values("X-Replace-Trial")) > 0 {
		return engine.WebError(409, "LEGACY", "不支持旧版替换请求。", nil)
	}
	if r.Method == http.MethodGet && r.URL.Path == "/api/instance/trial" && s.trialID != "" {
		return engine.WebJSON(200, map[string]int{"pid": os.Getpid()})
	}
	if r.URL.Path == "/api/instance" && (r.Method == http.MethodGet || r.Method == http.MethodPost) {
		if r.Method == http.MethodPost {
			s.touchLaunchLocked()
		}
		return engine.WebJSON(200, map[string]any{"ready": true, "address": loopbackHost, "port": s.port})
	}
	if r.Method != http.MethodPost {
		return engine.WebError(404, "NOT_FOUND", "没有这个接口。", nil)
	}
	invalid := engine.WebError(400, "INVALID_FIELD", "请求字段不正确。", nil)
	if r.URL.RawQuery != "" {
		return invalid
	}
	switch r.URL.Path {
	case "/api/instance/stop":
		if len(body) != 0 {
			return invalid
		}
		if s.pending > 0 {
			return engine.WebError(409, "BUSY", "正在执行任务，请完成后再退出。", nil)
		}
		s.stopped = true
		go s.Stop()
		return engine.WebJSON(200, map[string]bool{"stopped": true})
	case "/api/instance/launch":
		build, _ := body["buildID"].(string)
		if _, err := hex.DecodeString(build); err != nil || len(build) != 64 || len(body) != 3 {
			return invalid
		}
		if s.trialID == "" || body["scope"] != s.scope || body["pid"] != float64(os.Getpid()) {
			return engine.WebError(409, "MISMATCH", "实例不匹配。", nil)
		}
		decision := "reuse"
		status := 200
		switch {
		case build == s.buildID:
			s.touchLaunchLocked()
		case s.pending > 0:
			decision, status = "busy", 409
		case len(s.sessions) > 0:
			decision, status = "active", 409
		default:
			decision = "replace"
			s.stopped = true
			go s.Stop()
		}
		return engine.WebJSON(status, map[string]any{"decision": decision, "pid": os.Getpid(), "scope": s.scope})
	}
	return engine.WebError(404, "NOT_FOUND", "没有这个接口。", nil)
}
