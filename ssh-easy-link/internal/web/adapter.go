package web

import "ssh-easy-link/internal/engine"

type AdapterOp string

const (
	OpGetHosts       AdapterOp = "getHosts"
	OpQuickCheck     AdapterOp = "quickCheck"
	OpGetIdentity    AdapterOp = "getIdentity"
	OpGetPublicKey   AdapterOp = "getPublicKey"
	OpTestHost       AdapterOp = "testHost"
	OpGetFingerprint AdapterOp = "getFingerprint"
	OpOpenTerminal   AdapterOp = "openTerminal"
	OpOpenFolder     AdapterOp = "openSshFolder"
	OpWriteClipboard AdapterOp = "writeClipboard"
	OpChangeHost     AdapterOp = "changeHost"
)

type AdapterCall struct {
	Op      AdapterOp      `json:"op"`
	Method  string         `json:"method"`
	Path    string         `json:"path"`
	Body    map[string]any `json:"body"`
	Alias   string         `json:"alias,omitempty"`
	Action  string         `json:"action,omitempty"`
	Text    *string        `json:"text,omitempty"`
	Purpose string         `json:"purpose,omitempty"`
	Formats []string       `json:"formats,omitempty"`
}

type Adapter interface {
	Dispatch(call AdapterCall) engine.WebResponse
}

type engineAdapter struct{}

func (engineAdapter) Dispatch(call AdapterCall) engine.WebResponse {
	switch call.Op {
	case OpGetHosts:
		return engine.WebGetHosts()
	case OpQuickCheck:
		return engine.WebQuickCheck()
	case OpTestHost:
		return engine.WebTestHost(call.Alias)
	case OpChangeHost:
		return engine.WebChangeHost(call.Alias, call.Action, call.Body)
	case OpGetFingerprint:
		return engine.WebGetFingerprint(call.Alias)
	case OpOpenTerminal:
		return engine.WebOpenTerminal(call.Alias)
	case OpWriteClipboard:
		text := ""
		if call.Text != nil {
			text = *call.Text
		}
		ack := engine.WriteFinalClipboard(text, call.Purpose, call.Formats)
		return engine.WebJSON(200, ack)
	case OpGetIdentity:
		return engine.WebGetIdentity()
	case OpGetPublicKey:
		return engine.WebGetPublicKey()
	case OpOpenFolder:
		return engine.WebOpenSSHFolder()
	default:
		return engine.WebError(404, "NOT_FOUND", "没有这个接口。", nil)
	}
}
