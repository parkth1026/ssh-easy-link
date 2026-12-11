//go:build e2etest

package web

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"time"

	"ssh-easy-link/internal/engine"
)

const e2eTestBuild = true

type e2eCallbackAdapter struct {
	url    string
	secret string
	client *http.Client
}

func defaultAdapter() Adapter {
	if e2eURL := os.Getenv("SSH_EASY_LINK_E2E_URL"); e2eURL != "" {
		return &e2eCallbackAdapter{
			url:    e2eURL,
			secret: os.Getenv("SSH_EASY_LINK_E2E_SECRET"),
			client: &http.Client{Timeout: 120 * time.Second},
		}
	}
	return engineAdapter{}
}

func (a *e2eCallbackAdapter) Dispatch(call AdapterCall) engine.WebResponse {
	if call.Body == nil {
		call.Body = map[string]any{}
	}
	rawPayload, err := engine.Marshal(call)
	if err != nil {
		return engine.WebError(500, "INTERNAL", "本机服务暂时无法处理此请求。", nil)
	}
	req, err := http.NewRequest(http.MethodPost, a.url, bytes.NewReader(rawPayload))
	if err != nil {
		return engine.WebError(500, "INTERNAL", "本机服务暂时无法处理此请求。", nil)
	}
	req.Header.Set("Content-Type", "application/json; charset=utf-8")
	req.Header.Set("X-E2E-Secret", a.secret)
	resp, err := a.client.Do(req)
	if err != nil {
		return engine.WebError(500, "INTERNAL", "本机服务暂时无法处理此请求。", nil)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	if err != nil || resp.StatusCode != http.StatusOK {
		return engine.WebError(500, "INTERNAL", "本机服务暂时无法处理此请求。", nil)
	}
	var env struct {
		Status  int             `json:"status"`
		Payload json.RawMessage `json:"payload"`
	}
	if err := json.Unmarshal(raw, &env); err != nil || env.Status < 100 {
		return engine.WebError(500, "INTERNAL", "本机服务暂时无法处理此请求。", nil)
	}
	return engine.WebResponse{
		Status: env.Status,
		Body:   bytes.TrimSpace(env.Payload),
	}
}
