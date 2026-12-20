package engine

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func statusFixture(t *testing.T, config string) *HostStatusManager {
	t.Helper()
	p := Paths{Home: t.TempDir(), Data: t.TempDir(), sandbox: true}
	if err := os.Mkdir(p.SSHDir(), 0700); err != nil {
		t.Fatal(err)
	}
	statusWrite(t, p.Config(), config)
	m := NewHostStatusManager(p)
	t.Cleanup(m.Stop)
	return m
}

func statusWrite(t *testing.T, file, text string) {
	t.Helper()
	if err := os.WriteFile(file, []byte(text), 0600); err != nil {
		t.Fatal(err)
	}
}

func statusRows(t *testing.T, m *HostStatusManager) map[string]hostSnapshot {
	t.Helper()
	var payload struct{ Hosts []hostSnapshot }
	res := m.Snapshot()
	if res.Status != 200 || json.Unmarshal(res.Body, &payload) != nil {
		t.Fatal("snapshot failed")
	}
	rows := map[string]hostSnapshot{}
	for _, h := range payload.Hosts {
		rows[h.Alias] = h
	}
	return rows
}

func awaitStatus[T any](t *testing.T, ch <-chan T) T {
	t.Helper()
	select {
	case v := <-ch:
		return v
	case <-time.After(5 * time.Second):
		t.Fatal("status timeout")
		var zero T
		return zero
	}
}

func startChecks(m *HostStatusManager, missing bool) <-chan WebResponse {
	done := make(chan WebResponse, 1)
	go func() { done <- m.Quick(missing) }()
	return done
}

func TestHostStatusProgressJoinAndStop(t *testing.T) {
	var config strings.Builder
	for i := range 10 {
		fmt.Fprintf(&config, "Host node%d\n HostName 127.0.0.1\n", i)
	}
	m := statusFixture(t, config.String())
	started := make(chan string, 32)
	release := make(chan struct{})
	var active, peak, calls atomic.Int32
	m.probe = func(ctx context.Context, h *HostEntry) CheckResult {
		n := active.Add(1)
		defer active.Add(-1)
		if n > peak.Load() {
			peak.Store(n)
		}
		calls.Add(1)
		started <- h.Alias
		select {
		case <-ctx.Done():
		case <-release:
		}
		return CheckResult{Alias: h.Alias, Mode: "tcp", State: "port_open"}
	}
	if len(statusRows(t, m)) != 10 || calls.Load() != 0 {
		t.Fatal("inventory started probes")
	}
	first := startChecks(m, true)
	for range 8 {
		awaitStatus(t, started)
	}
	second := startChecks(m, true)
	release <- struct{}{}
	awaitStatus(t, started)
	for {
		change := m.Changes()
		completed := 0
		for _, h := range statusRows(t, m) {
			if h.Result != nil && !h.Refreshing && h.CheckedAt != "" {
				completed++
			}
		}
		if completed == 1 {
			break
		}
		awaitStatus(t, change)
	}
	m.Stop()
	awaitStatus(t, first)
	awaitStatus(t, second)
	if peak.Load() > 8 || calls.Load() != 9 || active.Load() != 0 {
		t.Fatalf("peak=%d calls=%d active=%d", peak.Load(), calls.Load(), active.Load())
	}
}

func TestHostStatusStopBeforeHostCancellation(t *testing.T) {
	m := NewHostStatusManager(Paths{})
	m.probe = func(context.Context, *HostEntry) CheckResult {
		t.Fatal("quick probe started after manager cancellation")
		return CheckResult{}
	}
	j := &hostJob{done: make(chan struct{})}
	r := &hostRecord{ctx: context.WithoutCancel(m.ctx), quick: j, latest: j}
	m.workers.Add(1)
	m.cancel()
	m.runQuick(r, j)
}

