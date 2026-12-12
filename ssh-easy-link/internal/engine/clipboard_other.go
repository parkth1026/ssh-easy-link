//go:build !windows

package engine

import (
	"cmp"
	"context"
	"errors"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"time"
)

type unixClipboard struct{}

func (unixClipboard) CreateWindow() uintptr          { return 1 }
func (unixClipboard) DestroyWindow(uintptr)          {}
func (unixClipboard) Register(string) uint32         { return 1 }
func (unixClipboard) Alloc(int) uintptr              { return 1 }
func (unixClipboard) Lock(memory uintptr) uintptr    { return memory }
func (unixClipboard) Unlock(uintptr)                 {}
func (unixClipboard) Copy(uintptr, []byte)           {}
func (unixClipboard) Free(uintptr)                   {}
func (unixClipboard) Open(uintptr) bool              { return true }
func (unixClipboard) Empty() bool                    { return true }
func (unixClipboard) Set(uint32, uintptr) bool       { return true }
func (unixClipboard) Close()                         {}
func (unixClipboard) OwnerProcessName() string       { return "" }

func writeSystemClipboardText(text string) error {
	type candidate struct {
		name string
		args []string
	}
	var candidates []candidate
	if runtime.GOOS == "darwin" {
		candidates = []candidate{{name: "pbcopy"}}
	} else {
		if os.Getenv("WAYLAND_DISPLAY") != "" {
			candidates = append(candidates, candidate{name: "wl-copy"})
		}
		candidates = append(candidates,
			candidate{name: "xclip", args: []string{"-selection", "clipboard"}},
			candidate{name: "xsel", args: []string{"--clipboard", "--input"}},
		)
	}

	devNull, err := os.OpenFile(os.DevNull, os.O_WRONLY, 0)
	if err != nil {
		return err
	}
	defer devNull.Close()

	var lastErr error
	for _, cand := range candidates {
		bin, err := exec.LookPath(cand.name)
		if err != nil {
			lastErr = err
			continue
		}
		ctx, cancel := context.WithTimeout(context.Background(), 400*time.Millisecond)
		cmd := exec.CommandContext(ctx, bin, cand.args...)
		cmd.Stdin = strings.NewReader(text)
		cmd.Stdout = devNull
		cmd.Stderr = devNull
		runErr := cmd.Run()
		cancel()
		if runErr == nil {
			return nil
		}
		lastErr = runErr
	}
	return cmp.Or(lastErr, errors.New("未找到可用的系统剪贴板工具。"))
}

func newClipboardNative() (ClipboardNative, error) {
	return unixClipboard{}, nil
}

func writeClipboardFormatsOnOSThread(text string, formats []string, makeNative func() (ClipboardNative, error)) (bool, bool, string) {
	native, err := makeNative()
	if err != nil || native == nil {
		return false, false, ""
	}
	if _, ok := native.(unixClipboard); ok {
		return writeSystemClipboardText(text) == nil, false, ""
	}
	return WriteClipboardToNative(text, formats, native, time.Sleep)
}
