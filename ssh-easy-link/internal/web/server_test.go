package web

import (
	"bufio"
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
	"time"
	"unicode/utf16"

	"ssh-easy-link/internal/engine"
)

func TestMain(m *testing.M) {
	if os.Getenv(engine.ElevatedChildEnv) == "1" {
		os.Exit(engine.RunCommand(os.Args[1:], os.Stdout))
	}
	os.Exit(m.Run())
}

type recordingAdapter struct {
	mu    sync.Mutex
	calls []AdapterCall
	reply func(AdapterCall) engine.WebResponse
}

func (a *recordingAdapter) Dispatch(call AdapterCall) engine.WebResponse {
	a.mu.Lock()
	a.calls = append(a.calls, call)
	fn := a.reply
	a.mu.Unlock()
	if fn != nil {
		return fn(call)
	}
	return engine.WebJSON(200, map[string]any{"ok": true})
}

func (a *recordingAdapter) snapshot() []AdapterCall {
	a.mu.Lock()
	defer a.mu.Unlock()
	return slices.Clone(a.calls)
}

func testAssets() fstest.MapFS {
	return fstest.MapFS{
		"dist/.gitkeep":      &fstest.MapFile{Data: []byte("")},
		"dist/index.html":    &fstest.MapFile{Data: []byte("<!doctype html><title>SSH 简易连接</title>")},
		"dist/assets/app.js": &fstest.MapFile{Data: []byte("console.log('ready');")},
	}
}

func startTestServer(t *testing.T, modify func(*Config)) (*Server, *recordingAdapter, *[]string) {
	t.Helper()
	rec := &recordingAdapter{}
	var opened []string
	cfg := Config{
		DataDir:      t.TempDir(),
		Adapter:      rec,
		Assets:       testAssets(),
		OpenBrowser:  func(u string) error { opened = append(opened, u); return nil },
		IdleTimeout:  30 * time.Second,
		SessionStale: 4 * time.Second,
		WatchPulse:   200 * time.Millisecond,
	}
	if modify != nil {
		modify(&cfg)
	}
	srv, reused, err := StartOrReuse(cfg)
	if err != nil {
		t.Fatalf("StartOrReuse failed: %v", err)
	}
	if srv == nil {
		t.Fatalf("expected owned server, got reused URL %s", reused)
	}
	t.Cleanup(srv.Stop)
	return srv, rec, &opened
}

