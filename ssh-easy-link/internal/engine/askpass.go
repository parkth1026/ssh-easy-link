package engine

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	AskpassURLEnv   = "SSH_EASY_LINK_ASKPASS_URL"
	AskpassTokenEnv = "SSH_EASY_LINK_ASKPASS_TOKEN"
	AskpassAuditEnv = "SSH_EASY_LINK_ASKPASS_AUDIT"
)

func isHostKeyPrompt(prompt string) bool {
	lower := strings.ToLower(prompt)
	return strings.Contains(lower, "yes/no") ||
		strings.Contains(lower, "fingerprint") ||
		strings.Contains(lower, "authenticity of host")
}

func RunAskpassHelper(askpassURL, token string, args []string, out io.Writer) int {
	if auditFile := os.Getenv(AskpassAuditEnv); auditFile != "" {
		_ = appendLineFile(auditFile, []byte("{\"invoked\":true}\n"))
	}
	if out == nil || askpassURL == "" || token == "" {
		return 1
	}
	if isHostKeyPrompt(strings.Join(args, " ")) {
		return 1
	}
	parsed, err := url.Parse(askpassURL)
	if err != nil || parsed.Scheme != "http" || parsed.Hostname() != "127.0.0.1" {
		return 1
	}

	client := &http.Client{
		Timeout: 2 * time.Second,
		Transport: &http.Transport{
			DisableKeepAlives: true,
		},
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	req, err := http.NewRequest(http.MethodPost, askpassURL, nil)
	if err != nil {
		return 1
	}
	req.Header.Set("X-Askpass-Token", token)
	resp, err := client.Do(req)
	if err != nil {
		return 1
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		return 1
	}

	var fixed [4097]byte
	defer clear(fixed[:])
	n := 0
	for n < 4096 {
		readN, readErr := resp.Body.Read(fixed[n:4096])
		n += readN
		if readErr != nil {
			if errors.Is(readErr, io.EOF) {
				break
			}
			return 1
		}
	}
	fixed[n] = '\n'
	outBuf := fixed[:n+1]

	if _, err := out.Write(outBuf); err != nil {
		return 1
	}
	return 0
}

type askpassServer struct {
	url       string
	token     string
	ln        net.Listener
	srv       *http.Server
	mu        sync.Mutex
	secret    []byte
	served    atomic.Bool
	closeOnce sync.Once
}

func startAskpassServer(password string) (*askpassServer, error) {
	if password == "" {
		return nil, errors.New("密码不能为空。")
	}
	var rnd [32]byte
	if _, err := rand.Read(rnd[:]); err != nil {
		return nil, err
	}
	token := hex.EncodeToString(rnd[:])
	clear(rnd[:])

	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}

	secretCopy := []byte(password)
	a := &askpassServer{
		url:    "http://" + ln.Addr().String() + "/secret",
		token:  token,
		ln:     ln,
		secret: secretCopy,
	}
	a.srv = &http.Server{
		Handler:           http.HandlerFunc(a.handleHTTP),
		ReadHeaderTimeout: 2 * time.Second,
		IdleTimeout:       2 * time.Second,
	}
	go func() {
		_ = a.srv.Serve(ln)
	}()
	return a, nil
}

func (a *askpassServer) URL() string   { return a.url }
func (a *askpassServer) Token() string { return a.token }
func (a *askpassServer) Served() bool  { return a.served.Load() }

func (a *askpassServer) handleHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if r.Method != http.MethodPost || r.URL.Path != "/secret" {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	supplied := r.Header.Get("X-Askpass-Token")
	if len(supplied) != len(a.token) || subtle.ConstantTimeCompare([]byte(supplied), []byte(a.token)) != 1 {
		w.WriteHeader(http.StatusForbidden)
		return
	}
	if !a.served.CompareAndSwap(false, true) {
		w.WriteHeader(http.StatusForbidden)
		return
	}
	a.mu.Lock()
	buf := make([]byte, len(a.secret))
	copy(buf, a.secret)
	clear(a.secret)
	a.mu.Unlock()
	defer clear(buf)

	w.Header().Set("Content-Type", "application/octet-stream")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(buf)
}

func (a *askpassServer) Close() {
	a.closeOnce.Do(func() {
		a.mu.Lock()
		clear(a.secret)
		a.mu.Unlock()
		if a.srv != nil {
			_ = a.srv.Close()
		}
		if a.ln != nil {
			_ = a.ln.Close()
		}
	})
}