func TestHostStatusLateCompletion(t *testing.T) {
	const cfg = "Host demo\n HostName 127.0.0.1\n Port "
	m := statusFixture(t, cfg+"1")
	started := make(chan int, 2)
	release := make(chan struct{})
	defer func() {
		select {
		case <-release:
		default:
			close(release)
		}
	}()
	m.probe = func(ctx context.Context, h *HostEntry) CheckResult {
		started <- h.Port
		if h.Port == 1 {
			<-release
			return CheckResult{Alias: h.Alias, State: "port_open"}
		}
		return CheckResult{Alias: h.Alias, State: "unreachable"}
	}
	old := startChecks(m, true)
	awaitStatus(t, started)
	statusWrite(t, m.paths.Config(), cfg+"2")
	awaitStatus(t, startChecks(m, true))
	if awaitStatus(t, started) != 2 {
		t.Fatal("new endpoint not checked")
	}
	close(release)
	awaitStatus(t, old)
	if r := statusRows(t, m)["demo"]; r.Result == nil || r.Result.State != "unreachable" || r.Refreshing {
		t.Fatal("old result won")
	}
}

func TestHostStatusTargetedReconciliation(t *testing.T) {
	const a = "# BEGIN WINDOWS-SSH-LINK demo\nHost demo\n HostName 192.0.2.10\n User fixture\nHost *\n# END WINDOWS-SSH-LINK demo\n"
	const b = "Host other\n HostName 192.0.2.11\n IdentityFile ~/separate\n"
	m := statusFixture(t, a+b)
	var calls atomic.Int32
	m.probe = func(ctx context.Context, h *HostEntry) CheckResult {
		calls.Add(1)
		return CheckResult{Alias: h.Alias, State: "unreachable"}
	}
	m.Quick(true)
	original := statusRows(t, m)["other"]
	m.Quick(true)
	if calls.Load() != 2 {
		t.Fatal("warm probes")
	}
	statusWrite(t, m.paths.KnownHosts(), "192.0.2.10 ssh-ed25519 fixture\n")
	m.Quick(true)
	statusWrite(t, m.paths.DefaultKey(), "synthetic-key-one")
	m.Quick(true)
	statusWrite(t, m.paths.DefaultKey(), "synthetic-key-two")
	m.Quick(true)
	if calls.Load() != 5 || statusRows(t, m)["other"].CheckedAt != original.CheckedAt {
		t.Fatal("key or trust invalidated wrong record")
	}
	m.Applied("demo", "", true)
	renamed := strings.ReplaceAll(a, "demo", "renamed")
	statusWrite(t, m.paths.Config(), renamed+b)
	m.Applied("demo", "renamed", false)
	m.Quick(true)
	r := statusRows(t, m)["renamed"]
	if calls.Load() != 5 || r.Result == nil || r.Result.State != "ok" || r.Result.Alias != "renamed" {
		t.Fatal("verified result lost after rename")
	}
	statusWrite(t, m.paths.Config(), b)
	if len(statusRows(t, m)) != 1 {
		t.Fatal("removed record retained")
	}
	statusWrite(t, m.paths.Config(), renamed+b)
	m.Applied("", "", false)
	if statusRows(t, m)["renamed"].Result != nil {
		t.Fatal("restored stale result")
	}
	m.Quick(true)
	statusWrite(t, m.paths.Config(), "Host renamed\n HostName 192.0.2.10\n User fixture\n"+b)
	m.Quick(true)
	statusWrite(t, m.paths.Config(), renamed+b)
	m.Quick(true)
	if calls.Load() != 8 || statusRows(t, m)["other"].Version != original.Version {
		t.Fatal("restore or adoption did not isolate changes")
	}
}

func TestHostStatusFullSupersedesLateQuick(t *testing.T) {
	m := statusFixture(t, "Host demo\n HostName 127.0.0.1\n Port 1\n User sel_nonexistent_probe_user\n")
	started := make(chan struct{})
	release := make(chan struct{})
	m.probe = func(ctx context.Context, h *HostEntry) CheckResult {
		close(started)
		select {
		case <-release:
		case <-ctx.Done():
		}
		return CheckResult{Alias: h.Alias, Mode: "tcp", State: "port_open"}
	}
	quick := startChecks(m, true)
	awaitStatus(t, started)
	if m.Full("demo").Status != 200 {
		t.Fatal("full test missing")
	}
	before := statusRows(t, m)["demo"]
	if !before.Refreshing || before.Testing || before.Report == nil || before.Report.Success || before.Result == nil {
		t.Fatal("full completion cleared active quick check or lost failure")
	}
	close(release)
	awaitStatus(t, quick)
	after := statusRows(t, m)["demo"]
	if after.Refreshing || after.Report == nil || after.Result == nil || *after.Result != *before.Result || after.CheckedAt != before.CheckedAt {
		t.Fatal("old quick success displaced full failure")
	}
}
