package engine

import (
	"path/filepath"
	"runtime"
	"strings"
)

var shellLabels = map[string]string{
	"auto": "自动选择", "pwsh": "PowerShell 7", "powershell": "Windows PowerShell",
	"gitbash": "Git Bash", "cmd": "CMD",
}

func shellFile(p Paths) string { return filepath.Join(p.Data, "terminal-shell.txt") }

func shellPreference(p Paths) string {
	data, err := readBoundedRegularFile(shellFile(p), 64)
	if err == nil {
		if name := strings.TrimSpace(string(data)); shellLabels[name] != "" {
			return name
		}
	}
	return "auto"
}

func WebTerminalPreference(body map[string]any) WebResponse {
	p := CurrentPaths()
	if body == nil {
		return WebJSON(200, map[string]any{"shell": shellPreference(p), "supported": runtime.GOOS == "windows"})
	}
	name, _ := body["shell"].(string)
	apply, valid := body["apply"].(bool)
	if shellLabels[name] == "" || (len(body) != 1 && (len(body) != 2 || !valid)) {
		return WebInvalid("shell", "请选择列表中的命令环境。")
	}
	if !apply {
		return WebJSON(200, map[string]any{"shell": name, "state": "PLAN", "executed": false})
	}
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	release, err := tryAcquireMutex(p.MutationMutex())
	if err != nil || release == nil {
		return WebError(409, "BUSY", "设置正在更新，请稍后重试。", nil)
	}
	defer release()
	if shellPreference(p) != name {
		snap, err := newSnapshot(p, "terminal-shell", "修改本机默认终端")
		if err != nil || snap.track(shellFile(p)) != nil || atomicWrite(shellFile(p), name+"\n") != nil {
			return WebError(500, "INTERNAL", "无法保存默认命令环境，请检查本机数据目录。", nil)
		}
	}
	return WebJSON(200, map[string]any{"shell": name, "executed": true})
}