func apiCall(t *testing.T, baseURL, method, path, token string, body any, extraHeaders map[string]string) (*http.Response, []byte) {
	t.Helper()
	var reader io.Reader
	if body != nil {
		switch v := body.(type) {
		case string:
			reader = strings.NewReader(v)
		case []byte:
			reader = bytes.NewReader(v)
		default:
			raw, err := json.Marshal(v)
			if err != nil {
				t.Fatalf("marshal body: %v", err)
			}
			reader = bytes.NewReader(raw)
		}
	}
	req, err := http.NewRequest(method, baseURL+path, reader)
	if err != nil {
		t.Fatalf("NewRequest: %v", err)
	}
	if token != "" {
		req.Header.Set("X-Token", token)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	for k, v := range extraHeaders {
		if k == "Host" {
			req.Host = v
		} else {
			req.Header.Set(k, v)
		}
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("HTTP %s %s: %v", method, path, err)
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("read response: %v", err)
	}
	return resp, data
}

func TestTokenAuthRequiredBeforeTouchingAdapter(t *testing.T) {
	srv, rec, _ := startTestServer(t, nil)
	baseURL := "http://127.0.0.1:" + strings.Split(strings.TrimPrefix(srv.URL(), "http://127.0.0.1:"), "/")[0]

	routes := [][2]string{
		{http.MethodGet, "/api/instance"},
		{http.MethodPost, "/api/instance"},
		{http.MethodGet, "/api/hosts"},
		{http.MethodGet, "/api/me"},
		{http.MethodGet, "/api/me/key"},
		{http.MethodGet, "/api/hosts/office/fingerprint"},
		{http.MethodPost, "/api/hosts/quick-check"},
		{http.MethodPost, "/api/hosts/office/test"},
		{http.MethodPost, "/api/hosts/office/rename"},
		{http.MethodPost, "/api/hosts/office/edit"},
		{http.MethodPost, "/api/hosts/office/retrust"},
		{http.MethodPost, "/api/hosts/office/remove"},
		{http.MethodPost, "/api/hosts/office/adopt"},
		{http.MethodPost, "/api/hosts/office/repair"},
		{http.MethodPost, "/api/hosts/office/terminal"},
		{http.MethodPost, "/api/clipboard"},
		{http.MethodPost, "/api/me/folder"},
		{http.MethodPost, "/api/session"},
		{http.MethodGet, "/api/session/watch?id=tab-1"},
		{http.MethodGet, "/api/pair/bootstrap?os=windows&port=22"},
		{http.MethodGet, "/api/pair/ready?ip=192.0.2.20&port=22"},
		{http.MethodPost, "/api/pair/link"},
		{http.MethodPost, "/api/pair/cancel"},
		{http.MethodGet, "/api/local"},
		{http.MethodPost, "/api/local/check"},
		{http.MethodPost, "/api/local/system-settings"},
		{http.MethodPost, "/api/local/service"},
		{http.MethodPost, "/api/local/autostart"},
		{http.MethodPost, "/api/local/password-login"},
		{http.MethodPost, "/api/local/peers"},
		{http.MethodPost, "/api/local/port"},
		{http.MethodPost, "/api/local/keys"},
		{http.MethodDelete, "/api/local/keys/SHA256%3Atest%2B1%2F2"},
		{http.MethodGet, "/api/backups"},
		{http.MethodPost, "/api/backups/20261209-140102/restore"},
	}

	for _, rt := range routes {
		for _, tok := range []string{"", "wrong-token", srv.Token()[:42] + "X"} {
			var body any
			if rt[0] == http.MethodPost || rt[0] == http.MethodDelete {
				body = map[string]any{"apply": false}
			}
			resp, raw := apiCall(t, baseURL, rt[0], rt[1], tok, body, nil)
			if resp.StatusCode != http.StatusForbidden {
				t.Fatalf("%s %s (tok=%q): status=%d, want 403", rt[0], rt[1], tok, resp.StatusCode)
			}
			if resp.Header.Get("Access-Control-Allow-Origin") != "" {
				t.Fatalf("unexpected CORS header on %s %s", rt[0], rt[1])
			}
			if !strings.Contains(string(raw), `"BAD_TOKEN"`) {
				t.Fatalf("%s %s body = %s, want BAD_TOKEN", rt[0], rt[1], string(raw))
			}
		}
	}
	if len(rec.snapshot()) != 0 {
		t.Fatalf("adapter must not be called on unauthorized requests, got %d calls", len(rec.snapshot()))
	}
}

func TestHostAndOriginSpoofingRejected(t *testing.T) {
	srv, rec, _ := startTestServer(t, nil)
	parsed, _ := url.Parse(srv.URL())
	baseURL := parsed.Scheme + "://" + parsed.Host

	badHostResp, _ := apiCall(t, baseURL, http.MethodGet, "/api/hosts", srv.Token(), nil, map[string]string{
		"Host": "localhost:" + parsed.Port(),
	})
	if badHostResp.StatusCode != http.StatusForbidden {
		t.Fatalf("spoofed Host status = %d, want 403", badHostResp.StatusCode)
	}

	badStaticHost, _ := apiCall(t, baseURL, http.MethodGet, "/", "", nil, map[string]string{
		"Host": "evil.example",
	})
	if badStaticHost.StatusCode != http.StatusForbidden {
		t.Fatalf("spoofed Host on / status = %d, want 403", badStaticHost.StatusCode)
	}

	badOriginResp, _ := apiCall(t, baseURL, http.MethodPost, "/api/hosts/quick-check", srv.Token(), map[string]any{}, map[string]string{
		"Origin": "http://evil.example",
	})
	if badOriginResp.StatusCode != http.StatusForbidden {
		t.Fatalf("spoofed Origin status = %d, want 403", badOriginResp.StatusCode)
	}

	goodOriginResp, _ := apiCall(t, baseURL, http.MethodPost, "/api/hosts/quick-check", srv.Token(), map[string]any{}, map[string]string{
		"Origin": baseURL,
	})
	if goodOriginResp.StatusCode != http.StatusOK {
		t.Fatalf("matching Origin status = %d, want 200", goodOriginResp.StatusCode)
	}
	if len(rec.snapshot()) != 1 {
		t.Fatalf("expected exactly 1 adapter call, got %d", len(rec.snapshot()))
	}
}

func TestStaticAssetsAndSecurityHeaders(t *testing.T) {
	srv, _, _ := startTestServer(t, nil)
	parsed, _ := url.Parse(srv.URL())
	baseURL := parsed.Scheme + "://" + parsed.Host

	resp, body := apiCall(t, baseURL, http.MethodGet, "/", "", nil, nil)
	if resp.StatusCode != http.StatusOK || !strings.Contains(string(body), "SSH 简易连接") {
		t.Fatalf("GET / status=%d body=%s", resp.StatusCode, string(body))
	}
	if resp.Header.Get("X-Content-Type-Options") != "nosniff" ||
		resp.Header.Get("Cache-Control") != "no-store" ||
		resp.Header.Get("Referrer-Policy") != "no-referrer" ||
		!strings.Contains(resp.Header.Get("Content-Security-Policy"), "default-src 'self'") {
		t.Fatalf("missing security headers: %v", resp.Header)
	}

	jsResp, _ := apiCall(t, baseURL, http.MethodGet, "/assets/app.js", "", nil, nil)
	if jsResp.StatusCode != http.StatusOK || !strings.HasPrefix(jsResp.Header.Get("Content-Type"), "text/javascript") {
		t.Fatalf("GET /assets/app.js status=%d content-type=%s", jsResp.StatusCode, jsResp.Header.Get("Content-Type"))
	}

	for _, blocked := range []string{"/.gitkeep", "/dist/.gitkeep", "/missing.js"} {
		r, _ := apiCall(t, baseURL, http.MethodGet, blocked, "", nil, nil)
		if r.StatusCode != http.StatusNotFound {
			t.Fatalf("GET %s status=%d, want 404", blocked, r.StatusCode)
		}
	}
	postRoot, _ := apiCall(t, baseURL, http.MethodPost, "/", "", map[string]any{}, nil)
	if postRoot.StatusCode != http.StatusNotFound {
		t.Fatalf("POST / status=%d, want 404", postRoot.StatusCode)
	}
}

func TestRouteValidationAndEscapedPathForwarding(t *testing.T) {
	srv, rec, _ := startTestServer(t, nil)
	parsed, _ := url.Parse(srv.URL())
	baseURL := parsed.Scheme + "://" + parsed.Host

	encodedPath := "/api/hosts/" + url.PathEscape("办公室电脑") + "/rename"
	resp, _ := apiCall(t, baseURL, http.MethodPost, encodedPath, srv.Token(), map[string]any{
		"newAlias": "家里电脑",
		"apply":    false,
	}, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("valid rename plan status = %d, want 200", resp.StatusCode)
	}

	clipResp, _ := apiCall(t, baseURL, http.MethodPost, "/api/clipboard", srv.Token(), map[string]any{
		"text":    "ssh 办公室电脑",
		"purpose": "final",
	}, nil)
	if clipResp.StatusCode != http.StatusOK {
		t.Fatalf("clipboard status = %d, want 200", clipResp.StatusCode)
	}

	calls := rec.snapshot()
	if len(calls) != 2 {
		t.Fatalf("calls = %d, want 2", len(calls))
	}
	if calls[0].Op != OpChangeHost || calls[0].Path != encodedPath || calls[0].Alias != "办公室电脑" || calls[0].Action != "rename" {
		t.Fatalf("unexpected call[0]: %+v", calls[0])
	}
	if calls[1].Op != OpWriteClipboard || calls[1].Text == nil || *calls[1].Text != "ssh 办公室电脑" || !slices.Equal(calls[1].Formats, engine.FinalClipboardFormats) {
		t.Fatalf("unexpected call[1]: %+v", calls[1])
	}

	badCases := []struct {
		method string
		path   string
		body   any
		status int
	}{
		{http.MethodPost, encodedPath, map[string]any{"newAlias": "ok"}, http.StatusBadRequest},
		{http.MethodPost, encodedPath, map[string]any{"newAlias": "ok", "extra": 1, "apply": false}, http.StatusBadRequest},
		{http.MethodPost, "/api/hosts/office/repair", map[string]any{"apply": true}, http.StatusBadRequest},
		{http.MethodPost, "/api/hosts/office/repair", map[string]any{"apply": false, "password": "secret"}, http.StatusBadRequest},
		{http.MethodPost, "/api/clipboard", map[string]any{"text": "x", "purpose": "bootstrap"}, http.StatusBadRequest},
		{http.MethodPost, "/api/clipboard", map[string]any{"os": "macos", "port": 22, "purpose": "bootstrap"}, http.StatusBadRequest},
		{http.MethodPost, "/api/clipboard", map[string]any{"purpose": "bootstrap", "os": "windows", "port": 22, "step": "bogus"}, http.StatusBadRequest},
		{http.MethodPost, "/api/clipboard", map[string]any{"purpose": "bootstrap", "os": "linux", "port": 22, "step": "config"}, http.StatusBadRequest},
		{http.MethodPost, "/api/clipboard", map[string]any{"purpose": "bootstrap", "os": "windows", "port": 22, "step": 1}, http.StatusBadRequest},
		{http.MethodPost, "/api/clipboard", map[string]any{"purpose": "bootstrap", "os": "windows", "port": 22, "extra": 1}, http.StatusBadRequest},
		{http.MethodPost, "/api/hosts/bad%2Falias/test", map[string]any{}, http.StatusBadRequest},
		{http.MethodPost, "/api/hosts/office/test", "[]", http.StatusBadRequest},
		{http.MethodPost, "/api/pair/link", map[string]any{}, http.StatusBadRequest},
		{http.MethodGet, "/api/pair/bootstrap?os=unknown&port=22", nil, http.StatusBadRequest},
		{http.MethodGet, "/api/pair/ready?ip=&port=22", nil, http.StatusBadRequest},
		{http.MethodGet, "/api/pair/ready?ip=192.0.2.20&port=70000", nil, http.StatusBadRequest},
	}
	for _, tc := range badCases {
		r, _ := apiCall(t, baseURL, tc.method, tc.path, srv.Token(), tc.body, nil)
		if r.StatusCode != tc.status {
			t.Fatalf("%s %s status=%d, want %d", tc.method, tc.path, r.StatusCode, tc.status)
		}
	}
	if len(rec.snapshot()) != 2 {
		t.Fatalf("rejected routes must not reach adapter, got %d calls", len(rec.snapshot()))
	}
}

func TestSessionWatchReplacementDisconnectAndIdleExit(t *testing.T) {
	srv, _, _ := startTestServer(t, func(cfg *Config) {
		cfg.IdleTimeout = 180 * time.Millisecond
		cfg.WatchPulse = 60 * time.Millisecond
	})
	parsed, _ := url.Parse(srv.URL())
	baseURL := parsed.Scheme + "://" + parsed.Host

	openWatch := func(id string) (*http.Response, *bufio.Reader) {
		req, err := http.NewRequest(http.MethodGet, baseURL+"/api/session/watch?id="+id, nil)
		if err != nil {
			t.Fatalf("NewRequest: %v", err)
		}
		req.Header.Set("X-Token", srv.Token())
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("open watch: %v", err)
		}
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("watch status = %d, want 200", resp.StatusCode)
		}
		br := bufio.NewReader(resp.Body)
		line, err := br.ReadString('\n')
		if err != nil || line != "connected\n" {
			t.Fatalf("initial watch line = %q, err = %v", line, err)
		}
		return resp, br
	}

	oldResp, oldReader := openWatch("tab-1")
	defer oldResp.Body.Close()

	newResp, newReader := openWatch("tab-1")
	defer newResp.Body.Close()

	if _, err := oldReader.ReadString('\n'); err != io.EOF {
		t.Fatalf("replaced watcher should reach EOF, got err=%v", err)
	}

	pulseLine, err := newReader.ReadString('\n')
	if err != nil || pulseLine != "pulse\n" {
		t.Fatalf("active watcher should receive pulse, got %q err=%v", pulseLine, err)
	}

	time.Sleep(250 * time.Millisecond)
	select {
	case <-srv.doneCh:
		t.Fatal("server exited while active watcher was still open")
	default:
	}

	closeResp, _ := apiCall(t, baseURL, http.MethodPost, "/api/session", srv.Token(), map[string]any{
		"id":     "tab-1",
		"action": "close",
	}, nil)
	if closeResp.StatusCode != http.StatusOK {
		t.Fatalf("session close status = %d", closeResp.StatusCode)
	}
	staleHeartbeat, _ := apiCall(t, baseURL, http.MethodPost, "/api/session", srv.Token(), map[string]any{
		"id":     "tab-1",
		"action": "heartbeat",
	}, nil)
	if staleHeartbeat.StatusCode != http.StatusOK {
		t.Fatalf("stale heartbeat status = %d", staleHeartbeat.StatusCode)
	}
	for {
		_, readErr := newReader.ReadString('\n')
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			t.Fatalf("unexpected watcher read error: %v", readErr)
		}
	}

	select {
	case <-srv.doneCh:
	case <-time.After(2 * time.Second):
		t.Fatal("server did not exit after last session closed and idle timeout elapsed")
	}
}

