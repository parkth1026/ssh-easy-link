package engine

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

type clipboardEvent struct {
	kind   string
	name   string
	memory uintptr
	bytes  int
}

type fakeClipboard struct {
	t            *testing.T
	failures     map[string]bool
	unavailable  int
	events       []clipboardEvent
	registered   map[uint32]string
	allocated    map[uintptr][]byte
	transferred  map[uintptr]bool
	nextHandle   uintptr
	openAttempts int
	ownerProcess string
}

func newFakeClipboard(t *testing.T, failures []string, unavailable int) *fakeClipboard {
	t.Helper()
	failMap := make(map[string]bool, len(failures))
	for _, f := range failures {
		failMap[f] = true
	}
	return &fakeClipboard{
		t:           t,
		failures:    failMap,
		unavailable: unavailable,
		registered:  map[uint32]string{},
		allocated:   map[uintptr][]byte{},
		transferred: map[uintptr]bool{},
		nextHandle:  100,
	}
}

func (f *fakeClipboard) CreateWindow() uintptr {
	f.events = append(f.events, clipboardEvent{kind: "create"})
	if f.failures["create"] {
		return 0
	}
	return 1
}

func (f *fakeClipboard) DestroyWindow(hwnd uintptr) {
	if hwnd != 1 {
		f.t.Fatalf("unexpected hwnd %d", hwnd)
	}
	f.events = append(f.events, clipboardEvent{kind: "destroy"})
}

func (f *fakeClipboard) Register(name string) uint32 {
	id := uint32(0xC000 + len(f.registered))
	f.registered[id] = name
	f.events = append(f.events, clipboardEvent{kind: "register", name: name})
	if f.failures["register:"+name] {
		return 0
	}
	return id
}

func (f *fakeClipboard) Alloc(size int) uintptr {
	f.events = append(f.events, clipboardEvent{kind: "alloc", bytes: size})
	if f.failures["alloc"] {
		return 0
	}
	h := f.nextHandle
	f.nextHandle++
	f.allocated[h] = make([]byte, size)
	return h
}

func (f *fakeClipboard) Lock(memory uintptr) uintptr {
	if f.failures["lock"] {
		return 0
	}
	return memory
}

func (f *fakeClipboard) Copy(dest uintptr, src []byte) {
	target, ok := f.allocated[dest]
	if !ok || len(target) != len(src) {
		f.t.Fatalf("invalid copy target %d (ok=%v len=%d want=%d)", dest, ok, len(target), len(src))
	}
	copy(target, src)
}

func (f *fakeClipboard) Unlock(memory uintptr) {
	f.events = append(f.events, clipboardEvent{kind: "unlock", memory: memory})
}

func (f *fakeClipboard) Open(hwnd uintptr) bool {
	if hwnd != 1 {
		f.t.Fatalf("unexpected open hwnd %d", hwnd)
	}
	f.events = append(f.events, clipboardEvent{kind: "open"})
	f.openAttempts++
	return f.openAttempts > f.unavailable
}

func (f *fakeClipboard) Empty() bool {
	f.events = append(f.events, clipboardEvent{kind: "empty"})
	return !f.failures["empty"]
}

func (f *fakeClipboard) Set(format uint32, memory uintptr) bool {
	name := f.registered[format]
	if format == cfUnicodeText {
		name = "CF_UNICODETEXT"
	}
	f.events = append(f.events, clipboardEvent{kind: "set", name: name, memory: memory})
	if f.failures[name] {
		return false
	}
	f.transferred[memory] = true
	return true
}

func (f *fakeClipboard) Free(memory uintptr) {
	if f.transferred[memory] {
		f.t.Fatalf("freed transferred handle %d", memory)
	}
	f.events = append(f.events, clipboardEvent{kind: "free", memory: memory})
	if _, ok := f.allocated[memory]; !ok {
		f.t.Fatalf("freed unallocated handle %d", memory)
	}
	delete(f.allocated, memory)
}

func (f *fakeClipboard) Close() {
	f.events = append(f.events, clipboardEvent{kind: "close"})
}

func (f *fakeClipboard) OwnerProcessName() string {
	f.events = append(f.events, clipboardEvent{kind: "owner", name: f.ownerProcess})
	return f.ownerProcess
}

