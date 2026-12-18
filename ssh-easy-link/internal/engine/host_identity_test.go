package engine

import (
	"context"
	"path/filepath"
	"testing"
)

const trustConfig = `Host * !demo
 HostKeyAlias excluded
Host d?m*
 HostKeyAlias = "fixture-pin"
# BEGIN WINDOWS-SSH-LINK demo
Host demo
 HostName 192.0.2.10
 Port 2222
 User fixture
 HostKeyAlias later
Host *
# END WINDOWS-SSH-LINK demo
Host other
 HostName 192.0.2.11
`

func TestHostStatusTrustLookup(t *testing.T) {
	const hosts = "Host demo\n HostName 192.0.2.10\n Port 2222\nHost other\n HostName 192.0.2.11\n"
	const fallback = "[192.0.2.10]:2222"
	const dynamic = "Match originalhost demo exec \"false\"\n HostKeyAlias possible\n"
	const pinned = "Host d*\n HostKeyAlias later\n"
	for _, tc := range []struct{ name, config, id, ignored string }{
		{"alias", trustConfig, "fixture-pin", "[192.0.2.10]:2222"},
		{"hashed", trustConfig, "|1|AAAAAAAAAAAAAAAAAAAAAAAAAAA=|Np/YwFFKteIyHONUAOGiW8zE8i8=", "later"},
		{"default", hosts, fallback, "fixture-pin"},
		{"unmatched", "Match originalhost absent\n HostKeyAlias unused\n" + hosts, fallback, "unused"},
		{"excluded", "Match originalhost d*,!demo\n HostKeyAlias unused\n" + hosts, fallback, "unused"},
		{"negated", "Match !originalhost demo\n HostKeyAlias unused\n" + hosts, fallback, "noise"},
		{"include before", "Include pins\n" + pinned + hosts, "fixture-pin", "later"},
		{"include after", pinned + "Include pins\n" + hosts, "later", "fixture-pin"},
		{"inactive include", "Host absent\n Include pins\n" + hosts, fallback, "fixture-pin"},
		{"repeated include", "Host absent\n Include pins\nHost *\n Include pins\n" + pinned + hosts, "fixture-pin", "later"},
		{"possible", dynamic + hosts, "possible", "noise"},
		{"possible fallback", dynamic + hosts, fallback, "noise"},
		{"definite after possible", dynamic + pinned + hosts, "later", fallback},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := statusFixture(t, tc.config)
			statusWrite(t, filepath.Join(m.paths.SSHDir(), "pins"), "Host d*\n HostKeyAlias fixture-pin\n")
			m.probe = func(_ context.Context, h *HostEntry) CheckResult { return CheckResult{Alias: h.Alias, State: "ok"} }
			write := func(value, noise string) {
				statusWrite(t, m.paths.KnownHosts(), tc.id+" ssh-ed25519 "+value+"\n"+tc.ignored+" ssh-ed25519 "+noise+"\n")
			}
			write("old", "one")
			m.Quick(true)
			before := statusRows(t, m)
			write("old", "two")
			if h := statusRows(t, m)["demo"]; h.Version != before["demo"].Version || h.Result == nil {
				t.Fatal("unrelated entry invalidated demo")
			}
			write("new", "two")
			after := statusRows(t, m)
			if h := after["demo"]; h.Version == before["demo"].Version || h.Result != nil || h.CheckedAt != "" {
				t.Fatal("trust replacement retained previous success")
			}
			if h := after["other"]; h.Version != before["other"].Version || h.CheckedAt != before["other"].CheckedAt || h.Result == nil {
				t.Fatal("unrelated host invalidated")
			}
		})
	}
}

func TestHostStatusTrustLateSuccess(t *testing.T) {
	m := statusFixture(t, trustConfig)
	started, release := make(chan struct{}), make(chan struct{})
	defer func() {
		select {
		case <-release:
		default:
			close(release)
		}
	}()
	m.probe = func(_ context.Context, h *HostEntry) CheckResult {
		if h.Alias == "demo" {
			select {
			case <-started:
				return CheckResult{Alias: h.Alias, State: "hostkey_changed"}
			default:
				close(started)
			}
			<-release
		}
		return CheckResult{Alias: h.Alias, State: "ok"}
	}
	old := startChecks(m, true)
	awaitStatus(t, started)
	statusWrite(t, m.paths.KnownHosts(), "fixture-pin ssh-ed25519 changed\n")
	if h := statusRows(t, m)["demo"]; h.Refreshing {
		t.Fatal("old job still active for replacement trust")
	}
	m.Quick(true)
	close(release)
	awaitStatus(t, old)
	if h := statusRows(t, m)["demo"]; h.Result == nil || h.Result.State != "hostkey_changed" {
		t.Fatal("late success replaced trust failure")
	}
}