func TestSingleInstanceReuseAndDescriptorCleanup(t *testing.T) {
	dataDir := t.TempDir()
	var opened []string
	cfg := Config{
		DataDir:     dataDir,
		Adapter:     &recordingAdapter{},
		Assets:      testAssets(),
		OpenBrowser: func(u string) error { opened = append(opened, u); return nil },
		IdleTimeout: 30 * time.Second,
	}

	srv, reused, err := StartOrReuse(cfg)
	if err != nil || srv == nil || reused != "" {
		t.Fatalf("first StartOrReuse: srv=%v reused=%q err=%v", srv, reused, err)
	}
	defer srv.Stop()

	recordFile := filepath.Join(dataDir, "web-instance", "owner.json")
	if _, err := os.Stat(recordFile); err != nil {
		t.Fatalf("owner.json missing while server alive: %v", err)
	}

	srv2, reused2, err := StartOrReuse(cfg)
	if err != nil || srv2 != nil || reused2 != srv.URL() {
		t.Fatalf("second StartOrReuse: srv2=%v reused2=%q want=%q err=%v", srv2, reused2, srv.URL(), err)
	}
	if len(opened) != 2 || opened[0] != srv.URL() || opened[1] != srv.URL() {
		t.Fatalf("browser open calls = %v, want [%s %s]", opened, srv.URL(), srv.URL())
	}

	srv.Stop()
	srv.Wait()

	if _, err := os.Stat(recordFile); !os.IsNotExist(err) {
		t.Fatalf("owner.json should be removed on stop, stat err = %v", err)
	}

	srv3, reused3, err := StartOrReuse(cfg)
	if err != nil || srv3 == nil || reused3 != "" {
		t.Fatalf("third StartOrReuse after stop: srv3=%v reused3=%q err=%v", srv3, reused3, err)
	}
	srv3.Stop()
}