func (f *fakeClipboard) filter(kind string) []clipboardEvent {
	var out []clipboardEvent
	for _, e := range f.events {
		if e.kind == kind {
			out = append(out, e)
		}
	}
	return out
}

func (f *fakeClipboard) hasKind(kind string) bool {
	return len(f.filter(kind)) > 0
}

func (f *fakeClipboard) tailKinds(n int) []string {
	start := max(0, len(f.events)-n)
	out := make([]string, 0, len(f.events)-start)
	for _, e := range f.events[start:] {
		out = append(out, e.kind)
	}
	return out
}

func noDelay(time.Duration) {}

func TestWriteFinalToNativePublishesUTF16AndPrivacyMarkers(t *testing.T) {
	f := newFakeClipboard(t, nil, 0)
	text := "ssh 办公室电脑"
	if !WriteFinalToNative(text, f, noDelay) {
		t.Fatal("expected WriteFinalToNative to succeed")
	}
	sets := f.filter("set")
	var names []string
	for _, s := range sets {
		names = append(names, s.name)
	}
	wantNames := append(slices.Clone(FinalClipboardFormats), "CF_UNICODETEXT")
	if !slices.Equal(names, wantNames) {
		t.Fatalf("set order = %v, want %v", names, wantNames)
	}
	for _, s := range sets {
		got := f.allocated[s.memory]
		want := make([]byte, 4)
		if s.name == "CF_UNICODETEXT" {
			want = utf16LEWithNull(text)
		}
		if !bytes.Equal(got, want) {
			t.Fatalf("payload for %s = %x, want %x", s.name, got, want)
		}
	}
	if len(f.transferred) != 4 {
		t.Fatalf("transferred = %d, want 4", len(f.transferred))
	}
	if len(f.filter("free")) != 0 {
		t.Fatalf("expected 0 frees, got %d", len(f.filter("free")))
	}
	if !f.hasKind("empty") {
		t.Fatal("expected empty call")
	}
	if !slices.Equal(f.tailKinds(2), []string{"close", "destroy"}) {
		t.Fatalf("tail = %v, want [close destroy]", f.tailKinds(2))
	}
}

func TestBusyClipboardRetriesAtMost12TimesAndFreesMemory(t *testing.T) {
	f := newFakeClipboard(t, nil, 100)
	var delays []time.Duration
	if WriteFinalToNative("ssh fixture", f, func(d time.Duration) { delays = append(delays, d) }) {
		t.Fatal("expected busy clipboard to fail")
	}
	if len(f.filter("open")) != 12 {
		t.Fatalf("open attempts = %d, want 12", len(f.filter("open")))
	}
	if len(delays) != 11 || delays[0] != 35*time.Millisecond {
		t.Fatalf("delays = %v, want 11x35ms", delays)
	}
	if f.hasKind("empty") || f.hasKind("close") {
		t.Fatalf("unexpected empty/close on unopened clipboard: %v", f.events)
	}
	if len(f.filter("free")) != 4 || len(f.allocated) != 0 {
		t.Fatalf("expected 4 frees and 0 remaining allocations, got frees=%d remaining=%d", len(f.filter("free")), len(f.allocated))
	}
	if !slices.Equal(f.tailKinds(1), []string{"destroy"}) {
		t.Fatalf("tail = %v, want [destroy]", f.tailKinds(1))
	}
}

func TestTransientClipboardBusyRecoversWithoutRepeatAllocation(t *testing.T) {
	f := newFakeClipboard(t, nil, 2)
	if !WriteFinalToNative("ssh fixture", f, noDelay) {
		t.Fatal("expected transient busy clipboard to succeed")
	}
	if len(f.filter("open")) != 3 {
		t.Fatalf("open attempts = %d, want 3", len(f.filter("open")))
	}
	if len(f.filter("alloc")) != 4 {
		t.Fatalf("alloc count = %d, want 4", len(f.filter("alloc")))
	}
	if !slices.Equal(f.tailKinds(2), []string{"close", "destroy"}) {
		t.Fatalf("tail = %v, want [close destroy]", f.tailKinds(2))
	}
}

