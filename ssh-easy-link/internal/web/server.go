package web

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode/utf8"

	"ssh-easy-link/internal/engine"
)

const (
	loopbackHost        = "127.0.0.1"
	defaultIdleTimeout  = 60*time.Second + 50*time.Millisecond
	defaultSessionStale = 4 * time.Second
	defaultWatchPulse   = 2 * time.Second
	maxJSONBodyBytes    = 64 * 1024
)

type Config struct {
	trialID      string
	DataDir      string
	Adapter      Adapter
	Assets       fs.FS
	OpenBrowser  func(string) error
	IdleTimeout  time.Duration
	SessionStale time.Duration
	WatchPulse   time.Duration
}

type ownerRecord struct {
	PID   int    `json:"pid,omitempty"`
	Port  int    `json:"port"`
	Token string `json:"token"`
}

type sessionWatcher struct {
	done      chan struct{}
	closeOnce sync.Once
}

func newSessionWatcher() *sessionWatcher {
	return &sessionWatcher{done: make(chan struct{})}
}

func (w *sessionWatcher) cancel() {
	w.closeOnce.Do(func() {
		close(w.done)
	})
}

type Server struct {
	trialID       string
	port          int
	token         string
	origin        string
	hostHeader    string
	url           string
	status        *engine.HostStatusManager
	adapter       Adapter
	assets        fs.FS
	idleTimeout   time.Duration
	sessionStale  time.Duration
	watchPulse    time.Duration
	recordPath    string
	recordCreated bool
	releaseLock   func()
	httpServer    *http.Server

	mu        sync.Mutex
	sessions  map[string]time.Time
	watchers  map[string]*sessionWatcher
	pending   int
	idleSince time.Time
	idleTimer *time.Timer
	stopped   bool

	stopOnce sync.Once
	doneCh   chan struct{}
}

func (s *Server) URL() string   { return s.url }
func (s *Server) Token() string { return s.token }
func (s *Server) Wait()         { <-s.doneCh }

func Run(out io.Writer) int {
	paths := engine.CurrentPaths()
	openBrowser := engine.OpenDefaultBrowser
	if os.Getenv("SSH_EASY_LINK_NO_BROWSER") == "1" {
		openBrowser = func(string) error { return nil }
	}
	cfg := Config{
		DataDir:     paths.Data,
		Adapter:     defaultAdapter(),
		Assets:      distFS,
		OpenBrowser: openBrowser,
	}
	if os.Getenv("SSH_EASY_LINK_TRIAL") == "1" {
		exe, err := os.Executable()
		if err != nil {
			return 1
		}
		if resolved, err := filepath.EvalSymlinks(exe); err == nil {
			exe = resolved
		}
		cfg.trialID = fmt.Sprintf("%x", sha256.Sum256([]byte(exe)))
	}
	srv, reusedURL, err := StartOrReuse(cfg)
	if err != nil {
		fmt.Fprintln(os.Stderr, err.Error())
		return 1
	}
	if srv == nil {
		fmt.Fprintln(out, reusedURL)
		return 0
	}
	ctx, stopSignals := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stopSignals()
	go func() {
		select {
		case <-ctx.Done():
			srv.Stop()
		case <-srv.doneCh:
		}
	}()
	fmt.Fprintln(out, srv.URL())
	srv.Wait()
	return 0
}