func TestEngineAdapterSandboxParity(t *testing.T) {
	root := t.TempDir()
	home := filepath.Join(root, "home")
	data := filepath.Join(root, "data")
	sshDir := filepath.Join(home, ".ssh")
	if err := os.MkdirAll(sshDir, 0o700); err != nil {
		t.Fatalf("mkdir .ssh: %v", err)
	}
	cfgText := strings.Join([]string{
		"# BEGIN WINDOWS-SSH-LINK office",
		"# os: windows",
		"Host office",
		"    HostName 192.0.2.10",
		"    Port 22",
		"    User xiaoming",
		"# END WINDOWS-SSH-LINK office",
		"",
		"Host rawbox",
		"    HostName 192.0.2.14",
		"    Port 2222",
		"    User ci",
		"",
	}, "\r\n")
	if err := os.WriteFile(filepath.Join(sshDir, "config"), []byte(cfgText), 0o600); err != nil {
		t.Fatalf("write config: %v", err)
	}

	termLog := filepath.Join(root, "terminal.log")
	explorerLog := filepath.Join(root, "explorer.log")
	clipLog := filepath.Join(root, "clipboard.jsonl")
	t.Setenv("SSH_EASY_LINK_HOME", home)
	t.Setenv("SSH_EASY_LINK_DATA", data)
	t.Setenv("SSH_EASY_LINK_FAKE_TERMINAL", termLog)
	t.Setenv("SSH_EASY_LINK_FAKE_EXPLORER", explorerLog)
	t.Setenv("SSH_EASY_LINK_FAKE_CLIPBOARD", clipLog)

	srv, _, err := StartOrReuse(Config{
		DataDir:     data,
		Adapter:     engineAdapter{},
		Assets:      testAssets(),
		IdleTimeout: 30 * time.Second,
	})
	if err != nil || srv == nil {
		t.Fatalf("StartOrReuse engineAdapter: %v", err)
	}
	defer srv.Stop()

	parsed, _ := url.Parse(srv.URL())
	baseURL := parsed.Scheme + "://" + parsed.Host

	hostsResp, hostsRaw := apiCall(t, baseURL, http.MethodGet, "/api/hosts", srv.Token(), nil, nil)
	if hostsResp.StatusCode != http.StatusOK || !strings.Contains(string(hostsRaw), `"alias": "office"`) {
		t.Fatalf("GET /api/hosts: status=%d body=%s", hostsResp.StatusCode, string(hostsRaw))
	}

	notManagedResp, notManagedRaw := apiCall(t, baseURL, http.MethodPost, "/api/hosts/rawbox/rename", srv.Token(), map[string]any{
		"newAlias": "taken",
		"apply":    false,
	}, nil)
	if notManagedResp.StatusCode != http.StatusConflict || !strings.Contains(string(notManagedRaw), `"NOT_MANAGED"`) {
		t.Fatalf("unmanaged rename: status=%d body=%s", notManagedResp.StatusCode, string(notManagedRaw))
	}

	dupResp, dupRaw := apiCall(t, baseURL, http.MethodPost, "/api/hosts/office/rename", srv.Token(), map[string]any{
		"newAlias": "rawbox",
		"apply":    false,
	}, nil)
	if dupResp.StatusCode != http.StatusBadRequest || !strings.Contains(string(dupRaw), `"newAlias"`) {
		t.Fatalf("duplicate rename: status=%d body=%s", dupResp.StatusCode, string(dupRaw))
	}

	missingResp, missingRaw := apiCall(t, baseURL, http.MethodPost, "/api/hosts/missing/test", srv.Token(), map[string]any{}, nil)
	if missingResp.StatusCode != http.StatusNotFound || !strings.Contains(string(missingRaw), `"NO_SUCH_HOST"`) {
		t.Fatalf("missing host test: status=%d body=%s", missingResp.StatusCode, string(missingRaw))
	}

	meResp, meRaw := apiCall(t, baseURL, http.MethodGet, "/api/me", srv.Token(), nil, nil)
	if meResp.StatusCode != http.StatusOK || !strings.Contains(string(meRaw), `"computer"`) {
		t.Fatalf("GET /api/me: status=%d body=%s", meResp.StatusCode, string(meRaw))
	}

	keyResp, keyRaw := apiCall(t, baseURL, http.MethodGet, "/api/me/key", srv.Token(), nil, nil)
	if keyResp.StatusCode != http.StatusOK || !strings.Contains(string(keyRaw), `"publicKey":null`) {
		t.Fatalf("GET /api/me/key: status=%d body=%s", keyResp.StatusCode, string(keyRaw))
	}

	folderResp, _ := apiCall(t, baseURL, http.MethodPost, "/api/me/folder", srv.Token(), map[string]any{}, nil)
	if folderResp.StatusCode != http.StatusOK {
		t.Fatalf("POST /api/me/folder status=%d", folderResp.StatusCode)
	}
	expBytes, err := os.ReadFile(explorerLog)
	if err != nil || !strings.Contains(string(expBytes), ".ssh") {
		t.Fatalf("explorer log = %q err=%v", string(expBytes), err)
	}

	termResp, _ := apiCall(t, baseURL, http.MethodPost, "/api/hosts/office/terminal", srv.Token(), map[string]any{}, nil)
	if termResp.StatusCode != http.StatusOK {
		t.Fatalf("POST /api/hosts/office/terminal status=%d", termResp.StatusCode)
	}
	termBytes, err := os.ReadFile(termLog)
	if err != nil || strings.TrimSpace(string(termBytes)) != "ssh office" {
		t.Fatalf("terminal log = %q err=%v", string(termBytes), err)
	}

	clipResp, _ := apiCall(t, baseURL, http.MethodPost, "/api/clipboard", srv.Token(), map[string]any{
		"text":    "ssh office",
		"purpose": "final",
	}, nil)
	if clipResp.StatusCode != http.StatusOK {
		t.Fatalf("POST /api/clipboard status=%d", clipResp.StatusCode)
	}
	clipBytes, err := os.ReadFile(clipLog)
	if err != nil || !strings.Contains(string(clipBytes), `"ssh office"`) {
		t.Fatalf("clipboard log = %q err=%v", string(clipBytes), err)
	}
}

