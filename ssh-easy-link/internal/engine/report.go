// Package engine is the shared core of both entry points (CLI and local web page): the SchemaVersion=2
// report, ~/.ssh editing, backups, the C# v2.1 actions and the 3.0 management actions.
package engine

import (
	"bytes"
	"cmp"
	"encoding/json"
	"fmt"
	"os"
	"os/user"
	"time"
)

const (
	Version = "3.0.0"
	Product = "ssh-easy-link"
)

// UsageError is a refusal the caller can act on. Code is the stable machine-readable reason (the web layer maps it
// to 4xx; the CLI puts it into Meta.code): INVALID_FIELD, NO_SUCH_HOST, NOT_MANAGED, BUSY, NEEDS_ADMIN …
type UsageError struct {
	Message string
	Code    string
	Remedy  string
	Field   string
}

func (e *UsageError) Error() string { return e.Message }

// usage builds an INVALID_FIELD UsageError; chain withCode / withField / withRemedy for the rest.
func usage(message string) *UsageError                     { return &UsageError{Message: message, Code: "INVALID_FIELD"} }
func (e *UsageError) withCode(code string) *UsageError     { e.Code = code; return e }
func (e *UsageError) withField(field string) *UsageError   { e.Field = field; return e }
func (e *UsageError) withRemedy(remedy string) *UsageError { e.Remedy = remedy; return e }

// fail is a plain operation error whose message is shown to the user as-is.
func fail(format string, args ...any) error { return fmt.Errorf(format, args...) }

const NeedAdminMessage = "需要管理员权限：请在这台电脑的管理员终端执行相同命令；不会自动跨账号提权。"

// isoLocal is local ISO-8601 time with offset, e.g. 2026-12-09T14:01:02+08:00 (what the C# version and the web mock show).
func isoLocal(t time.Time, milliseconds bool) string {
	if milliseconds {
		return t.Format("2006-01-02T15:04:05.000-07:00")
	}
	return t.Format("2006-01-02T15:04:05-07:00")
}

func machineName() string {
	name, _ := os.Hostname()
	return cmp.Or(os.Getenv("COMPUTERNAME"), name)
}

// userName is the environment USERNAME, else the account of this process token (JS: os.userInfo().username), so a
// caller with a trimmed environment still gets a name.
func userName() string {
	if name := os.Getenv("USERNAME"); name != "" {
		return name
	}
	if u, err := user.Current(); err == nil {
		return lastSegment(u.Username)
	}
	return ""
}

func qualifiedUser() string {
	if domain := os.Getenv("USERDOMAIN"); domain != "" {
		return domain + `\` + userName()
	}
	return userName()
}

// Row is one line of a report. Remedy is omitted from JSON when absent.
type Row struct {
	Stage  string  `json:"Stage"`
	State  string  `json:"State"`
	Detail string  `json:"Detail"`
	Remedy *string `json:"Remedy,omitempty"`
}

// Meta keeps insertion order so the JSON reads the same way the JS version wrote it.
type Meta struct {
	keys   []string
	values map[string]any
}

func (m *Meta) Set(key string, value any) {
	if m.values == nil {
		m.values = map[string]any{}
	}
	if _, ok := m.values[key]; !ok {
		m.keys = append(m.keys, key)
	}
	m.values[key] = value
}

func (m *Meta) String(key string) string {
	s, _ := m.values[key].(string)
	return s
}

func (m Meta) MarshalJSON() ([]byte, error) {
	var b bytes.Buffer
	b.WriteByte('{')
	for i, k := range m.keys {
		if i > 0 {
			b.WriteByte(',')
		}
		key, _ := marshal(k)
		value, err := marshal(m.values[k])
		if err != nil {
			return nil, err
		}
		b.Write(key)
		b.WriteByte(':')
		b.Write(value)
	}
	b.WriteByte('}')
	return b.Bytes(), nil
}

// Report is the SchemaVersion=2 report shared by every action, the CLI --json output and the web API.
type Report struct {
	Role, Action, Machine, User, Time string
	Executed                          bool
	Backup                            string
	Rows                              []Row
	Meta                              Meta
}

func NewReport() *Report {
	return &Report{Machine: machineName(), User: qualifiedUser(), Time: isoLocal(time.Now(), true), Rows: []Row{}}
}

func (r *Report) Success() bool { return r.FirstFail() == nil }

// Add appends a row; remedy "" means none.
func (r *Report) Add(stage, state, detail, remedy string) {
	row := Row{Stage: stage, State: state, Detail: detail}
	if remedy != "" {
		row.Remedy = &remedy
	}
	r.Rows = append(r.Rows, row)
}

func (r *Report) Plan(steps []string) {
	for _, step := range steps {
		r.Add("变更计划", "PLAN", step, "")
	}
}

func (r *Report) FirstFail() *Row            { return r.find("", "FAIL") }
func (r *Report) hasState(state string) bool { return r.find("", state) != nil }

func (r *Report) find(stage, state string) *Row {
	for i := range r.Rows {
		if (stage == "" || r.Rows[i].Stage == stage) && (state == "" || r.Rows[i].State == state) {
			return &r.Rows[i]
		}
	}
	return nil
}

func (r *Report) ExitCode() int {
	switch {
	case !r.Success():
		return 1
	case r.hasState("PLAN"):
		return 2
	}
	return 0
}

func (r *Report) MarshalJSON() ([]byte, error) {
	type wire struct {
		SchemaVersion int    `json:"SchemaVersion"`
		Version       string `json:"Version"`
		Role          string `json:"Role"`
		Action        string `json:"Action"`
		Machine       string `json:"Machine"`
		User          string `json:"User"`
		Time          string `json:"Time"`
		Executed      bool   `json:"Executed"`
		Success       bool   `json:"Success"`
		Backup        string `json:"Backup,omitempty"`
		Rows          []Row  `json:"Rows"`
		Meta          Meta   `json:"Meta"`
	}
	return marshal(wire{2, Version, r.Role, r.Action, r.Machine, r.User, r.Time, r.Executed, r.Success(), r.Backup, r.Rows, r.Meta})
}

// Marshal is JSON.stringify: no HTML escaping, no trailing newline.
func Marshal(v any) ([]byte, error) {
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return nil, err
	}
	return bytes.TrimRight(b.Bytes(), "\n"), nil
}

func marshal(v any) ([]byte, error) { return Marshal(v) }

// Encode is JSON.stringify(value, null, 2).
func Encode(v any) string {
	raw, err := marshal(v)
	if err != nil {
		return fmt.Sprintf(`{"error":%q}`, err.Error())
	}
	var b bytes.Buffer
	if err := json.Indent(&b, raw, "", "  "); err != nil {
		return string(raw)
	}
	return b.String()
}