func TestRequiredMarkerFailureNeverPublishesTextOrFreesTransferredMemory(t *testing.T) {
	f := newFakeClipboard(t, []string{"ExcludeClipboardContentFromMonitorProcessing"}, 0)
	if WriteFinalToNative("ssh fixture", f, noDelay) {
		t.Fatal("expected marker write failure to fail")
	}
	for _, s := range f.filter("set") {
		if s.name == "CF_UNICODETEXT" {
			t.Fatal("CF_UNICODETEXT must not be published when privacy marker fails")
		}
	}
	if len(f.transferred) != 2 {
		t.Fatalf("transferred = %d, want 2", len(f.transferred))
	}
	if len(f.filter("free")) != 2 {
		t.Fatalf("free count = %d, want 2", len(f.filter("free")))
	}
	if !slices.Equal(f.tailKinds(2), []string{"close", "destroy"}) {
		t.Fatalf("tail = %v, want [close destroy]", f.tailKinds(2))
	}
}

func TestPreparationFailureLeavesClipboardIntactAndFreesAllocations(t *testing.T) {
	f := newFakeClipboard(t, []string{"lock"}, 0)
	if WriteFinalToNative("ssh fixture", f, noDelay) {
		t.Fatal("expected lock failure to fail")
	}
	if f.hasKind("open") || f.hasKind("empty") {
		t.Fatalf("clipboard must not be opened or emptied on prep failure: %v", f.events)
	}
	if len(f.allocated) != 0 {
		t.Fatalf("remaining allocations = %d, want 0", len(f.allocated))
	}
	if !slices.Equal(f.tailKinds(1), []string{"destroy"}) {
		t.Fatalf("tail = %v, want [destroy]", f.tailKinds(1))
	}
}

func TestWriteFinalClipboardForwardsBoundedDataAndEnforcesMarkers(t *testing.T) {
	t.Setenv("SSH_EASY_LINK_FAKE_CLIPBOARD", "")
	var received []clipboardWire
	launch := func(req clipboardWire) (bool, error) {
		received = append(received, req)
		return true, nil
	}
	text := "ssh 办公室电脑"
	ack := writeFinalClipboardWith(text, "final", []string{"ExcludeClipboardContentFromMonitorProcessing"}, launch)
	if !ack.OK || ack.Message != "" {
		t.Fatalf("ack = %+v, want OK=true", ack)
	}
	if len(received) != 1 || received[0].Text != text || received[0].Purpose != "final" || !slices.Equal(received[0].Formats, FinalClipboardFormats) {
		t.Fatalf("received = %+v", received)
	}
	if writeFinalClipboardWith(text, "bootstrap", []string{}, launch).OK {
		t.Fatal("bootstrap must be rejected")
	}
	if writeFinalClipboardWith(text+"\x00suffix", "final", []string{}, launch).OK {
		t.Fatal("NUL byte must be rejected")
	}
	if writeFinalClipboardWith(text, "final", []string{"arbitrary-format"}, launch).OK {
		t.Fatal("unknown format must be rejected")
	}
	if writeFinalClipboardWith("", "final", []string{}, launch).OK {
		t.Fatal("empty text must be rejected")
	}
	if len(received) != 1 {
		t.Fatalf("invalid inputs must not invoke worker, received %d calls", len(received))
	}
}

func TestWorkerStartupOrWriteFailureNeverLeaksText(t *testing.T) {
	t.Setenv("SSH_EASY_LINK_FAKE_CLIPBOARD", "")
	secretText := "ssh secret-fixture-target"
	ack := writeFinalClipboardWith(secretText, "final", []string{}, func(clipboardWire) (bool, error) {
		return false, nil
	})
	if ack.OK || strings.Contains(ack.Message, secretText) {
		t.Fatalf("ack = %+v", ack)
	}
	ackErr := writeFinalClipboardWith(secretText, "final", []string{}, func(clipboardWire) (bool, error) {
		return false, errors.New(secretText)
	})
	if ackErr.OK || strings.Contains(ackErr.Message, secretText) {
		t.Fatalf("ackErr = %+v", ackErr)
	}
}