func StartOrReuse(cfg Config) (*Server, string, error) {
	if cfg.DataDir == "" {
		return nil, "", errors.New("缺少实例数据目录。")
	}
	if cfg.Adapter == nil {
		cfg.Adapter = defaultAdapter()
	}
	if cfg.Assets == nil {
		cfg.Assets = distFS
	}
	if cfg.OpenBrowser == nil {
		cfg.OpenBrowser = func(string) error { return nil }
	}
	if cfg.IdleTimeout <= 0 {
		cfg.IdleTimeout = defaultIdleTimeout
	}
	if cfg.SessionStale <= 0 {
		cfg.SessionStale = defaultSessionStale
	}
	if cfg.WatchPulse <= 0 {
		cfg.WatchPulse = defaultWatchPulse
	}

	instanceDir := filepath.Join(cfg.DataDir, "web-instance")
	if cfg.trialID != "" {
		instanceDir += "-" + cfg.trialID
	}
	if err := engine.PreparePrivateDir(instanceDir); err != nil {
		return nil, "", err
	}
	lockPath := filepath.Join(instanceDir, "owner.lock")
	recordPath := filepath.Join(instanceDir, "owner.json")

	releaseLock, acquired, err := tryLockInstance(lockPath)
	if err != nil {
		return nil, "", err
	}
	if !acquired {
		deadline := time.Now().Add(5 * time.Second)
		for {
			if reusedURL, ok := probeExistingInstance(recordPath, cfg.trialID); ok {
				if err := cfg.OpenBrowser(reusedURL); err != nil {
					return nil, "", err
				}
				return nil, reusedURL, nil
			}
			releaseLock, acquired, err = tryLockInstance(lockPath)
			if err != nil {
				return nil, "", err
			}
			if acquired {
				break
			}
			if !time.Now().Before(deadline) {
				return nil, "", errors.New("已有 SSH 简易连接实例正在启动或退出，请稍后再双击。")
			}
			time.Sleep(50 * time.Millisecond)
		}
	}

	srv, err := startOwned(cfg, recordPath, releaseLock)
	if err != nil {
		return nil, "", err
	}
	if err := cfg.OpenBrowser(srv.URL()); err != nil {
		srv.Stop()
		return nil, "", err
	}
	return srv, "", nil
}

func startOwned(cfg Config, recordPath string, releaseLock func()) (*Server, error) {
	rawToken := make([]byte, 32)
	if _, err := rand.Read(rawToken); err != nil {
		releaseLock()
		return nil, err
	}
	token := base64.RawURLEncoding.EncodeToString(rawToken)

	ln, err := net.Listen("tcp4", loopbackHost+":0")
	if err != nil {
		releaseLock()
		return nil, err
	}
	port := ln.Addr().(*net.TCPAddr).Port
	hostHeader := net.JoinHostPort(loopbackHost, strconv.Itoa(port))
	origin := "http://" + hostHeader
	launchURL := fmt.Sprintf("%s/#t=%s", origin, token)

	s := &Server{
		trialID:      cfg.trialID,
		port:         port,
		token:        token,
		origin:       origin,
		hostHeader:   hostHeader,
		url:          launchURL,
		adapter:      cfg.Adapter,
		assets:       cfg.Assets,
		idleTimeout:  cfg.IdleTimeout,
		sessionStale: cfg.SessionStale,
		watchPulse:   cfg.WatchPulse,
		recordPath:   recordPath,
		releaseLock:  releaseLock,
		sessions:     map[string]time.Time{},
		watchers:     map[string]*sessionWatcher{},
		idleSince:    time.Now(),
		doneCh:       make(chan struct{}),
	}
	if _, ok := s.adapter.(engineAdapter); ok {
		s.status = engine.NewHostStatusManager(engine.CurrentPaths())
	}
	s.httpServer = &http.Server{
		Handler:           http.HandlerFunc(s.handleHTTP),
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       65 * time.Second,
	}

	if recordPath != "" {
		rec := ownerRecord{Port: port, Token: token}
		if cfg.trialID != "" {
			rec.PID = os.Getpid()
		}
		if err := writeOwnerRecordAtomic(recordPath, rec); err != nil {
			_ = ln.Close()
			s.Stop()
			return nil, err
		}
		s.recordCreated = true
	}

	go func() {
		if serveErr := s.httpServer.Serve(ln); serveErr != nil && !errors.Is(serveErr, http.ErrServerClosed) {
			s.Stop()
		}
	}()

	s.mu.Lock()
	s.scheduleIdleLocked()
	s.mu.Unlock()
	return s, nil
}

func (s *Server) Stop() {
	s.stopOnce.Do(func() {
		s.mu.Lock()
		s.stopped = true
		if s.idleTimer != nil {
			s.idleTimer.Stop()
			s.idleTimer = nil
		}
		openWatchers := make([]*sessionWatcher, 0, len(s.watchers))
		for _, w := range s.watchers {
			openWatchers = append(openWatchers, w)
		}
		clear(s.watchers)
		clear(s.sessions)
		s.mu.Unlock()

		if s.status != nil {
			s.status.Stop()
		}
		for _, w := range openWatchers {
			w.cancel()
		}
		if s.recordCreated && s.recordPath != "" {
			removeRegularFile(s.recordPath)
		}
		if s.httpServer != nil {
			ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
			_ = s.httpServer.Shutdown(ctx)
			cancel()
			_ = s.httpServer.Close()
		}
		if s.releaseLock != nil {
			s.releaseLock()
		}
		close(s.doneCh)
	})
}

