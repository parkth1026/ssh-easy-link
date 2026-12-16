package engine

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unicode/utf16"
	"unicode/utf8"
)

const (
	InternalClipboardFinal   = "--internal-clipboard-final"
	cfUnicodeText            = 13
	ghnd                     = 0x0042
	maxClipboardTextBytes    = 256 * 1024
	maxClipboardRequestBytes = maxClipboardTextBytes*6 + 1024
	clipboardFailMessage     = "无法写入剪贴板，请选中文本手动复制。"
	clipboardBusyMessage     = "剪贴板被其他程序占用。"
	clipboardBusyFallback    = "剪贴板被其他程序占用，请手动复制下面命令。"
	clipboardExitBusy        = 3
)

var FinalClipboardFormats = []string{
	"CanIncludeInClipboardHistory",
	"CanUploadToCloudClipboard",
	"ExcludeClipboardContentFromMonitorProcessing",
}

var BootstrapClipboardFormats = []string{
	"CanIncludeInClipboardHistory",
	"CanUploadToCloudClipboard",
}

type ActionAck struct {
	OK      bool   `json:"ok"`
	Process string `json:"process,omitempty"`
	Message string `json:"message,omitempty"`
}

type ClipboardNative interface {
	CreateWindow() uintptr
	DestroyWindow(hwnd uintptr)
	Register(name string) uint32
	Alloc(bytes int) uintptr
	Lock(memory uintptr) uintptr
	Unlock(memory uintptr)
	Copy(dest uintptr, bytes []byte)
	Free(memory uintptr)
	Open(hwnd uintptr) bool
	Empty() bool
	Set(format uint32, memory uintptr) bool
	Close()
	OwnerProcessName() string
}

type clipboardRequest struct {
	Text    *string  `json:"text"`
	Purpose string   `json:"purpose"`
	Formats []string `json:"formats"`
}

type clipboardWire struct {
	Text    string   `json:"text"`
	Purpose string   `json:"purpose"`
	Formats []string `json:"formats"`
}

type clipboardWorkerResult struct {
	ok      bool
	busy    bool
	process string
}

func validClipboardFormats(text, purpose string, formats []string) ([]string, bool) {
	if formats == nil || text == "" || len(text) > maxClipboardTextBytes || !utf8.ValidString(text) || strings.ContainsRune(text, 0) {
		return nil, false
	}
	switch purpose {
	case "final":
		for _, name := range formats {
			if !slices.Contains(FinalClipboardFormats, name) {
				return nil, false
			}
		}
		return FinalClipboardFormats, true
	case "bootstrap":
		if len(formats) == 0 {
			return nil, false
		}
		for _, name := range formats {
			if !slices.Contains(BootstrapClipboardFormats, name) {
				return nil, false
			}
		}
		return BootstrapClipboardFormats, true
	default:
		return nil, false
	}
}

func utf16LEWithNull(text string) []byte {
	units := utf16.Encode([]rune(text))
	buf := make([]byte, (len(units)+1)*2)
	for i, u := range units {
		binary.LittleEndian.PutUint16(buf[i*2:], u)
	}
	return buf
}

func WriteFinalToNative(text string, native ClipboardNative, delay func(time.Duration)) bool {
	ok, _, _ := WriteClipboardToNative(text, FinalClipboardFormats, native, delay)
	return ok
}

