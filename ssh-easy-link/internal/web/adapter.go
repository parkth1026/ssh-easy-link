package web

import (
	"context"

	"ssh-easy-link/internal/engine"
)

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
	OpGetBootstrap   AdapterOp = "getBootstrap"
	OpProbeReady     AdapterOp = "probeReady"
	OpPairLink       AdapterOp = "pairLink"
	OpPairCancel     AdapterOp = "pairCancel"
	OpGetLocal           AdapterOp = "getLocal"
	OpLocalCheck         AdapterOp = "localCheck"
	OpOpenSystemSettings AdapterOp = "openSystemSettings"
	OpLocalService       AdapterOp = "localService"
	OpLocalAutostart     AdapterOp = "localAutostart"
	OpLocalPasswordLogin AdapterOp = "localPasswordLogin"
	OpLocalPeers         AdapterOp = "localPeers"
	OpLocalPort          AdapterOp = "localPort"
	OpLocalAddKey        AdapterOp = "localAddKey"
	OpLocalRemoveKey     AdapterOp = "localRemoveKey"
	OpGetBackups         AdapterOp = "getBackups"
	OpRestoreBackup      AdapterOp = "restoreBackup"
)

type AdapterCall struct {
	Context context.Context `json:"-"`
	Op      AdapterOp       `json:"op"`
	Method  string          `json:"method"`
	Path    string          `json:"path"`
	Body    map[string]any  `json:"body"`
	Alias   string          `json:"alias,omitempty"`
	Action  string          `json:"action,omitempty"`
	Fingerprint string          `json:"fingerprint,omitempty"`
	BackupID    string          `json:"backupId,omitempty"`
	Text    *string         `json:"text,omitempty"`
	Purpose string          `json:"purpose,omitempty"`
	Formats []string        `json:"formats,omitempty"`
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
		if call.Purpose == "bootstrap" {
			osVal, _ := call.Body["os"].(string)
			portNum := 22
			if p, ok := engine.ParseBodyPort(call.Body["port"]); ok {
				portNum = p
			}
			stepVal, _ := call.Body["step"].(string)
			ack, errResp := engine.WriteBootstrapClipboard(osVal, portNum, stepVal)
			if errResp != nil {
				return *errResp
			}
			return engine.WebJSON(200, ack)
		}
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
	case OpGetBootstrap:
		osVal, _ := call.Body["os"].(string)
		portNum := 22
		if p, ok := engine.ParseBodyPort(call.Body["port"]); ok {
			portNum = p
		}
		return engine.WebGetBootstrap(osVal, portNum)
	case OpProbeReady:
		ipVal, _ := call.Body["ip"].(string)
		userVal, _ := call.Body["user"].(string)
		portNum := 22
		if p, ok := engine.ParseBodyPort(call.Body["port"]); ok {
			portNum = p
		}
		return engine.WebProbeReady(call.Context, ipVal, portNum, userVal)
	case OpPairLink:
		return engine.WebPairLink(call.Body)
	case OpPairCancel:
		return engine.WebPairCancel()
	case OpGetLocal:
		return engine.WebGetLocal()
	case OpLocalCheck:
		return engine.WebLocalCheck()
	case OpOpenSystemSettings:
		return engine.WebOpenSystemSettings()
	case OpLocalService:
		return engine.WebLocalService(call.Context, call.Body)
	case OpLocalAutostart:
		return engine.WebLocalAutostart(call.Context, call.Body)
	case OpLocalPasswordLogin:
		return engine.WebLocalPasswordLogin(call.Context, call.Body)
	case OpLocalPeers:
		return engine.WebLocalPeers(call.Context, call.Body)
	case OpLocalPort:
		return engine.WebLocalPort(call.Context, call.Body)
	case OpLocalAddKey:
		return engine.WebLocalAddKey(call.Context, call.Body)
	case OpLocalRemoveKey:
		return engine.WebLocalRemoveKey(call.Context, call.Fingerprint, call.Body)
	case OpGetBackups:
		return engine.WebGetBackups()
	case OpRestoreBackup:
		return engine.WebRestoreBackup(call.Context, call.BackupID, call.Body)
	default:
		return engine.WebError(404, "NOT_FOUND", "没有这个接口。", nil)
	}
}