func (s *Server) scheduleIdleLocked() {
	if s.idleTimer != nil {
		s.idleTimer.Stop()
		s.idleTimer = nil
	}
	if s.stopped {
		return
	}
	now := time.Now()
	var latestExpired time.Time
	var nextExpiry time.Time
	for id, expiry := range s.sessions {
		if _, watched := s.watchers[id]; watched {
			continue
		}
		if !expiry.After(now) {
			delete(s.sessions, id)
			if expiry.After(latestExpired) {
				latestExpired = expiry
			}
		} else if nextExpiry.IsZero() || expiry.Before(nextExpiry) {
			nextExpiry = expiry
		}
	}
	if len(s.sessions) > 0 {
		s.idleSince = time.Time{}
		if !nextExpiry.IsZero() {
			s.idleTimer = time.AfterFunc(max(nextExpiry.Sub(now), time.Millisecond), s.onIdleTimer)
		}
		return
	}
	if s.idleSince.IsZero() {
		if !latestExpired.IsZero() {
			s.idleSince = latestExpired
		} else {
			s.idleSince = now
		}
	}
	if s.pending > 0 {
		return
	}
	remaining := s.idleSince.Add(s.idleTimeout).Sub(now)
	if remaining <= 0 {
		go s.Stop()
		return
	}
	s.idleTimer = time.AfterFunc(remaining, s.onIdleTimer)
}

func (s *Server) onIdleTimer() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.scheduleIdleLocked()
}

func (s *Server) touchLaunch() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.sessions) == 0 {
		s.idleSince = time.Now()
	}
	s.scheduleIdleLocked()
}

func validSessionID(id string) bool {
	return len(id) >= 1 && len(id) <= 128 && utf8.ValidString(id)
}

func (s *Server) closeSessionLocked(id string) *sessionWatcher {
	w := s.watchers[id]
	delete(s.watchers, id)
	delete(s.sessions, id)
	if len(s.sessions) == 0 {
		s.idleSince = time.Now()
	}
	s.scheduleIdleLocked()
	return w
}

func (s *Server) handleSession(body map[string]any) bool {
	id, ok1 := body["id"].(string)
	action, ok2 := body["action"].(string)
	if !ok1 || !ok2 || !validSessionID(id) {
		return false
	}
	var canceled *sessionWatcher
	s.mu.Lock()
	if s.stopped {
		s.mu.Unlock()
		return false
	}
	switch action {
	case "open":
		s.sessions[id] = time.Now().Add(s.sessionStale)
		s.scheduleIdleLocked()
	case "heartbeat":
		if _, exists := s.sessions[id]; exists {
			s.sessions[id] = time.Now().Add(s.sessionStale)
			if _, watched := s.watchers[id]; !watched {
				s.scheduleIdleLocked()
			}
		}
	case "close":
		canceled = s.closeSessionLocked(id)
	default:
		s.mu.Unlock()
		return false
	}
	s.mu.Unlock()
	if canceled != nil {
		canceled.cancel()
	}
	return true
}

func (s *Server) handleSessionWatch(w http.ResponseWriter, r *http.Request) {
	id := r.URL.Query().Get("id")
	if !validSessionID(id) {
		writeWebResponse(w, engine.WebError(400, "INVALID_FIELD", "请求字段不正确。", nil))
		return
	}
	watcher := newSessionWatcher()
	s.mu.Lock()
	if s.stopped {
		s.mu.Unlock()
		writeWebResponse(w, engine.WebError(503, "INTERNAL", "本机服务暂时无法处理此请求。", nil))
		return
	}
	previous := s.watchers[id]
	s.watchers[id] = watcher
	s.sessions[id] = time.Now().Add(s.sessionStale)
	s.scheduleIdleLocked()
	s.mu.Unlock()

	if previous != nil {
		previous.cancel()
	}

	var changes <-chan struct{}
	if s.status != nil {
		changes = s.status.Changes()
	}
	rc := http.NewResponseController(w)
	_ = rc.SetWriteDeadline(time.Now().Add(5 * time.Second))
	setSecurityHeaders(w.Header())
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	if _, err := w.Write([]byte("connected\n")); err != nil {
		s.finishWatcher(id, watcher)
		return
	}
	if err := rc.Flush(); err != nil {
		s.finishWatcher(id, watcher)
		return
	}

	ticker := time.NewTicker(s.watchPulse)
	defer ticker.Stop()

	for {
		message := "pulse\n"
		select {
		case <-changes:
			changes = s.status.Changes()
			message = "hosts\n"
		case <-r.Context().Done():
			s.finishWatcher(id, watcher)
			return
		case <-watcher.done:
			return
		case <-ticker.C:
		}
		_ = rc.SetWriteDeadline(time.Now().Add(5 * time.Second))
		if _, err := w.Write([]byte(message)); err != nil {
			s.finishWatcher(id, watcher)
			return
		}
		if err := rc.Flush(); err != nil {
			s.finishWatcher(id, watcher)
			return
		}
	}
}

