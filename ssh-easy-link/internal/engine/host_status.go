package engine

import (
	"context"
	"crypto/sha256"
	"strings"
	"sync"
	"time"
)

type hostSnapshot struct {
	PublicHost
	Version    uint64        `json:"version"`
	Result     *CheckResult  `json:"result,omitempty"`
	CheckedAt  string        `json:"checkedAt,omitempty"`
	Refreshing bool          `json:"refreshing"`
	Testing    bool          `json:"testing"`
	Report     *statusReport `json:"report,omitempty"`
}

type statusReport struct {
	Time    string
	Success bool
	Rows    []Row
}

type hostJob struct {
	done     chan struct{}
	result   CheckResult
	response WebResponse
}

type hostRecord struct {
	hostSnapshot
	target              HostEntry
	identity            [sha256.Size]byte
	quick, full, latest *hostJob
	cancel              context.CancelFunc
	ctx                 context.Context
}

type HostStatusManager struct {
	paths          Paths
	ctx            context.Context
	cancel         context.CancelFunc
	slots          chan struct{}
	probe          func(context.Context, *HostEntry) CheckResult
	mu             sync.Mutex
	records        map[string]*hostRecord
	ordered        []*hostRecord
	revision, scan uint64
	changed        chan struct{}
	workers        sync.WaitGroup
}

func NewHostStatusManager(p Paths) *HostStatusManager {
	ctx, cancel := context.WithCancel(context.Background())
	return &HostStatusManager{
		paths: p, ctx: ctx, cancel: cancel,
		slots:   make(chan struct{}, 8),
		records: make(map[string]*hostRecord),
		changed: make(chan struct{}),
		probe:   New(p).quickCheckContext,
	}
}

func (m *HostStatusManager) Stop() {
	m.mu.Lock()
	m.cancel()
	m.mu.Unlock()
	m.workers.Wait()
}

func (m *HostStatusManager) Changes() <-chan struct{} {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.changed
}

func (m *HostStatusManager) publish() {
	m.revision++
	close(m.changed)
	m.changed = make(chan struct{})
}

type inventoryChange struct {
	alias, rename string
	verified      bool
}

// Read files outside the state lock. A later completed scan supersedes an older read.
func (m *HostStatusManager) reconcile(change inventoryChange) error {
	for {
		m.mu.Lock()
		scan := m.scan
		m.mu.Unlock()
		hosts, err := readInventory(m.paths)
		if err != nil {
			return err
		}
		m.mu.Lock()
		if scan != m.scan {
			m.mu.Unlock()
			continue
		}
		defer m.mu.Unlock()
		if m.ctx.Err() != nil {
			return m.ctx.Err()
		}
		next := make(map[string]*hostRecord, len(hosts))
		ordered := make([]*hostRecord, 0, len(hosts))
		dirty := len(hosts) != len(m.records)
		for _, h := range hosts {
			alias := h.target.Alias
			prior := m.records[alias]
			if prior == nil || prior.identity != h.identity || (alias == change.alias && change.verified) {
				dirty = true
				h.Version = m.revision + 1
				h.ctx, h.cancel = context.WithCancel(m.ctx)
				if prior != nil && !change.verified {
					h.LastTest = nil
				}
				if alias == change.rename {
					if old := m.records[change.alias]; old != nil && old.identity == h.identity && old.Result != nil {
						result := *old.Result
						result.Alias = alias
						h.Result = &result
						h.Report = old.Report
						h.CheckedAt = old.CheckedAt
					}
				}
				if alias == change.alias && change.verified && h.Managed {
					h.Result = &CheckResult{Alias: alias, Mode: "pubkey", State: "ok"}
					h.CheckedAt = time.Now().UTC().Format(time.RFC3339Nano)
				}
				prior = h
			}
			next[alias] = prior
			ordered = append(ordered, prior)
		}
		for alias, r := range m.records {
			if next[alias] != r {
				r.cancel()
			}
		}
		m.records = next
		m.ordered = ordered
		if dirty {
			m.scan++
			m.publish()
		}
		return nil
	}
}

func (m *HostStatusManager) Applied(alias, rename string, verified bool) {
	_ = m.reconcile(inventoryChange{alias, rename, verified})
}

func (m *HostStatusManager) Snapshot() WebResponse {
	if err := m.reconcile(inventoryChange{}); err != nil {
		return webUsageOrInternal(err)
	}
	m.mu.Lock()
	hosts := make([]hostSnapshot, 0, len(m.ordered))
	for _, r := range m.ordered {
		s := r.hostSnapshot
		s.Refreshing = r.quick != nil
		s.Testing = r.full != nil
		hosts = append(hosts, s)
	}
	rev := m.revision
	m.mu.Unlock()
	return WebJSON(200, struct {
		Hosts    []hostSnapshot `json:"hosts"`
		Revision uint64         `json:"revision"`
	}{hosts, rev})
}