func WriteClipboardToNative(text string, requiredFormats []string, native ClipboardNative, delay func(time.Duration)) (bool, bool, string) {
	if native == nil {
		return false, false, ""
	}
	if delay == nil {
		delay = time.Sleep
	}
	owner := native.CreateWindow()
	if owner == 0 {
		return false, false, ""
	}
	defer native.DestroyWindow(owner)

	opened := false
	defer func() {
		if opened {
			native.Close()
		}
	}()

	type pendingBlock struct {
		format          uint32
		memory          uintptr
		transferredToOS bool
	}
	var pending []pendingBlock
	freePending := func() {
		for _, b := range pending {
			if !b.transferredToOS && b.memory != 0 {
				native.Free(b.memory)
			}
		}
	}
	defer freePending()

	prepare := func(format uint32, data []byte) bool {
		if format == 0 {
			return false
		}
		memory := native.Alloc(len(data))
		if memory == 0 {
			return false
		}
		pending = append(pending, pendingBlock{format: format, memory: memory})
		locked := native.Lock(memory)
		if locked == 0 {
			return false
		}
		func() {
			defer native.Unlock(memory)
			native.Copy(locked, data)
		}()
		return true
	}

	zeroDword := make([]byte, 4)
	for _, name := range requiredFormats {
		if !prepare(native.Register(name), zeroDword) {
			return false, false, ""
		}
	}
	if !prepare(cfUnicodeText, utf16LEWithNull(text)) {
		return false, false, ""
	}

	lastOwner := ""
	for attempt := range 12 {
		if native.Open(owner) {
			opened = true
			break
		}
		if p := native.OwnerProcessName(); p != "" {
			lastOwner = p
		}
		if attempt < 11 {
			delay(35 * time.Millisecond)
		}
	}
	if !opened {
		if lastOwner == "" {
			lastOwner = native.OwnerProcessName()
		}
		return false, true, lastOwner
	}
	if !native.Empty() {
		return false, false, ""
	}
	for i := range pending {
		if !native.Set(pending[i].format, pending[i].memory) {
			return false, false, ""
		}
		pending[i].transferredToOS = true
	}
	return true, false, ""
}

func RunClipboardWorker(in io.Reader) int {
	return runClipboardWorkerOut(in, os.Stdout, newClipboardNative)
}

func runClipboardWorkerWith(in io.Reader, makeNative func() (ClipboardNative, error)) int {
	return runClipboardWorkerOut(in, io.Discard, makeNative)
}

func runClipboardWorkerOut(in io.Reader, out io.Writer, makeNative func() (ClipboardNative, error)) int {
	if in == nil {
		return 2
	}
	raw, err := io.ReadAll(io.LimitReader(in, maxClipboardRequestBytes+1))
	if err != nil || len(raw) == 0 || len(raw) > maxClipboardRequestBytes {
		return 2
	}
	var req clipboardRequest
	if err := json.Unmarshal(raw, &req); err != nil || req.Text == nil {
		return 2
	}
	targetFormats, ok := validClipboardFormats(*req.Text, req.Purpose, req.Formats)
	if !ok {
		return 2
	}
	written, openFailed, ownerProc := writeClipboardFormatsOnOSThread(*req.Text, targetFormats, makeNative)
	if written {
		return 0
	}
	if openFailed {
		if out != nil && ownerProc != "" {
			_, _ = io.WriteString(out, ownerProc)
		}
		return clipboardExitBusy
	}
	return 2
}

func clipboardBusyAck(proc string) ActionAck {
	proc = strings.TrimSpace(proc)
	if proc != "" {
		return ActionAck{
			OK:      false,
			Process: proc,
			Message: "剪贴板正被 " + proc + " 占用，请手动复制下面命令。",
		}
	}
	return ActionAck{
		OK:      false,
		Message: clipboardBusyFallback,
	}
}

func WriteFinalClipboard(text, purpose string, formats []string) ActionAck {
	if purpose != "final" {
		return ActionAck{OK: false, Message: clipboardFailMessage}
	}
	return writeClipboardWith(text, "final", formats, launchClipboardWorkerResult)
}

func WriteBootstrapClipboard(targetOS string, port int, step string) (ActionAck, *WebResponse) {
	if targetOS != "windows" && targetOS != "linux" {
		res := WebInvalid("os", "不支持为该系统生成引导复制命令。")
		return ActionAck{}, &res
	}
	boot, errResp := BuildBootstrap(targetOS, port)
	if errResp != nil {
		return ActionAck{}, errResp
	}
	if boot.Kind != "command" || len(boot.Steps) == 0 {
		res := WebInvalid("os", "不支持为该系统生成引导复制命令。")
		return ActionAck{}, &res
	}
	if !ValidBootstrapStep(targetOS, step) {
		res := WebInvalid("step", "未知的引导步骤。")
		return ActionAck{}, &res
	}
	selected := boot.Steps[0]
	if step != "" {
		found := false
		for _, item := range boot.Steps {
			if item.ID == step {
				selected = item
				found = true
				break
			}
		}
		if !found {
			res := WebInvalid("step", "未知的引导步骤。")
			return ActionAck{}, &res
		}
	}
	if selected.Text == "" {
		res := WebInvalid("os", "不支持为该系统生成引导复制命令。")
		return ActionAck{}, &res
	}
	return writeClipboardWith(selected.Text, "bootstrap", BootstrapClipboardFormats, launchClipboardWorkerResult), nil
}

