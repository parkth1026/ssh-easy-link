//go:build !windows

package engine

import "time"

func newClipboardNative() (ClipboardNative, error) {
	return nil, errUnsupported
}

func writeClipboardOnOSThread(text string, makeNative func() (ClipboardNative, error)) bool {
	native, err := makeNative()
	if err != nil || native == nil {
		return false
	}
	return WriteFinalToNative(text, native, time.Sleep)
}

func startDetachedTerminal(string, string) error {
	return errUnsupported
}

func startDetachedExplorer(string) error {
	return errUnsupported
}