func TestDefaultAdapterBuildTagIsolationAndE2ECallback(t *testing.T) {
	var mu sync.Mutex
	var received []AdapterCall
	const secret = "e2e-test-secret"
	cb := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-E2E-Secret") != secret || r.Method != http.MethodPost || r.URL.Path != "/adapter" {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		var call AdapterCall
		if err := json.NewDecoder(r.Body).Decode(&call); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		mu.Lock()
		received = append(received, call)
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		_, _ = w.Write([]byte(`{"status":200,"payload":{"hosts":[{"alias":"from-e2e"}]}}`))
	}))
	defer cb.Close()

	root := t.TempDir()
	home := filepath.Join(root, "home")
	data := filepath.Join(root, "data")
	if err := os.MkdirAll(filepath.Join(home, ".ssh"), 0o700); err != nil {
		t.Fatalf("mkdir .ssh: %v", err)
	}
	t.Setenv("SSH_EASY_LINK_HOME", home)
	t.Setenv("SSH_EASY_LINK_DATA", data)
	t.Setenv("SSH_EASY_LINK_E2E_URL", cb.URL+"/adapter")
	t.Setenv("SSH_EASY_LINK_E2E_SECRET", secret)

	srv, _, err := StartOrReuse(Config{
		DataDir:     data,
		Assets:      testAssets(),
		IdleTimeout: 30 * time.Second,
	})
	if err != nil || srv == nil {
		t.Fatalf("StartOrReuse: %v", err)
	}
	defer srv.Stop()

	parsed, _ := url.Parse(srv.URL())
	baseURL := parsed.Scheme + "://" + parsed.Host
	resp, raw := apiCall(t, baseURL, http.MethodGet, "/api/hosts", srv.Token(), nil, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/hosts status=%d", resp.StatusCode)
	}

	mu.Lock()
	count := len(received)
	mu.Unlock()

	if e2eTestBuild {
		if count != 1 || !strings.Contains(string(raw), `"from-e2e"`) {
			t.Fatalf("e2etest build must forward to callback: count=%d body=%s", count, string(raw))
		}
	} else {
		if count != 0 || !strings.Contains(string(raw), `"hosts": []`) {
			t.Fatalf("production build must ignore SSH_EASY_LINK_E2E_URL: count=%d body=%s", count, string(raw))
		}
	}
}

