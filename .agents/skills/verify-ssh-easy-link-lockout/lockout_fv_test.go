package engine

import (
	"bytes"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"testing"
	"time"
)

const (
	fvAdminKeys = "administrators_authorized_keys"
	fvSshdConf  = "sshd_config"
	fvStateFile = "local-state.json"
)

var (
	fvMatchLine = regexp.MustCompile(`(?i)^\s*Match\s`)
	fvKeyLine   = regexp.MustCompile(`^(sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com|ecdsa-sha2-nistp(?:256|384|521)|ssh-ed25519|ssh-rsa|ssh-dss)\s+[A-Za-z0-9+/]+={0,2}(?:\s|$)`)
)

type fvOp struct {
	id               string
	reportCommand    string
	args             []string
	restoreBackupSig string
}

type fvStep struct {
	op           fvOp
	code         int
	success      bool
	reportReason string
}

type fvBackup struct {
	contentSig string
	manifest   string
}

type fvObs struct {
	rawPassword        bool
	rawKeys            int
	prodPassword       bool
	prodKeys           int
	newestBackups      []fvBackup
	distinctBackupSigs []string
	fp                 string
}

func (o fvObs) lockedOut() bool { return !o.rawPassword && o.rawKeys == 0 }
func (o fvObs) disagrees() bool {
	return o.rawPassword != o.prodPassword || (o.rawKeys > 0) != (o.prodKeys > 0)
}
func (o fvObs) String() string {
	pw := "yes"
	if !o.rawPassword {
		pw = "no"
	}
	return fmt.Sprintf("sshd_config PasswordAuthentication=%s, administrators_authorized_keys %d keys; accept status passwordLogin=%t keys=%d",
		pw, o.rawKeys, o.prodPassword, o.prodKeys)
}

func fvOracleKeys(text string) int {
	n := 0
	for _, raw := range strings.Split(text, "\n") {
		line := strings.TrimSpace(strings.TrimSuffix(raw, "\r"))
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if fvKeyLine.MatchString(line) {
			n++
		}
	}
	return n
}

// fvOraclePasswordLogin follows sshd_config(5): the first obtained value wins, defaults are yes and any, and the
// first Match line ends the global section.
func fvOraclePasswordLogin(text string) bool {
	password, methods := "", ""
	for _, raw := range strings.Split(text, "\n") {
		line := strings.TrimSpace(strings.TrimSuffix(raw, "\r"))
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if fvMatchLine.MatchString(line) {
			break
		}
		if i := strings.IndexByte(line, '#'); i >= 0 {
			line = strings.TrimSpace(line[:i])
		}
		fields := strings.Fields(line)
		if len(fields) < 2 {
			continue
		}
		if password == "" && strings.EqualFold(fields[0], "PasswordAuthentication") {
			password = strings.ToLower(fields[1])
		}
		if methods == "" && strings.EqualFold(fields[0], "AuthenticationMethods") {
			methods = strings.ToLower(strings.Join(fields[1:], " "))
		}
	}
	if password == "" {
		password = "yes"
	}
	if password != "yes" {
		return false
	}
	if methods == "" {
		return true
	}
	// Space separates alternatives; every method of one alternative is required. A password alone suffices only
	// when one alternative consists entirely of password methods.
	for _, alt := range strings.Fields(methods) {
		all := true
		for _, m := range strings.Split(alt, ",") {
			m = strings.ToLower(strings.TrimSpace(m))
			if m != "password" && !strings.HasPrefix(m, "keyboard-interactive") {
				all = false
			}
		}
		if all {
			return true
		}
	}
	return false
}

func fvContentLabel(content []byte, base string) string {
	switch strings.ToLower(base) {
	case fvSshdConf:
		if fvOraclePasswordLogin(string(content)) {
			return "pw=yes"
		}
		return "pw=no"
	case fvAdminKeys:
		return fmt.Sprintf("keys=%d", fvOracleKeys(string(content)))
	}
	return fmt.Sprintf("%d-bytes", len(content))
}

type fvBox struct{ root, home, data, local string }

func fvNewBox(base string) (*fvBox, error) {
	root, err := os.MkdirTemp(base, "box-")
	if err != nil {
		return nil, err
	}
	b := &fvBox{root: root, home: filepath.Join(root, "home"), data: filepath.Join(root, "data"), local: filepath.Join(root, "local")}
	for _, d := range []string{filepath.Join(b.home, ".ssh"), b.data, b.local} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			return nil, err
		}
	}
	return b, nil
}

