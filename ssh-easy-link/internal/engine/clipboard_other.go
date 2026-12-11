//go:build !windows

package engine

import "time"

func newClipboardNative() (ClipboardNative, error) {
	return nil, errUnsupported
}

func writeClipboardFormatsOnOSThread(text string, formats []string, makeNative func() (ClipboardNative, error)) (bool, bool, string) {
	native, err := makeNative()
	if err != nil || native == nil {
		return false, false, ""
	}
	return WriteClipboardToNative(text, formats, native, time.Sleep)
}

func startDetachedTerminal(string, string) error {
	return errUnsupported
}

func startDetachedExplorer(string) error {
	return errUnsupported
}