func TestRunClipboardWorkerValidatesBeforeCreatingNativeWindow(t *testing.T) {
	f := newFakeClipboard(t, nil, 0)
	makeNative := func() (ClipboardNative, error) { return f, nil }

	badReq, _ := marshal(map[string]any{"text": "ssh fixture", "purpose": "bootstrap", "formats": []string{}})
	if code := runClipboardWorkerWith(bytes.NewReader(badReq), makeNative); code != 2 {
		t.Fatalf("bad purpose code = %d, want 2", code)
	}
	if len(f.events) != 0 {
		t.Fatalf("native must not be touched on invalid input, events = %v", f.events)
	}

	goodReq, _ := marshal(map[string]any{"text": "ssh fixture", "purpose": "final", "formats": []string{}})
	if code := runClipboardWorkerWith(bytes.NewReader(goodReq), makeNative); code != 0 {
		t.Fatalf("valid final code = %d, want 0", code)
	}
	if !slices.Equal(f.tailKinds(2), []string{"close", "destroy"}) {
		t.Fatalf("tail = %v, want [close destroy]", f.tailKinds(2))
	}
}

func TestFakeClipboardSandboxHook(t *testing.T) {
	rec := filepath.Join(t.TempDir(), "clipboard.jsonl")
	t.Setenv("SSH_EASY_LINK_FAKE_CLIPBOARD", rec)
	t.Setenv("SSH_EASY_LINK_FAKE_CLIPBOARD_FAIL", "")

	ack := WriteFinalClipboard("ssh office", "final", FinalClipboardFormats)
	if !ack.OK {
		t.Fatalf("expected fake clipboard success, got %+v", ack)
	}
	raw, err := os.ReadFile(rec)
	if err != nil {
		t.Fatalf("read fake clipboard file: %v", err)
	}
	if !strings.Contains(string(raw), `"text":"ssh office"`) || !strings.Contains(string(raw), `"ExcludeClipboardContentFromMonitorProcessing"`) {
		t.Fatalf("unexpected recorded line: %s", string(raw))
	}

	t.Setenv("SSH_EASY_LINK_FAKE_CLIPBOARD_FAIL", "1")
	busy := WriteFinalClipboard("ssh office", "final", FinalClipboardFormats)
	if busy.OK || busy.Message != "剪贴板被其他程序占用。" {
		t.Fatalf("expected busy failure, got %+v", busy)
	}
}

func TestWriteBootstrapToNativeOmitsExcludeMonitorMarkerAndReportsBusyProcess(t *testing.T) {
	f := newFakeClipboard(t, nil, 0)
	boot, errResp := BuildBootstrap("windows", 22)
	if errResp != nil || len(boot.Steps) == 0 {
		t.Fatalf("BuildBootstrap failed: %+v", errResp)
	}
	written, openFailed, proc := WriteClipboardToNative(boot.Steps[0].Text, BootstrapClipboardFormats, f, noDelay)
	if !written || openFailed || proc != "" {
		t.Fatalf("WriteClipboardToNative = (%v, %v, %q), want (true, false, \"\")", written, openFailed, proc)
	}
	var setNames []string
	for _, s := range f.filter("set") {
		setNames = append(setNames, s.name)
	}
	want := append(slices.Clone(BootstrapClipboardFormats), "CF_UNICODETEXT")
	if !slices.Equal(setNames, want) {
		t.Fatalf("bootstrap set order = %v, want %v", setNames, want)
	}
	if slices.Contains(setNames, "ExcludeClipboardContentFromMonitorProcessing") {
		t.Fatalf("bootstrap clipboard must omit ExcludeClipboardContentFromMonitorProcessing, got %v", setNames)
	}

	busyFake := newFakeClipboard(t, nil, 100)
	busyFake.ownerProcess = "rdpclip.exe"
	var out bytes.Buffer
	reqRaw, _ := marshal(map[string]any{
		"text":    boot.Steps[0].Text,
		"purpose": "bootstrap",
		"formats": BootstrapClipboardFormats,
	})
	code := runClipboardWorkerOut(bytes.NewReader(reqRaw), &out, func() (ClipboardNative, error) { return busyFake, nil })
	if code != clipboardExitBusy || out.String() != "rdpclip.exe" {
		t.Fatalf("worker busy code=%d out=%q, want %d \"rdpclip.exe\"", code, out.String(), clipboardExitBusy)
	}
}