func TestM3PairingAndBootstrapRoutesForwardToAdapter(t *testing.T) {
	srv, rec, _ := startTestServer(t, nil)
	parsed, _ := url.Parse(srv.URL())
	baseURL := parsed.Scheme + "://" + parsed.Host
	tok := srv.Token()

	r1, _ := apiCall(t, baseURL, http.MethodGet, "/api/pair/bootstrap?os=windows&port=2222", tok, nil, nil)
	if r1.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/pair/bootstrap status=%d", r1.StatusCode)
	}

	r2, _ := apiCall(t, baseURL, http.MethodGet, "/api/pair/ready?ip=192.0.2.20&port=2222", tok, nil, nil)
	if r2.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/pair/ready status=%d", r2.StatusCode)
	}

	r3, _ := apiCall(t, baseURL, http.MethodPost, "/api/clipboard", tok, map[string]any{
		"purpose": "bootstrap",
		"os":      "windows",
		"port":    22,
		"step":    "config",
	}, nil)
	if r3.StatusCode != http.StatusOK {
		t.Fatalf("POST /api/clipboard bootstrap status=%d", r3.StatusCode)
	}

	fp := "SHA256:q3Vb8w1mK0x9Yt2Lr7cZpN4eHs6aFjD5uGi8oQwE1kU"
	r4, _ := apiCall(t, baseURL, http.MethodPost, "/api/pair/link", tok, map[string]any{
		"ip":          "192.0.2.20",
		"port":        22,
		"user":        "Administrator",
		"alias":       "办公室新电脑",
		"os":          "windows",
		"fingerprint": fp,
		"password":    "OneTimePw_123",
	}, nil)
	if r4.StatusCode != http.StatusOK {
		t.Fatalf("POST /api/pair/link status=%d", r4.StatusCode)
	}

	r5, _ := apiCall(t, baseURL, http.MethodPost, "/api/pair/cancel", tok, map[string]any{}, nil)
	if r5.StatusCode != http.StatusOK {
		t.Fatalf("POST /api/pair/cancel status=%d", r5.StatusCode)
	}

	r6, _ := apiCall(t, baseURL, http.MethodPost, "/api/hosts/office/repair", tok, map[string]any{
		"apply":    true,
		"password": "OneTimePw_123",
	}, nil)
	if r6.StatusCode != http.StatusOK {
		t.Fatalf("POST /api/hosts/office/repair apply=true status=%d", r6.StatusCode)
	}

	calls := rec.snapshot()
	if len(calls) != 6 {
		t.Fatalf("calls = %d, want 6", len(calls))
	}
	if calls[0].Op != OpGetBootstrap || calls[0].Body["os"] != "windows" || calls[0].Body["port"] != 2222 {
		t.Fatalf("call[0] = %+v", calls[0])
	}
	if calls[1].Op != OpProbeReady || calls[1].Body["ip"] != "192.0.2.20" || calls[1].Body["port"] != 2222 {
		t.Fatalf("call[1] = %+v", calls[1])
	}
	if calls[2].Op != OpWriteClipboard || calls[2].Purpose != "bootstrap" || calls[2].Text != nil || calls[2].Formats != nil || calls[2].Body["step"] != "config" {
		t.Fatalf("call[2] = %+v", calls[2])
	}
	if calls[3].Op != OpPairLink || calls[3].Body["alias"] != "办公室新电脑" || calls[3].Body["fingerprint"] != fp {
		t.Fatalf("call[3] = %+v", calls[3])
	}
	if calls[4].Op != OpPairCancel {
		t.Fatalf("call[4] = %+v", calls[4])
	}
	if calls[5].Op != OpChangeHost || calls[5].Action != "repair" || calls[5].Alias != "office" {
		t.Fatalf("call[5] = %+v", calls[5])
	}
}

func TestBootstrapStepsPayloadAndClipboardStepSelection(t *testing.T) {
	clipLog := filepath.Join(t.TempDir(), "clipboard.jsonl")
	t.Setenv("SSH_EASY_LINK_FAKE_CLIPBOARD", clipLog)
	t.Setenv("SSH_EASY_LINK_CLIPBOARD_BUSY_PROCESS", "")

	srv, _, _ := startTestServer(t, func(cfg *Config) {
		cfg.Adapter = engineAdapter{}
	})
	parsed, _ := url.Parse(srv.URL())
	baseURL := parsed.Scheme + "://" + parsed.Host
	tok := srv.Token()

	getBootstrap := func(path string) map[string]any {
		t.Helper()
		resp, raw := apiCall(t, baseURL, http.MethodGet, path, tok, nil, nil)
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("GET %s status=%d body=%s", path, resp.StatusCode, string(raw))
		}
		var payload map[string]any
		if err := json.Unmarshal(raw, &payload); err != nil {
			t.Fatalf("decode %s: %v", path, err)
		}
		return payload
	}

	win := getBootstrap("/api/pair/bootstrap?os=windows&port=2222")
	if win["kind"] != "command" || win["shell"] != "windows" {
		t.Fatalf("windows payload = %v", win)
	}
	winSteps, _ := win["steps"].([]any)
	if len(winSteps) != 2 {
		t.Fatalf("windows steps = %v", win["steps"])
	}
	stepText := func(step any) string {
		t.Helper()
		m, _ := step.(map[string]any)
		text, _ := m["text"].(string)
		if text == "" {
			t.Fatalf("step missing text: %v", step)
		}
		length, _ := m["length"].(float64)
		wantLength := len(utf16.Encode([]rune(text)))
		if int(length) != wantLength {
			t.Fatalf("step length=%v, want %d", length, wantLength)
		}
		return text
	}
	installText := stepText(winSteps[0])
	configText := stepText(winSteps[1])
	if winSteps[0].(map[string]any)["id"] != "install" || winSteps[0].(map[string]any)["label"] != "安装 OpenSSH" {
		t.Fatalf("install step metadata = %v", winSteps[0])
	}
	if winSteps[1].(map[string]any)["id"] != "config" || winSteps[1].(map[string]any)["label"] != "配置并开启 SSH" {
		t.Fatalf("config step metadata = %v", winSteps[1])
	}

	lin := getBootstrap("/api/pair/bootstrap?os=linux&port=2222")
	linSteps, _ := lin["steps"].([]any)
	if len(linSteps) != 1 || linSteps[0].(map[string]any)["id"] != "setup" || linSteps[0].(map[string]any)["label"] != "安装并开启 SSH" {
		t.Fatalf("linux payload = %v", lin)
	}
	linuxText := stepText(linSteps[0])

	mac := getBootstrap("/api/pair/bootstrap?os=macos&port=22")
	if mac["kind"] != "manual" || mac["shell"] != "macos" {
		t.Fatalf("macos payload = %v", mac)
	}
	if _, hasSteps := mac["steps"]; hasSteps {
		t.Fatalf("macos payload must omit steps: %v", mac)
	}

	postClipboard := func(body map[string]any) (*http.Response, []byte) {
		t.Helper()
		return apiCall(t, baseURL, http.MethodPost, "/api/clipboard", tok, body, nil)
	}

	resp, raw := postClipboard(map[string]any{"purpose": "bootstrap", "os": "windows", "port": 2222, "step": "config"})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("config step clipboard status=%d body=%s", resp.StatusCode, string(raw))
	}
	resp, raw = postClipboard(map[string]any{"purpose": "bootstrap", "os": "windows", "port": 2222})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("default step clipboard status=%d body=%s", resp.StatusCode, string(raw))
	}
	resp, raw = postClipboard(map[string]any{"purpose": "bootstrap", "os": "linux", "port": 2222, "step": "setup"})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("setup step clipboard status=%d body=%s", resp.StatusCode, string(raw))
	}

	resp, raw = postClipboard(map[string]any{"purpose": "bootstrap", "os": "windows", "port": 2222, "step": "bogus"})
	if resp.StatusCode != http.StatusBadRequest || !strings.Contains(string(raw), `"INVALID_FIELD"`) || !strings.Contains(string(raw), `"step"`) {
		t.Fatalf("unknown step status=%d body=%s", resp.StatusCode, string(raw))
	}
	resp, raw = postClipboard(map[string]any{"purpose": "bootstrap", "os": "windows", "port": 2222, "text": "echo injected"})
	if resp.StatusCode != http.StatusBadRequest || !strings.Contains(string(raw), `"INVALID_FIELD"`) || !strings.Contains(string(raw), `"text"`) {
		t.Fatalf("external text status=%d body=%s", resp.StatusCode, string(raw))
	}

	clipRaw, err := os.ReadFile(clipLog)
	if err != nil {
		t.Fatalf("read clipboard log: %v", err)
	}
	lines := strings.Split(strings.TrimSpace(string(clipRaw)), "\n")
	if len(lines) != 3 {
		t.Fatalf("clipboard writes = %d, want 3:\n%s", len(lines), string(clipRaw))
	}
	want := []string{configText, installText, linuxText}
	for i, line := range lines {
		var entry map[string]any
		if err := json.Unmarshal([]byte(line), &entry); err != nil {
			t.Fatalf("decode clipboard line %d: %v", i, err)
		}
		if entry["purpose"] != "bootstrap" || entry["text"] != want[i] {
			t.Fatalf("clipboard write %d = %v, want text for step %d", i, entry, i)
		}
	}
}