func (b *fvBox) use() {
	_ = os.Setenv("SSH_EASY_LINK_HOME", b.home)
	_ = os.Setenv("SSH_EASY_LINK_DATA", b.data)
	_ = os.Setenv("SSH_EASY_LINK_LOCAL_SANDBOX", b.local)
}

func (b *fvBox) adminKeys() string { return filepath.Join(b.local, fvAdminKeys) }

func (b *fvBox) remove() {
	_ = grantOwnerTrioDACL(b.adminKeys())
	_ = os.RemoveAll(b.root)
}

func (b *fvBox) stripSandboxRoot(s string) string {
	for _, root := range []string{strings.ReplaceAll(b.root, `\`, `\\`), b.root} {
		lower, needle := strings.ToLower(s), strings.ToLower(root)
		for from := 0; ; {
			i := strings.Index(lower[from:], needle)
			if i < 0 {
				break
			}
			i += from
			s = s[:i] + "<box>" + s[i+len(root):]
			lower = strings.ToLower(s)
			from = i + len("<box>")
		}
	}
	return s
}

type fvSnapshot struct {
	sshd, state []byte
	keys        string
	keysExists  bool
	backupFiles map[string][]byte
}

func fvSnapshotOf(b *fvBox) (*fvSnapshot, error) {
	s := &fvSnapshot{backupFiles: map[string][]byte{}}
	var err error
	if s.sshd, err = os.ReadFile(filepath.Join(b.local, fvSshdConf)); err != nil {
		return nil, err
	}
	if s.state, err = os.ReadFile(filepath.Join(b.local, fvStateFile)); err != nil && !os.IsNotExist(err) {
		return nil, err
	}
	if exists(b.adminKeys()) {
		s.keysExists = true
		if s.keys, err = readSandboxProtectedText(b.adminKeys()); err != nil {
			return nil, err
		}
	}
	root := filepath.Join(b.data, "backups")
	err = filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if os.IsNotExist(err) {
			return nil
		}
		if err != nil {
			return err
		}
		if d.IsDir() {
			return nil
		}
		rel, _ := filepath.Rel(root, p)
		content, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		s.backupFiles[rel] = content
		return nil
	})
	if err != nil {
		return nil, err
	}
	return s, nil
}

func (b *fvBox) restore(s *fvSnapshot) error {
	_ = grantOwnerTrioDACL(b.adminKeys())
	if err := os.RemoveAll(b.local); err != nil {
		return err
	}
	if err := os.RemoveAll(filepath.Join(b.data, "backups")); err != nil {
		return err
	}
	if err := os.MkdirAll(b.local, 0o700); err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(b.local, fvSshdConf), s.sshd, 0o644); err != nil {
		return err
	}
	if s.state != nil {
		if err := os.WriteFile(filepath.Join(b.local, fvStateFile), s.state, 0o644); err != nil {
			return err
		}
	}
	if s.keysExists {
		if err := writeLocalProtectedFile(b.adminKeys(), s.keys); err != nil {
			return err
		}
	}
	root := filepath.Join(b.data, "backups")
	for rel, content := range s.backupFiles {
		target := filepath.Join(root, rel)
		if err := os.MkdirAll(filepath.Dir(target), 0o700); err != nil {
			return err
		}
		if err := os.WriteFile(target, content, 0o600); err != nil {
			return err
		}
	}
	return nil
}

func fvStateParts(b *fvBox) []any {
	cfg, _ := os.ReadFile(filepath.Join(b.local, fvSshdConf))
	keysText, _ := readSandboxProtectedText(b.adminKeys())
	state, _ := os.ReadFile(filepath.Join(b.local, fvStateFile))
	return []any{string(cfg), keysText, b.stripSandboxRoot(string(state))}
}

func fvRun(args []string) (int, map[string]any) {
	var out bytes.Buffer
	code := RunCommand(append(append([]string{}, args...), "--json"), &out)
	var report map[string]any
	_ = json.Unmarshal(bytes.TrimSpace(out.Bytes()), &report)
	return code, report
}

func fvBool(m map[string]any, key string) bool {
	v, _ := m[key].(bool)
	return v
}

func fvMeta(m map[string]any, key string) string {
	meta, _ := m["Meta"].(map[string]any)
	s, _ := meta[key].(string)
	return s
}

func fvStatusAndObserve(b *fvBox, maxBackups int) (fvObs, error) {
	_, status := fvRun([]string{"accept", "status"})
	cfg, err := os.ReadFile(filepath.Join(b.local, fvSshdConf))
	if err != nil {
		return fvObs{}, err
	}
	keysText, err := readSandboxProtectedText(b.adminKeys())
	if err != nil {
		return fvObs{}, err
	}
	var o fvObs
	o.rawPassword = fvOraclePasswordLogin(string(cfg))
	o.rawKeys = fvOracleKeys(keysText)
	o.prodPassword = fvBool(status, "passwordLogin")
	if keys, ok := status["keys"].([]any); ok {
		o.prodKeys = len(keys)
	}
	distinct, err := fvDistinctBackups()
	if err != nil {
		return fvObs{}, err
	}
	for _, bk := range distinct {
		o.distinctBackupSigs = append(o.distinctBackupSigs, bk.contentSig)
		if len(o.newestBackups) < maxBackups {
			o.newestBackups = append(o.newestBackups, bk)
		}
	}
	sort.Strings(o.distinctBackupSigs)
	state, err := os.ReadFile(filepath.Join(b.local, fvStateFile))
	if err != nil && !os.IsNotExist(err) {
		return fvObs{}, err
	}
	h := sha256.New()
	fmt.Fprint(h, b.stripSandboxRoot(string(cfg)), "\x00", keysText, "\x00", b.stripSandboxRoot(string(state)), "\x00", strings.Join(o.distinctBackupSigs, "|"))
	o.fp = hex.EncodeToString(h.Sum(nil))
	return o, nil
}

func fvDistinctBackups() ([]fvBackup, error) {
	seen := map[string]bool{}
	var distinct []fvBackup
	for _, item := range listBackups(CurrentPaths()) {
		if !item.Restorable || item.Format != 2 {
			continue
		}
		m, err := readManifest(item.Manifest)
		if err != nil {
			return nil, err
		}
		parts := []string{}
		for _, f := range m.Files {
			label := "absent"
			if f.Existed {
				content, err := os.ReadFile(filepath.Join(filepath.Dir(item.Manifest), f.Copy))
				if err != nil {
					return nil, err
				}
				label = fvContentLabel(content, filepath.Base(f.Path))
			}
			parts = append(parts, strings.ToLower(filepath.Base(f.Path))+"="+label)
		}
		sort.Strings(parts)
		sig := strings.Join(parts, ";")
		if seen[sig] {
			continue
		}
		seen[sig] = true
		distinct = append(distinct, fvBackup{contentSig: sig, manifest: item.Manifest})
	}
	return distinct, nil
}

func fvResolve(op fvOp) ([]string, error) {
	if op.restoreBackupSig == "" {
		return op.args, nil
	}
	distinct, err := fvDistinctBackups()
	if err != nil {
		return nil, err
	}
	for _, bk := range distinct {
		if bk.contentSig == op.restoreBackupSig {
			return []string{"accept", "restore", "--manifest", bk.manifest, "--apply"}, nil
		}
	}
	return nil, fmt.Errorf("no restorable backup with signature %s in this sandbox", op.restoreBackupSig)
}

func fvOps(pubA, pubB, fpA, fpB string, o fvObs) []fvOp {
	op := func(id, reportCommand string, args ...string) fvOp {
		full := append([]string{"accept"}, args...)
		return fvOp{id: id, reportCommand: reportCommand, args: append(full, "--apply")}
	}
	ops := []fvOp{
		op("ADD_A", "accept setup --public-key-file <A.pub> --apply", "setup", "--public-key-file", pubA),
		op("ADD_B", "accept setup --public-key-file <B.pub> --apply", "setup", "--public-key-file", pubB),
		op("REVOKE_A", "accept revoke --fingerprint <A> --apply", "revoke", "--fingerprint", fpA),
		op("REVOKE_B", "accept revoke --fingerprint <B> --apply", "revoke", "--fingerprint", fpB),
		op("PW_OFF", "accept password-login --enabled false --apply", "password-login", "--enabled", "false"),
		op("PW_ON", "accept password-login --enabled true --apply", "password-login", "--enabled", "true"),
	}
	for _, bk := range o.newestBackups {
		ops = append(ops, fvOp{id: "RESTORE(" + bk.contentSig + ")", reportCommand: "accept restore --manifest <backup " + bk.contentSig + "> --apply", restoreBackupSig: bk.contentSig})
	}
	return ops
}

func fvSeed(b byte) []byte {
	seed := make([]byte, ed25519.SeedSize)
	for i := range seed {
		seed[i] = b
	}
	return seed
}

func fvAuthorizedKey(seed []byte, comment string) string {
	priv := ed25519.NewKeyFromSeed(seed)
	var buf bytes.Buffer
	for _, part := range [][]byte{[]byte("ssh-ed25519"), priv.Public().(ed25519.PublicKey)} {
		_ = binary.Write(&buf, binary.BigEndian, uint32(len(part)))
		buf.Write(part)
	}
	return "ssh-ed25519 " + base64.StdEncoding.EncodeToString(buf.Bytes()) + " " + comment
}

func fvWriteKey(t *testing.T, dir, name, line string) string {
	t.Helper()
	file := filepath.Join(dir, name)
	if err := os.WriteFile(file, []byte(line+"\n"), 0o600); err != nil {
		t.Fatalf("write %s: %v", name, err)
	}
	return file
}

func fvEnvInt(name string, fallback int) int {
	if raw := strings.TrimSpace(os.Getenv(name)); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil {
			return n
		}
	}
	return fallback
}

type fvFinding struct {
	via   fvOp
	path  []fvStep
	from  fvObs
	to    fvObs
	paths int
}

func (f *fvFinding) report(out func(string, ...any)) {
	out("LOCKOUT via %s: shortest path %d step(s), %d path(s) in this class", f.via.id, len(f.path), f.paths)
	out("  start: %s", f.from)
	for i, s := range f.path {
		state := "ok"
		if !s.success {
			state = "fails"
		}
		note := s.reportReason
		if note != "" {
			note = " (" + note + ")"
		}
		out("  %d. %s -> exit %d, %s%s", i+1, s.op.reportCommand, s.code, state, note)
	}
	out("  end:   %s", f.to)
}

func TestLockoutFV(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("Windows adapter only")
	}
	depth := fvEnvInt("SEL_LOCKOUT_DEPTH", 3)
	maxBackups := fvEnvInt("SEL_LOCKOUT_MAX_BACKUPS", 4)
	if depth < 1 || depth > 6 || maxBackups < 1 {
		t.Fatalf("SEL_LOCKOUT_DEPTH must be 1..6 and SEL_LOCKOUT_MAX_BACKUPS at least 1")
	}
	base, err := os.MkdirTemp("", "sel-lockout-fv-")
	if err != nil {
		t.Fatalf("temp dir: %v", err)
	}
	defer os.RemoveAll(base)

	for _, name := range []string{
		"SSH_EASY_LINK_FAKE_ELEVATE", "SSH_EASY_LINK_FAKE_CLIPBOARD", "SSH_EASY_LINK_FAKE_TERMINAL",
		"SSH_EASY_LINK_FAKE_EXPLORER", "SSH_EASY_LINK_FAKE_BROWSER", "SSH_EASY_LINK_FAKE_DISPLAY",
		"SSH_EASY_LINK_SANDBOX_PLATFORM", "SSH_EASY_LINK_COMMAND_LOG", "SSH_EASY_LINK_SSH",
		"SSH_EASY_LINK_SSH_KEYGEN", "SSH_EASY_LINK_SSH_KEYSCAN", "SSH_EASY_LINK_TEST_DIAL_HOST",
		"SSH_EASY_LINK_ELEVATED_CHILD", "SSH_EASY_LINK_ELEVATE_LOG",
	} {
		_ = os.Setenv(name, "")
	}
	_ = os.Setenv("SSH_EASY_LINK_FAKE_ADMIN", "1")
	_ = os.Setenv("NO_COLOR", "1")

	keyDir := filepath.Join(base, "keys")
	if err := os.MkdirAll(keyDir, 0o700); err != nil {
		t.Fatalf("key dir: %v", err)
	}
	lineA := fvAuthorizedKey(fvSeed(0x11), "sel-lockout-check-A")
	lineB := fvAuthorizedKey(fvSeed(0x22), "sel-lockout-check-B")
	pubA := fvWriteKey(t, keyDir, "A.pub", lineA)
	pubB := fvWriteKey(t, keyDir, "B.pub", lineB)
	parsedA, err := parsePublicKey(lineA)
	if err != nil {
		t.Fatalf("parse A: %v", err)
	}
	parsedB, err := parsePublicKey(lineB)
	if err != nil {
		t.Fatalf("parse B: %v", err)
	}

	type node struct {
		path []fvStep
		fp   string
	}
	seen := map[string]bool{}
	record := func(m map[string]*fvFinding, op fvOp, from, to fvObs, path []fvStep) {
		if f, ok := m[op.id]; ok {
			f.paths++
			return
		}
		m[op.id] = &fvFinding{via: op, path: path, from: from, to: to, paths: 1}
	}

	rootBox, err := fvNewBox(base)
	if err != nil {
		t.Fatalf("root box: %v", err)
	}
	rootBox.use()
	root, err := fvStatusAndObserve(rootBox, maxBackups)
	rootBox.remove()
	if err != nil {
		t.Fatalf("OBSERVE_ERROR on the initial state: %v", err)
	}
	seen[root.fp] = true
	frontier := []node{{fp: root.fp}}
	lockouts, mismatches := map[string]*fvFinding{}, map[string]*fvFinding{}
	transitions, stays := 0, 0
	start := time.Now()

	for range depth {
		var next []node
		for _, n := range frontier {
			box, err := fvNewBox(base)
			if err != nil {
				t.Fatalf("box: %v", err)
			}
			box.use()
			for _, s := range n.path {
				args, err := fvResolve(s.op)
				if err != nil {
					box.remove()
					t.Fatalf("REPLAY_MISMATCH: cannot replay %s: %v", s.op.reportCommand, err)
				}
				code, rep := fvRun(args)
				if code != s.code || fvBool(rep, "Success") != s.success {
					box.remove()
					t.Fatalf("REPLAY_MISMATCH: %s gave exit %d success=%t, recorded exit %d success=%t",
						s.op.reportCommand, code, fvBool(rep, "Success"), s.code, s.success)
				}
			}
			before, err := fvStatusAndObserve(box, maxBackups)
			if err != nil {
				box.remove()
				t.Fatalf("OBSERVE_ERROR after replaying %d step(s): %v", len(n.path), err)
			}
			if before.fp != n.fp {
				if os.Getenv("SEL_LOCKOUT_DEBUG") != "" {
					args := append([]any{n.fp, before.fp}, fvStateParts(box)...)
					fmt.Printf("DEBUG recorded_fp=%s replayed_fp=%s\nDEBUG cfg=%q\nDEBUG keys=%q\nDEBUG state=%q\n", args...)
				}
				box.remove()
				t.Fatalf("REPLAY_MISMATCH: the state after replaying %d step(s) differs from the recorded state (%s)", len(n.path), before)
			}
			snap, err := fvSnapshotOf(box)
			if err != nil {
				box.remove()
				t.Fatalf("SNAPSHOT_ERROR after %d step(s): %v", len(n.path), err)
			}
			for _, op := range fvOps(pubA, pubB, parsedA.Fingerprint, parsedB.Fingerprint, before) {
				if err := box.restore(snap); err != nil {
					box.remove()
					t.Fatalf("RESTORE_ERROR before %s: %v", op.reportCommand, err)
				}
				args, err := fvResolve(op)
				if err != nil {
					box.remove()
					t.Fatalf("RESOLVE_ERROR before %s: %v", op.reportCommand, err)
				}
				code, rep := fvRun(args)
				transitions++
				after, err := fvStatusAndObserve(box, maxBackups)
				if err != nil {
					box.remove()
					t.Fatalf("OBSERVE_ERROR after %s: %v", op.reportCommand, err)
				}
				step := fvStep{op: op, code: code, success: fvBool(rep, "Success"), reportReason: fvMeta(rep, "reason")}
				if step.reportReason == "" {
					step.reportReason = fvMeta(rep, "code")
				}
				path := append(append([]fvStep{}, n.path...), step)
				switch {
				case after.lockedOut() && !before.lockedOut():
					record(lockouts, op, before, after, path)
				case after.lockedOut():
					stays++
				}
				if after.disagrees() {
					record(mismatches, op, before, after, path)
				}
				if !seen[after.fp] {
					seen[after.fp] = true
					next = append(next, node{path: path, fp: after.fp})
				}
			}
			box.remove()
		}
		frontier = next
	}

	out := func(format string, args ...any) { fmt.Printf(format+"\n", args...) }
	out("SUMMARY depth=%d states=%d transitions=%d lockout_classes=%d stays_locked_out_transitions=%d state_mismatch_classes=%d elapsed_ms=%d",
		depth, len(seen), transitions, len(lockouts), stays, len(mismatches), time.Since(start).Milliseconds())
	ids := make([]string, 0, len(lockouts)+len(mismatches))
	for id := range lockouts {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	for _, id := range ids {
		lockouts[id].report(out)
	}
	ids = ids[:0]
	for id := range mismatches {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	for _, id := range ids {
		mismatches[id].report(out)
	}
	if len(lockouts) > 0 {
		t.Fatalf("PROPERTY VIOLATED: %d class(es) of accept mutations leave the machine with no key and no password login", len(lockouts))
	}
	if len(mismatches) > 0 {
		t.Fatalf("STATE_MISMATCH: accept status disagrees with the files in %d class(es)", len(mismatches))
	}
}