func TestClipboardBusyProcessEnvOverridesFakeAndFinal(t *testing.T) {
	rec := filepath.Join(t.TempDir(), "clipboard.jsonl")
	t.Setenv("SSH_EASY_LINK_FAKE_CLIPBOARD", rec)
	t.Setenv("SSH_EASY_LINK_CLIPBOARD_BUSY_PROCESS", "UU远程.exe")

	ack, errResp := WriteBootstrapClipboard("windows", 2222, "")
	if errResp != nil {
		t.Fatalf("WriteBootstrapClipboard unexpected error: %+v", errResp)
	}
	if ack.OK || ack.Process != "UU远程.exe" || !strings.Contains(ack.Message, "UU远程.exe") {
		t.Fatalf("busy bootstrap ack = %+v", ack)
	}
	if _, err := os.Stat(rec); !os.IsNotExist(err) {
		t.Fatalf("clipboard log must not be written when busy, stat err = %v", err)
	}

	if _, macErr := WriteBootstrapClipboard("macos", 22, ""); macErr == nil || macErr.Status != 400 {
		t.Fatalf("macos bootstrap clipboard must return 400, got %+v", macErr)
	}
}

func TestWriteBootstrapClipboardSelectsStepAndRejectsUnknown(t *testing.T) {
	rec := filepath.Join(t.TempDir(), "clipboard.jsonl")
	t.Setenv("SSH_EASY_LINK_FAKE_CLIPBOARD", rec)
	t.Setenv("SSH_EASY_LINK_FAKE_CLIPBOARD_FAIL", "")
	t.Setenv("SSH_EASY_LINK_CLIPBOARD_BUSY_PROCESS", "")

	win, errResp := BuildBootstrap("windows", 22)
	if errResp != nil || len(win.Steps) != 2 {
		t.Fatalf("BuildBootstrap windows = %+v err=%+v", win, errResp)
	}
	lin, linErr := BuildBootstrap("linux", 22)
	if linErr != nil || len(lin.Steps) != 1 {
		t.Fatalf("BuildBootstrap linux = %+v err=%+v", lin, linErr)
	}

	if ack, errResp := WriteBootstrapClipboard("windows", 22, ""); errResp != nil || !ack.OK {
		t.Fatalf("default step clipboard ack=%+v err=%+v", ack, errResp)
	}
	if ack, errResp := WriteBootstrapClipboard("windows", 22, BootstrapStepConfig); errResp != nil || !ack.OK {
		t.Fatalf("config step clipboard ack=%+v err=%+v", ack, errResp)
	}
	if ack, errResp := WriteBootstrapClipboard("linux", 22, BootstrapStepSetup); errResp != nil || !ack.OK {
		t.Fatalf("setup step clipboard ack=%+v err=%+v", ack, errResp)
	}

	if _, unknownErr := WriteBootstrapClipboard("windows", 22, "bogus"); unknownErr == nil || unknownErr.Status != 400 || !strings.Contains(string(unknownErr.Body), `"step"`) {
		t.Fatalf("unknown step must return 400 with step field, got %+v", unknownErr)
	}
	if _, crossOS := WriteBootstrapClipboard("linux", 22, BootstrapStepConfig); crossOS == nil || crossOS.Status != 400 || !strings.Contains(string(crossOS.Body), `"step"`) {
		t.Fatalf("unknown step for linux must return 400 with step field, got %+v", crossOS)
	}

	raw, err := os.ReadFile(rec)
	if err != nil {
		t.Fatalf("read clipboard log: %v", err)
	}
	lines := strings.Split(strings.TrimSpace(string(raw)), "\n")
	if len(lines) != 3 {
		t.Fatalf("clipboard writes = %d, want 3:\n%s", len(lines), string(raw))
	}
	want := []string{win.Steps[0].Text, win.Steps[1].Text, lin.Steps[0].Text}
	for i, line := range lines {
		var wire clipboardWire
		if err := json.Unmarshal([]byte(line), &wire); err != nil {
			t.Fatalf("unmarshal line %d: %v", i, err)
		}
		if wire.Purpose != "bootstrap" || wire.Text != want[i] || !slices.Equal(wire.Formats, BootstrapClipboardFormats) {
			t.Fatalf("clipboard write %d = %+v, want bootstrap text %q", i, wire, want[i])
		}
	}
}