func writeFinalClipboardWith(text, purpose string, formats []string, launch func(clipboardWire) (bool, error)) ActionAck {
	if purpose != "final" {
		return ActionAck{OK: false, Message: clipboardFailMessage}
	}
	return writeClipboardWith(text, purpose, formats, func(wire clipboardWire) (clipboardWorkerResult, error) {
		ok, err := launch(wire)
		return clipboardWorkerResult{ok: ok}, err
	})
}

func writeClipboardWith(text, purpose string, formats []string, launch func(clipboardWire) (clipboardWorkerResult, error)) ActionAck {
	targetFormats, ok := validClipboardFormats(text, purpose, formats)
	if !ok {
		return ActionAck{OK: false, Message: clipboardFailMessage}
	}
	if busyProc := strings.TrimSpace(os.Getenv("SSH_EASY_LINK_CLIPBOARD_BUSY_PROCESS")); busyProc != "" {
		return clipboardBusyAck(busyProc)
	}
	wire := clipboardWire{
		Text:    text,
		Purpose: purpose,
		Formats: slices.Clone(targetFormats),
	}
	if rec := os.Getenv("SSH_EASY_LINK_FAKE_CLIPBOARD"); rec != "" {
		if os.Getenv("SSH_EASY_LINK_FAKE_CLIPBOARD_FAIL") == "1" {
			return ActionAck{OK: false, Message: clipboardBusyMessage}
		}
		line, err := marshal(wire)
		if err != nil || appendLineFile(rec, append(line, '\n')) != nil {
			return ActionAck{OK: false, Message: clipboardFailMessage}
		}
		return ActionAck{OK: true}
	}
	res, err := launch(wire)
	if errors.Is(err, context.DeadlineExceeded) {
		return clipboardBusyAck("")
	}
	if res.busy {
		return clipboardBusyAck(res.process)
	}
	if err != nil || !res.ok {
		return ActionAck{OK: false, Message: clipboardFailMessage}
	}
	return ActionAck{OK: true}
}

func appendLineFile(file string, data []byte) error {
	if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
		return err
	}
	f, err := os.OpenFile(file, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return err
	}
	_, writeErr := f.Write(data)
	closeErr := f.Close()
	if writeErr != nil {
		return writeErr
	}
	return closeErr
}

// launchClipboardWorkerResult runs Win32 clipboard I/O in a disposable child so a hung delayed-rendering owner
// (e.g. RDP/RDM clipboard chain) can be killed after 1200ms without stalling the web server.
func launchClipboardWorkerResult(wire clipboardWire) (clipboardWorkerResult, error) {
	exe, err := os.Executable()
	if err != nil {
		return clipboardWorkerResult{}, err
	}
	payload, err := Marshal(wire)
	if err != nil {
		return clipboardWorkerResult{}, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 1200*time.Millisecond)
	defer cancel()
	cmd := exec.CommandContext(ctx, exe, InternalClipboardFinal)
	hideWindow(cmd)
	cmd.Stdin = bytes.NewReader(payload)
	var out bytes.Buffer
	cmd.Stdout = &out
	cmd.WaitDelay = 200 * time.Millisecond
	err = cmd.Run()
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return clipboardWorkerResult{}, context.DeadlineExceeded
	}
	if err == nil {
		return clipboardWorkerResult{ok: true}, nil
	}
	var exitErr *exec.ExitError
	if errors.As(err, &exitErr) && exitErr.ExitCode() == clipboardExitBusy {
		proc := strings.TrimSpace(out.String())
		if ExceedsUTF16Units(proc, 128) || strings.ContainsAny(proc, "\r\n\x00") {
			proc = ""
		}
		return clipboardWorkerResult{busy: true, process: proc}, nil
	}
	return clipboardWorkerResult{}, nil
}