func (m *HostStatusManager) Quick(missing bool) WebResponse {
	if err := m.reconcile(inventoryChange{}); err != nil {
		return webUsageOrInternal(err)
	}
	m.mu.Lock()
	jobs := make([]*hostJob, 0, len(m.ordered))
	started := false
	for _, r := range m.ordered {
		if r.ctx.Err() != nil || missing && (r.Result != nil || r.full != nil) {
			continue
		}
		if r.quick == nil {
			j := &hostJob{done: make(chan struct{})}
			r.quick, r.latest = j, j
			started = true
			m.workers.Add(1)
			go m.runQuick(r, j)
		}
		jobs = append(jobs, r.quick)
	}
	if started {
		m.publish()
	}
	m.mu.Unlock()
	results := make([]CheckResult, 0, len(jobs))
	for _, j := range jobs {
		<-j.done
		if j.result.Alias != "" {
			results = append(results, j.result)
		}
	}
	return WebJSON(200, struct {
		Results []CheckResult `json:"results"`
	}{results})
}

func (m *HostStatusManager) runQuick(r *hostRecord, j *hostJob) {
	defer m.workers.Done()
	defer close(j.done)
	select {
	case m.slots <- struct{}{}:
		if m.ctx.Err() == nil && r.ctx.Err() == nil {
			j.result = m.probe(r.ctx, &r.target)
		}
		<-m.slots
	case <-r.ctx.Done():
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if r.ctx.Err() != nil || r.quick != j {
		return
	}
	r.quick = nil
	if r.latest == j || r.Result == nil && r.full != nil {
		if !r.Managed && r.Result != nil && r.Result.State == "hostkey_changed" {
			m.publish()
			return
		}
		r.Result = &j.result
		r.CheckedAt = time.Now().UTC().Format(time.RFC3339Nano)
	}
	m.publish()
}

func (m *HostStatusManager) Full(alias string) WebResponse {
	if invalid := validateRouteAlias(alias); invalid != nil {
		return *invalid
	}
	if err := m.reconcile(inventoryChange{}); err != nil {
		return webUsageOrInternal(err)
	}
	m.mu.Lock()
	for _, r := range m.ordered {
		if !strings.EqualFold(alias, r.Alias) || r.ctx.Err() != nil {
			continue
		}
		if r.full == nil {
			j := &hostJob{done: make(chan struct{})}
			r.full, r.latest = j, j
			m.workers.Add(1)
			go m.runFull(r, j)
			m.publish()
		}
		j := r.full
		m.mu.Unlock()
		<-j.done
		return j.response
	}
	m.mu.Unlock()
	return WebError(404, "NO_SUCH_HOST", "没有这个别名："+alias+"。", nil)
}

func (m *HostStatusManager) runFull(r *hostRecord, j *hostJob) {
	defer m.workers.Done()
	defer close(j.done)
	e := New(m.paths)
	e.testContext = r.ctx
	opts, err := ParseOptions([]string{"connect", "test", "--alias", r.Alias, "--json"})
	if err != nil {
		j.response = webUsageOrInternal(err)
	} else {
		execute(e, opts)
		j.response = webReportResponse([]byte(Encode(e.Report)))
	}
	scanErr := m.reconcile(inventoryChange{})
	m.mu.Lock()
	persist := false
	defer func() {
		m.mu.Unlock()
		if persist {
			recordLastTest(m.paths, r.Alias, e.Report)
		}
	}()
	if r.ctx.Err() != nil || r.full != j {
		j.response = WebError(409, "BUSY", "配置已更改，请重新测试。", nil)
		return
	}
	r.full = nil
	defer m.publish()
	if scanErr != nil {
		j.response = webUsageOrInternal(scanErr)
		return
	}
	if j.response.Status != 200 {
		return
	}
	r.Report = &statusReport{Time: e.Report.Time, Success: e.Report.Success(), Rows: e.Report.Rows}
	r.LastTest = &LastTest{Time: e.Report.Time, Success: e.Report.Success()}
	state := "ok"
	if f := e.Report.FirstFail(); f != nil {
		r.LastTest.FirstFail = &FirstFail{Stage: f.Stage, Detail: f.Detail}
		switch f.Stage {
		case "TCP":
			state = "unreachable"
		case "主机校验":
			state = "hostkey_changed"
		case "公钥认证":
			state = "auth_failed"
		default:
			state = "idle"
		}
	}
	if r.latest == j {
		mode := "pubkey"
		if !r.Managed {
			mode = "tcp"
			if state == "ok" || state == "auth_failed" {
				state = "port_open"
			}
		}
		r.Result = &CheckResult{r.Alias, mode, state, why[state]}
		r.CheckedAt = time.Now().UTC().Format(time.RFC3339Nano)
	}
	persist = true
}