func TestM4LocalAndBackupRoutesAndEscapedFingerprint(t *testing.T) {
	srv, rec, _ := startTestServer(t, nil)
	parsed, _ := url.Parse(srv.URL())
	baseURL := parsed.Scheme + "://" + parsed.Host
	tok := srv.Token()

	rawFP := "SHA256:Xb2kL9pQ1mR4vT7+Y0zN3/F6hJ8sD5gA2uE4iO9QwM"
	escapedDelete := "/api/local/keys/" + url.PathEscape(rawFP)

	requests := []struct {
		method string
		path   string
		body   any
		wantOp AdapterOp
	}{
		{http.MethodGet, "/api/local", nil, OpGetLocal},
		{http.MethodPost, "/api/local/check", map[string]any{}, OpLocalCheck},
		{http.MethodPost, "/api/local/system-settings", map[string]any{}, OpOpenSystemSettings},
		{http.MethodPost, "/api/local/service", map[string]any{"enabled": true, "apply": false}, OpLocalService},
		{http.MethodPost, "/api/local/autostart", map[string]any{"enabled": false, "apply": false}, OpLocalAutostart},
		{http.MethodPost, "/api/local/password-login", map[string]any{"enabled": false, "apply": false}, OpLocalPasswordLogin},
		{http.MethodPost, "/api/local/peers", map[string]any{"peers": []string{"999.999.1.1"}, "apply": false}, OpLocalPeers},
		{http.MethodPost, "/api/local/port", map[string]any{"port": 70000, "apply": false}, OpLocalPort},
		{http.MethodPost, "/api/local/keys", map[string]any{"publicKey": "not-a-valid-key", "apply": false}, OpLocalAddKey},
		{http.MethodDelete, escapedDelete, map[string]any{"apply": true}, OpLocalRemoveKey},
		{http.MethodGet, "/api/backups", nil, OpGetBackups},
		{http.MethodPost, "/api/backups/20261208-102200/restore", map[string]any{"apply": false}, OpRestoreBackup},
	}

	for _, req := range requests {
		resp, _ := apiCall(t, baseURL, req.method, req.path, tok, req.body, nil)
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("%s %s status=%d, want 200", req.method, req.path, resp.StatusCode)
		}
	}

	calls := rec.snapshot()
	if len(calls) != len(requests) {
		t.Fatalf("calls = %d, want %d", len(calls), len(requests))
	}
	for i, req := range requests {
		if calls[i].Op != req.wantOp {
			t.Fatalf("calls[%d].Op = %s, want %s", i, calls[i].Op, req.wantOp)
		}
	}
	if calls[9].Fingerprint != rawFP || calls[9].Body["apply"] != true || calls[9].Path != escapedDelete {
		t.Fatalf("DELETE fingerprint call = %+v, want fp=%q apply=true", calls[9], rawFP)
	}
	if calls[11].BackupID != "20261208-102200" || calls[11].Body["apply"] != false {
		t.Fatalf("restore call = %+v", calls[11])
	}

	badDelete, _ := apiCall(t, baseURL, http.MethodDelete, escapedDelete, tok, "[]", nil)
	if badDelete.StatusCode != http.StatusBadRequest {
		t.Fatalf("DELETE non-object JSON status=%d, want 400", badDelete.StatusCode)
	}
}

