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
)

var FinalClipboardFormats = []string{
	"CanIncludeInClipboardHistory",
	"CanUploadToCloudClipboard",
	"ExcludeClipboardContentFromMonitorProcessing",
}

type ActionAck struct {
	OK      bool   `json:"ok"`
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

func validFinalClipboard(text, purpose string, formats []string) bool {
	if purpose != "final" || formats == nil || text == "" || len(text) > maxClipboardTextBytes || !utf8.ValidString(text) || strings.ContainsRune(text, 0) {
		return false
	}
	for _, name := range formats {
		if !slices.Contains(FinalClipboardFormats, name) {
			return false
		}
	}
	return true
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
	if native == nil {
		return false
	}
	if delay == nil {
		delay = time.Sleep
	}
	owner := native.CreateWindow()
	if owner == 0 {
		return false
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
	for _, name := range FinalClipboardFormats {
		if !prepare(native.Register(name), zeroDword) {
			return false
		}
	}
	if !prepare(cfUnicodeText, utf16LEWithNull(text)) {
		return false
	}

	for attempt := range 12 {
		if native.Open(owner) {
			opened = true
			break
		}
		if attempt < 11 {
			delay(35 * time.Millisecond)
		}
	}
	if !opened || !native.Empty() {
		return false
	}
	for i := range pending {
		if !native.Set(pending[i].format, pending[i].memory) {
			return false
		}
		pending[i].transferredToOS = true
	}
	return true
}

func RunClipboardWorker(in io.Reader) int {
	return runClipboardWorkerWith(in, newClipboardNative)
}

func runClipboardWorkerWith(in io.Reader, makeNative func() (ClipboardNative, error)) int {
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
	if !validFinalClipboard(*req.Text, req.Purpose, req.Formats) {
		return 2
	}
	if writeClipboardOnOSThread(*req.Text, makeNative) {
		return 0
	}
	return 2
}

func WriteFinalClipboard(text, purpose string, formats []string) ActionAck {
	return writeFinalClipboardWith(text, purpose, formats, launchClipboardWorker)
}

func writeFinalClipboardWith(text, purpose string, formats []string, launch func(clipboardWire) (bool, error)) ActionAck {
	if !validFinalClipboard(text, purpose, formats) {
		return ActionAck{OK: false, Message: clipboardFailMessage}
	}
	wire := clipboardWire{
		Text:    text,
		Purpose: "final",
		Formats: slices.Clone(FinalClipboardFormats),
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
	ok, err := launch(wire)
	if errors.Is(err, context.DeadlineExceeded) {
		return ActionAck{OK: false, Message: clipboardBusyMessage}
	}
	if err != nil || !ok {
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

// launchClipboardWorker runs Win32 clipboard I/O in a disposable child so a hung delayed-rendering owner
// (e.g. RDP/RDM clipboard chain) can be killed after 1200ms without stalling the web server.
func launchClipboardWorker(wire clipboardWire) (bool, error) {
	exe, err := os.Executable()
	if err != nil {
		return false, err
	}
	payload, err := Marshal(wire)
	if err != nil {
		return false, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 1200*time.Millisecond)
	defer cancel()
	cmd := exec.CommandContext(ctx, exe, InternalClipboardFinal)
	hideWindow(cmd)
	cmd.Stdin = bytes.NewReader(payload)
	cmd.WaitDelay = 200 * time.Millisecond
	err = cmd.Run()
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return false, context.DeadlineExceeded
	}
	return err == nil, nil
}