func (s *Server) finishWatcher(id string, watcher *sessionWatcher) {
	s.mu.Lock()
	if s.watchers[id] == watcher {
		s.closeSessionLocked(id)
	}
	s.mu.Unlock()
}

func (s *Server) handleHTTP(w http.ResponseWriter, r *http.Request) {
	defer func() {
		if recover() != nil {
			writeWebResponse(w, engine.WebError(500, "INTERNAL", "本机服务暂时无法处理此请求。", nil))
		}
	}()

	if !s.validHostAndOrigin(r) {
		writeWebResponse(w, engine.WebError(403, "BAD_TOKEN", "令牌无效。", nil))
		return
	}

	escapedPath := r.URL.EscapedPath()
	if escapedPath == "" {
		escapedPath = r.URL.Path
	}

	if !strings.HasPrefix(escapedPath, "/api/") {
		if r.Method != http.MethodGet || !serveStaticAsset(w, s.assets, r.URL.Path) {
			writeWebResponse(w, engine.WebError(404, "NOT_FOUND", "没有这个接口。", nil))
		}
		return
	}

	tokens := r.Header.Values("X-Token")
	if len(tokens) != 1 || !tokenMatches(tokens[0], s.token) {
		writeWebResponse(w, engine.WebError(403, "BAD_TOKEN", "令牌无效。", nil))
		return
	}

	body := map[string]any{}
	if r.Method == http.MethodPost || r.Method == http.MethodDelete {
		rc := http.NewResponseController(w)
		_ = rc.SetReadDeadline(time.Now().Add(10 * time.Second))
		parsed, ok := readJSONObject(r.Body)
		_ = rc.SetReadDeadline(time.Time{})
		if !ok {
			writeWebResponse(w, engine.WebError(400, "INVALID_FIELD", "请求字段不正确。", nil))
			return
		}
		body = parsed
	}

	switch escapedPath {
	case "/api/instance":
		switch r.Method {
		case http.MethodGet, http.MethodPost:
			if r.Method == http.MethodPost {
				if id := r.Header.Get("X-Replace-Trial"); id != "" {
					s.mu.Lock()
					allowed := s.trialID != "" && id == s.trialID+"."+strconv.Itoa(os.Getpid()) && s.pending == 0 && !s.stopped
					if allowed {
						s.stopped = true
					}
					s.mu.Unlock()
					if !allowed {
						w.WriteHeader(http.StatusConflict)
						return
					}
					w.WriteHeader(http.StatusNoContent)
					go s.Stop()
					return
				}
				s.touchLaunch()
			}
			writeWebResponse(w, engine.WebJSON(200, map[string]any{
				"ready":   true,
				"address": loopbackHost,
				"port":    s.port,
			}))
			return
		default:
			writeWebResponse(w, engine.WebError(404, "NOT_FOUND", "没有这个接口。", nil))
			return
		}
	case "/api/session":
		if r.Method != http.MethodPost {
			writeWebResponse(w, engine.WebError(404, "NOT_FOUND", "没有这个接口。", nil))
			return
		}
		if !s.handleSession(body) {
			writeWebResponse(w, engine.WebError(400, "INVALID_FIELD", "请求字段不正确。", nil))
			return
		}
		writeWebResponse(w, engine.WebJSON(200, map[string]any{"ok": true}))
		return
	case "/api/session/watch":
		if r.Method != http.MethodGet {
			writeWebResponse(w, engine.WebError(404, "NOT_FOUND", "没有这个接口。", nil))
			return
		}
		s.handleSessionWatch(w, r)
		return
	}

	s.mu.Lock()
	if s.stopped {
		s.mu.Unlock()
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	s.pending++
	if len(s.sessions) == 0 {
		s.scheduleIdleLocked()
	}
	s.mu.Unlock()

	defer func() {
		s.mu.Lock()
		s.pending--
		if len(s.sessions) == 0 {
			s.scheduleIdleLocked()
		}
		s.mu.Unlock()
	}()

	switch escapedPath {
	case "/api/me/shell":
		switch r.Method {
		case http.MethodGet:
			writeWebResponse(w, engine.WebTerminalPreference(nil))
		case http.MethodPost:
			writeWebResponse(w, engine.WebTerminalPreference(body))
		default:
			writeWebResponse(w, engine.WebError(404, "NOT_FOUND", "没有这个接口。", nil))
		}
		return
	}
	call, immediate := matchAdapterRoute(r.Method, escapedPath, r.URL.Query(), body)
	if immediate != nil {
		writeWebResponse(w, *immediate)
		return
	}
	call.Context = r.Context()
	if s.status != nil {
		switch call.Op {
		case OpGetHosts:
			if r.URL.Query().Get("status") == "1" {
				writeWebResponse(w, s.status.Snapshot())
				return
			}
		case OpQuickCheck:
			writeWebResponse(w, s.status.Quick(body["missingOnly"] == true))
			return
		case OpTestHost:
			writeWebResponse(w, s.status.Full(call.Alias))
			return
		}
	}
	res := s.adapter.Dispatch(*call)
	if s.status != nil && res.Status == 200 && (call.Op == OpPairLink || (call.Op == OpChangeHost || call.Op == OpRestoreBackup) && body["apply"] == true) {
		var report struct {
			Success  bool
			Executed bool
		}
		if json.Unmarshal(res.Body, &report) == nil && report.Success && report.Executed {
			alias := call.Alias
			if call.Op == OpPairLink {
				alias, _ = body["alias"].(string)
			}
			rename, _ := body["newAlias"].(string)
			s.status.Applied(alias, rename, call.Op == OpPairLink || call.Action == "repair")
		}
	}
	writeWebResponse(w, res)
}

func (s *Server) validHostAndOrigin(r *http.Request) bool {
	if r.Host != s.hostHeader {
		return false
	}
	origins := r.Header.Values("Origin")
	if len(origins) > 1 {
		return false
	}
	if len(origins) == 1 && origins[0] != "" && origins[0] != s.origin {
		return false
	}
	return true
}

func tokenMatches(supplied, expected string) bool {
	return len(supplied) == len(expected) && subtle.ConstantTimeCompare([]byte(supplied), []byte(expected)) == 1
}

func readJSONObject(r io.Reader) (map[string]any, bool) {
	if r == nil {
		return map[string]any{}, true
	}
	raw, err := io.ReadAll(io.LimitReader(r, maxJSONBodyBytes+1))
	defer clear(raw)
	if err != nil || len(raw) > maxJSONBodyBytes {
		return nil, false
	}
	if len(bytes.TrimSpace(raw)) == 0 {
		return map[string]any{}, true
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	var val any
	if err := dec.Decode(&val); err != nil {
		return nil, false
	}
	var extra any
	if dec.Decode(&extra) != io.EOF {
		return nil, false
	}
	obj, ok := val.(map[string]any)
	if !ok || obj == nil {
		return nil, false
	}
	return obj, true
}

func parseQueryPort(query url.Values) (int, bool) {
	raw := query.Get("port")
	if raw == "" {
		return 22, true
	}
	for i := range len(raw) {
		if raw[i] < '0' || raw[i] > '9' {
			return 0, false
		}
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n < 1 || n > 65535 {
		return 0, false
	}
	return n, true
}

func validTargetHostToken(ip string) bool {
	if ip == "" || strings.HasPrefix(ip, "-") || !utf8.ValidString(ip) || engine.ExceedsUTF16Units(ip, 255) {
		return false
	}
	for _, r := range ip {
		if r <= 0x20 || r == 0x7f {
			return false
		}
	}
	return true
}

func invalidRouteField(field, msg string) (*AdapterCall, *engine.WebResponse) {
	res := engine.WebInvalid(field, msg)
	return nil, &res
}

func badRouteInput() (*AdapterCall, *engine.WebResponse) {
	res := engine.WebError(400, "INVALID_FIELD", "请求字段不正确。", nil)
	return nil, &res
}

func matchClipboardRoute(method, escapedPath string, body map[string]any) (*AdapterCall, *engine.WebResponse) {
	purpose, ok := body["purpose"].(string)
	if !ok {
		return badRouteInput()
	}
	switch purpose {
	case "final":
		for k := range body {
			if k != "purpose" && k != "text" {
				return invalidRouteField(k, "这个操作不接受该字段。")
			}
		}
		text, ok := body["text"].(string)
		if !ok {
			return invalidRouteField("text", "请求字段不正确。")
		}
		return &AdapterCall{
			Op:      OpWriteClipboard,
			Method:  method,
			Path:    escapedPath,
			Body:    body,
			Text:    &text,
			Purpose: "final",
			Formats: slices.Clone(engine.FinalClipboardFormats),
		}, nil
	case "bootstrap":
		if _, hasText := body["text"]; hasText {
			return invalidRouteField("text", "引导剪贴板由引擎自填命令，不接受外部文本。")
		}
		for k := range body {
			if k != "purpose" && k != "os" && k != "port" {
				return invalidRouteField(k, "这个操作不接受该字段。")
			}
		}
		osVal, ok := body["os"].(string)
		if !ok || (osVal != "windows" && osVal != "linux") {
			return invalidRouteField("os", "不支持为该系统生成引导复制命令。")
		}
		portNum := 22
		if rawPort, hasPort := body["port"]; hasPort {
			parsedPort, portOK := engine.ParseBodyPort(rawPort)
			if !portOK {
				return invalidRouteField("port", "端口范围 1–65535。")
			}
			portNum = parsedPort
		}
		return &AdapterCall{
			Op:      OpWriteClipboard,
			Method:  method,
			Path:    escapedPath,
			Body:    map[string]any{"purpose": "bootstrap", "os": osVal, "port": portNum},
			Purpose: "bootstrap",
		}, nil
	default:
		return invalidRouteField("purpose", "请求字段不正确。")
	}
}

func matchPairRoute(method, escapedPath string, query url.Values, body map[string]any) (*AdapterCall, *engine.WebResponse, bool) {
	if method == http.MethodGet {
		switch escapedPath {
		case "/api/pair/bootstrap":
			osParam := query.Get("os")
			if !engine.ValidPairOS(osParam) {
				call, errResp := invalidRouteField("os", "不支持的系统类型。")
				return call, errResp, true
			}
			portNum, ok := parseQueryPort(query)
			if !ok {
				call, errResp := invalidRouteField("port", "端口范围 1–65535。")
				return call, errResp, true
			}
			return &AdapterCall{
				Op:     OpGetBootstrap,
				Method: method,
				Path:   escapedPath,
				Body:   map[string]any{"os": osParam, "port": portNum},
			}, nil, true
		case "/api/pair/ready":
			ipParam := query.Get("ip")
			if !validTargetHostToken(ipParam) {
				call, errResp := invalidRouteField("ip", "请输入有效的对方电脑地址。")
				return call, errResp, true
			}
			portNum, ok := parseQueryPort(query)
			if !ok {
				call, errResp := invalidRouteField("port", "端口范围 1–65535。")
				return call, errResp, true
			}
			probeBody := map[string]any{"ip": ipParam, "port": portNum}
			if userParam := strings.TrimSpace(query.Get("user")); userParam != "" {
				probeBody["user"] = userParam
			}
			return &AdapterCall{
				Op:     OpProbeReady,
				Method: method,
				Path:   escapedPath,
				Body:   probeBody,
			}, nil, true
		}
	}
	if method == http.MethodPost {
		switch escapedPath {
		case "/api/pair/link":
			params, errResp := engine.ValidatePairLinkEnvelope(body)
			if errResp != nil {
				return nil, errResp, true
			}
			return &AdapterCall{
				Op:     OpPairLink,
				Method: method,
				Path:   escapedPath,
				Body:   params.CleanBody(),
			}, nil, true
		case "/api/pair/cancel":
			if len(body) > 0 {
				call, errResp := badRouteInput()
				return call, errResp, true
			}
			return &AdapterCall{
				Op:     OpPairCancel,
				Method: method,
				Path:   escapedPath,
				Body:   body,
			}, nil, true
		}
	}
	return nil, nil, false
}

func matchAdapterRoute(method, escapedPath string, query url.Values, body map[string]any) (*AdapterCall, *engine.WebResponse) {
	notFound := func() (*AdapterCall, *engine.WebResponse) {
		res := engine.WebError(404, "NOT_FOUND", "没有这个接口。", nil)
		return nil, &res
	}

	if call, errResp, matched := matchPairRoute(method, escapedPath, query, body); matched {
		return call, errResp
	}

	if method == http.MethodGet {
		switch escapedPath {
		case "/api/hosts":
			return &AdapterCall{Op: OpGetHosts, Method: method, Path: escapedPath, Body: body}, nil
		case "/api/me":
			return &AdapterCall{Op: OpGetIdentity, Method: method, Path: escapedPath, Body: body}, nil
		case "/api/me/key":
			return &AdapterCall{Op: OpGetPublicKey, Method: method, Path: escapedPath, Body: body}, nil
		case "/api/local":
			return &AdapterCall{Op: OpGetLocal, Method: method, Path: escapedPath, Body: body}, nil
		case "/api/backups":
			return &AdapterCall{Op: OpGetBackups, Method: method, Path: escapedPath, Body: body}, nil
		}
	}
	if method == http.MethodPost {
		switch escapedPath {
		case "/api/hosts/quick-check":
			return &AdapterCall{Op: OpQuickCheck, Method: method, Path: escapedPath, Body: body}, nil
		case "/api/me/folder":
			return &AdapterCall{Op: OpOpenFolder, Method: method, Path: escapedPath, Body: body}, nil
		case "/api/clipboard":
			return matchClipboardRoute(method, escapedPath, body)
		case "/api/local/check":
			return &AdapterCall{Op: OpLocalCheck, Method: method, Path: escapedPath, Body: body}, nil
		case "/api/local/system-settings":
			return &AdapterCall{Op: OpOpenSystemSettings, Method: method, Path: escapedPath, Body: body}, nil
		case "/api/local/service":
			return &AdapterCall{Op: OpLocalService, Method: method, Path: escapedPath, Body: body}, nil
		case "/api/local/autostart":
			return &AdapterCall{Op: OpLocalAutostart, Method: method, Path: escapedPath, Body: body}, nil
		case "/api/local/password-login":
			return &AdapterCall{Op: OpLocalPasswordLogin, Method: method, Path: escapedPath, Body: body}, nil
		case "/api/local/peers":
			return &AdapterCall{Op: OpLocalPeers, Method: method, Path: escapedPath, Body: body}, nil
		case "/api/local/port":
			return &AdapterCall{Op: OpLocalPort, Method: method, Path: escapedPath, Body: body}, nil
		case "/api/local/keys":
			return &AdapterCall{Op: OpLocalAddKey, Method: method, Path: escapedPath, Body: body}, nil
		}
		if strings.HasPrefix(escapedPath, "/api/backups/") && strings.HasSuffix(escapedPath, "/restore") {
			id, found, ok := unescapeSingleSegment(strings.TrimSuffix(strings.TrimPrefix(escapedPath, "/api/backups/"), "/restore"))
			if !found {
				return notFound()
			}
			if !ok || id == "." || id == ".." || strings.ContainsAny(id, "/\\\x00\r\n") {
				return badRouteInput()
			}
			return &AdapterCall{
				Op:       OpRestoreBackup,
				Method:   method,
				Path:     escapedPath,
				Body:     body,
				BackupID: id,
			}, nil
		}
	}
	if method == http.MethodDelete && strings.HasPrefix(escapedPath, "/api/local/keys/") {
		fp, found, ok := unescapeSingleSegment(strings.TrimPrefix(escapedPath, "/api/local/keys/"))
		if !found {
			return notFound()
		}
		if !ok || !engine.ValidRevokeFingerprint(fp) {
			return badRouteInput()
		}
		return &AdapterCall{
			Op:          OpLocalRemoveKey,
			Method:      method,
			Path:        escapedPath,
			Body:        body,
			Fingerprint: fp,
		}, nil
	}

	if !strings.HasPrefix(escapedPath, "/api/hosts/") {
		return notFound()
	}
	rest := strings.TrimPrefix(escapedPath, "/api/hosts/")
	slash := strings.IndexByte(rest, '/')
	if slash <= 0 || slash == len(rest)-1 || strings.IndexByte(rest[slash+1:], '/') >= 0 {
		return notFound()
	}
	rawAlias, action := rest[:slash], rest[slash+1:]
	alias, _, aliasOK := unescapeSingleSegment(rawAlias)
	if !aliasOK || !validRouteAlias(alias) {
		return badRouteInput()
	}

	if method == http.MethodGet && action == "fingerprint" {
		return &AdapterCall{Op: OpGetFingerprint, Method: method, Path: escapedPath, Body: body, Alias: alias}, nil
	}
	if method == http.MethodPost {
		switch action {
		case "test":
			return &AdapterCall{Op: OpTestHost, Method: method, Path: escapedPath, Body: body, Alias: alias}, nil
		case "terminal":
			return &AdapterCall{Op: OpOpenTerminal, Method: method, Path: escapedPath, Body: body, Alias: alias}, nil
		}
		if _, errResp := engine.ValidateChangeEnvelope(action, body); errResp != nil {
			return nil, errResp
		}
		return &AdapterCall{
			Op:     OpChangeHost,
			Method: method,
			Path:   escapedPath,
			Body:   body,
			Alias:  alias,
			Action: action,
		}, nil
	}
	return notFound()
}

func unescapeSingleSegment(raw string) (string, bool, bool) {
	if raw == "" || strings.Contains(raw, "/") {
		return "", false, false
	}
	decoded, err := url.PathUnescape(raw)
	if err != nil || decoded == "" || !utf8.ValidString(decoded) {
		return "", true, false
	}
	return decoded, true, true
}

func validRouteAlias(alias string) bool {
	if alias == "" || !utf8.ValidString(alias) || engine.ExceedsUTF16Units(alias, 255) {
		return false
	}
	for i := range len(alias) {
		if alias[i] <= 0x1f || alias[i] == '\\' || alias[i] == '/' {
			return false
		}
	}
	return true
}

func writeWebResponse(w http.ResponseWriter, res engine.WebResponse) {
	setSecurityHeaders(w.Header())
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	status := res.Status
	if status < 100 {
		status = http.StatusOK
	}
	w.WriteHeader(status)
	_, _ = w.Write(res.Body)
}

func validInstanceToken(token string) bool {
	if len(token) != 43 {
		return false
	}
	for i := range len(token) {
		c := token[i]
		if !((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-' || c == '_') {
			return false
		}
	}
	return true
}

func writeOwnerRecordAtomic(recordPath string, rec ownerRecord) error {
	if info, err := os.Lstat(recordPath); err == nil && !info.Mode().IsRegular() {
		return errors.New("实例描述文件不是普通文件。")
	}
	var rnd [8]byte
	_, _ = rand.Read(rnd[:])
	tmp := recordPath + ".tmp-" + hex.EncodeToString(rnd[:])
	defer os.Remove(tmp)

	raw, err := json.Marshal(rec)
	if err != nil {
		return err
	}
	f, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	if _, err := f.Write(raw); err != nil {
		_ = f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	if info, err := os.Lstat(recordPath); err == nil && !info.Mode().IsRegular() {
		return errors.New("实例描述文件不是普通文件。")
	}
	return os.Rename(tmp, recordPath)
}

func removeRegularFile(file string) {
	if info, err := os.Lstat(file); err == nil && info.Mode().IsRegular() {
		_ = os.Remove(file)
	}
}

var probeHTTPClient = &http.Client{
	Timeout: 350 * time.Millisecond,
	Transport: &http.Transport{
		DisableKeepAlives: true,
	},
	CheckRedirect: func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	},
}

func probeExistingInstance(recordPath, trialID string) (string, bool) {
	f, err := openRegularNoFollow(recordPath)
	if err != nil {
		return "", false
	}
	info, statErr := f.Stat()
	if statErr != nil || !info.Mode().IsRegular() || info.Size() > 4096 {
		_ = f.Close()
		return "", false
	}
	raw, readErr := io.ReadAll(io.LimitReader(f, 4097))
	_ = f.Close()
	if readErr != nil || len(raw) > 4096 {
		return "", false
	}
	var rec ownerRecord
	if err := json.Unmarshal(raw, &rec); err != nil {
		return "", false
	}
	if rec.Port < 1 || rec.Port > 65535 || !validInstanceToken(rec.Token) {
		return "", false
	}
	origin := "http://" + net.JoinHostPort(loopbackHost, strconv.Itoa(rec.Port))
	req, err := http.NewRequest(http.MethodPost, origin+"/api/instance", bytes.NewReader([]byte("{}")))
	if err != nil {
		return "", false
	}
	req.Header.Set("X-Token", rec.Token)
	if trialID != "" {
		req.Header.Set("X-Replace-Trial", trialID+"."+strconv.Itoa(rec.PID))
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := probeHTTPClient.Do(req)
	if err != nil {
		return "", false
	}
	defer func() {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		_ = resp.Body.Close()
	}()
	if trialID != "" || resp.StatusCode != http.StatusOK {
		return "", false
	}
	var ack struct {
		Ready bool `json:"ready"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 4096)).Decode(&ack); err != nil || !ack.Ready {
		return "", false
	}
	return fmt.Sprintf("%s/#t=%s", origin, rec.Token), true
}