func TestTrialReplacementScope(t *testing.T) {
	dir := t.TempDir()
	build := strings.Repeat("a", 64)
	start := func(id string) *Server {
		t.Helper()
		srv, _, err := StartOrReuse(Config{DataDir: dir, trialID: id, buildID: build, Assets: testAssets()})
		if err != nil || srv == nil {
			t.Fatalf("start %q: %v", id, err)
		}
		t.Cleanup(srv.Stop)
		return srv
	}
	normal, first, other := start(""), start("one"), start("two")
	reject := func(srv *Server, id string) {
		t.Helper()
		req, err := http.NewRequest(http.MethodPost, srv.origin+"/api/instance", strings.NewReader("{}"))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("X-Token", srv.token)
		req.Header.Set("X-Replace-Trial", id)
		resp, err := probeHTTPClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusConflict {
			t.Fatalf("replacement returned %d", resp.StatusCode)
		}
	}
	id := "one." + strconv.Itoa(os.Getpid())
	reject(normal, id)
	reject(other, id)
	reject(first, "one.0")
	for _, target := range []struct {
		srv *Server
		pid int
	}{{normal, os.Getpid()}, {other, os.Getpid()}, {first, os.Getpid() + 1}} {
		body := map[string]any{"scope": first.scope, "pid": target.pid, "buildID": strings.Repeat("b", 64)}
		resp, _ := apiCall(t, target.srv.origin, "POST", "/api/instance/launch", target.srv.token, body, nil)
		if resp.StatusCode != 409 {
			t.Fatal("unrelated launch accepted")
		}
	}
	first.mu.Lock()
	first.pending++
	first.mu.Unlock()
	reject(first, id)
	first.mu.Lock()
	first.pending--
	first.mu.Unlock()
	reject(first, id)
	cfg := Config{DataDir: dir, trialID: "one", buildID: build}
	if srv, u, err := StartOrReuse(cfg); srv != nil || u != first.URL() || err != nil {
		t.Fatal("same build did not reuse")
	}
	build = strings.Repeat("b", 64)
	cfg.buildID = build
	first.handleSession(map[string]any{"id": "page", "action": "open"})
	if _, _, err := StartOrReuse(cfg); err != errActive {
		t.Fatal("active page not protected")
	}
	first.handleSession(map[string]any{"id": "page", "action": "close"})
	next := start("one")
	select {
	case <-first.doneCh:
	case <-time.After(time.Second):
		t.Fatal("old trial still running")
	}
	for _, srv := range []*Server{normal, other, next} {
		if u, err := probeExistingInstance(srv.recordPath, Config{}); err != nil || u != srv.URL() {
			t.Fatal("unrelated instance interrupted")
		}
	}
}

func TestTrialStopAndLaunchDuringTask(t *testing.T) {
	cfg := Config{DataDir: t.TempDir(), trialID: "fixture", buildID: strings.Repeat("a", 64)}
	entered, release := make(chan struct{}), make(chan struct{})
	cfg.Adapter = &recordingAdapter{reply: func(AdapterCall) engine.WebResponse {
		close(entered)
		<-release
		return engine.WebJSON(200, map[string]bool{"ok": true})
	}}
	srv, _, err := StartOrReuse(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer srv.Stop()
	unblock := sync.OnceFunc(func() { close(release) })
	defer unblock()
	stop := func(body string, want int) {
		t.Helper()
		resp, _ := apiCall(t, srv.origin, "POST", "/api/instance/stop", srv.token, body, nil)
		if resp.StatusCode != want {
			t.Fatalf("stop status %d, want %d", resp.StatusCode, want)
		}
	}
	for _, raw := range []string{"", " ", "null", "[]", `{"force":true}`, "{}{}"} {
		stop(raw, 400)
	}
	for _, headers := range []map[string]string{{"Origin": "https://example.invalid"}, {"Host": "example.invalid"}} {
		resp, _ := apiCall(t, srv.origin, "POST", "/api/instance/stop", srv.token, "{}", headers)
		if resp.StatusCode != 403 {
			t.Fatal("invalid request accepted")
		}
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		apiCall(t, srv.origin, "GET", "/api/hosts", srv.token, nil, nil)
	}()
	select {
	case <-entered:
	case <-time.After(3 * time.Second):
		t.Fatal("task did not start")
	}
	stop("{}", 409)
	if _, u, err := StartOrReuse(cfg); err != nil || u != srv.URL() {
		t.Fatal("busy same build not reused")
	}
	cfg.buildID = strings.Repeat("b", 64)
	if _, _, err := StartOrReuse(cfg); err != errBusy {
		t.Fatal("busy instance not protected")
	}
	unblock()
	<-done
	stop("{}", 200)
	srv.Wait()
	if _, err := os.Stat(srv.recordPath); !os.IsNotExist(err) {
		t.Fatal("owner record remains")
	}
}

func TestLegacyTrialNeverReceivesReplacementHeader(t *testing.T) {
	legacy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/instance/launch" || r.Header.Get("X-Replace-Trial") != "" {
			t.Error("unsafe legacy probe")
		}
		w.WriteHeader(404)
	}))
	defer legacy.Close()
	u, _ := url.Parse(legacy.URL)
	port, _ := strconv.Atoi(u.Port())
	path := filepath.Join(t.TempDir(), "owner.json")
	if err := writeOwnerRecordAtomic(path, ownerRecord{Port: port, PID: 1, Token: strings.Repeat("a", 43)}); err != nil {
		t.Fatal(err)
	}
	if _, err := probeExistingInstance(path, Config{trialID: "one"}); err != errLegacy {
		t.Fatal("legacy instance not detected")
	}
}

func TestTrialPIDProbeDoesNotKeepServiceAlive(t *testing.T) {
	srv, _, _ := startTestServer(t, func(cfg *Config) {
		cfg.trialID = "fixture"
		cfg.buildID = strings.Repeat("a", 64)
		cfg.IdleTimeout = 350 * time.Millisecond
	})
	ticker := time.NewTicker(75 * time.Millisecond)
	defer ticker.Stop()
	deadline := time.After(2 * time.Second)
	for {
		select {
		case <-srv.doneCh:
			return
		case <-deadline:
			t.Fatal("PID checks kept service alive")
		case <-ticker.C:
			req, _ := http.NewRequest("GET", srv.origin+"/api/instance/trial", nil)
			req.Header.Set("X-Token", srv.token)
			if resp, err := probeHTTPClient.Do(req); err == nil {
				resp.Body.Close()
			}
		}
	}
}
