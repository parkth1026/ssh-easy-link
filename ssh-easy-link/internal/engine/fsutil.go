package engine

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf16"
)

const reparsePoint = 0x400

func hex32() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func sha256Hex(b []byte) string {
	sum := sha256.Sum256(b)
	return strings.ToUpper(hex.EncodeToString(sum[:]))
}

func exists(file string) bool { _, err := os.Stat(file); return err == nil }

func isFile(file string) bool {
	info, err := os.Stat(file)
	return err == nil && info.Mode().IsRegular()
}

// noLinks refuses any symbolic link / junction / other reparse point on the path (C# Files.NoLinks).
func noLinks(file string) error {
	for p := absPath(file); ; p = filepath.Dir(p) {
		if attributes, ok := fileAttributes(p); ok && attributes&reparsePoint != 0 {
			return fail("拒绝修改符号链接/联接：%s", p)
		}
		if filepath.Dir(p) == p {
			return nil
		}
	}
}

// readText reads text the way File.ReadAllText does: BOM-aware, UTF-8 by default.
func decodeTextBytes(b []byte) string {
	switch {
	case len(b) >= 3 && b[0] == 0xEF && b[1] == 0xBB && b[2] == 0xBF:
		return string(b[3:])
	case len(b) >= 2 && b[0] == 0xFF && b[1] == 0xFE:
		units := make([]uint16, (len(b)-2)/2)
		for i := range units {
			units[i] = uint16(b[2+2*i]) | uint16(b[3+2*i])<<8
		}
		return string(utf16.Decode(units))
	default:
		return string(b)
	}
}

func readBoundedRegularFile(file string, maxBytes int64) ([]byte, error) {
	if err := noLinks(file); err != nil {
		return nil, err
	}
	f, err := os.Open(file)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() < 0 || info.Size() > maxBytes {
		return nil, errors.New("invalid regular file")
	}
	raw, err := io.ReadAll(io.LimitReader(f, maxBytes+1))
	if err != nil || int64(len(raw)) > maxBytes {
		return nil, errors.New("file exceeds size limit")
	}
	return raw, nil
}

func readText(file string) (string, error) {
	b, err := os.ReadFile(file)
	if err != nil {
		return "", err
	}
	return decodeTextBytes(b), nil
}

func readTextOr(file, fallback string) (string, error) {
	text, err := readText(file)
	if errors.Is(err, os.ErrNotExist) {
		return fallback, nil
	}
	return text, err
}

// atomicWrite writes UTF-8 without BOM through a sibling temp file; an existing file is swapped with ReplaceFileW so
// it keeps its DACL.
func atomicWrite(file, content string) error {
	file = absPath(file)
	if err := noLinks(file); err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
		return err
	}
	temp := file + ".ssh-link-" + hex32()
	defer os.Remove(temp)
	if err := writeNew(temp, []byte(content)); err != nil {
		return err
	}
	return replaceFile(file, temp)
}

func writeNewWithMode(file string, content []byte, perm os.FileMode, beforeClose func(*os.File) error) error {
	f, err := os.OpenFile(file, os.O_WRONLY|os.O_CREATE|os.O_EXCL, perm)
	if err != nil {
		return err
	}
	if _, err := f.Write(content); err != nil {
		f.Close()
		return err
	}
	if beforeClose != nil {
		if err := beforeClose(f); err != nil {
			f.Close()
			return err
		}
	}
	return f.Close()
}

func writeNew(file string, content []byte) error {
	return writeNewWithMode(file, content, 0o644, nil)
}

func createNewMode(file, text string, perm os.FileMode) error {
	if err := noLinks(file); err != nil {
		return err
	}
	return writeNewWithMode(file, []byte(text), perm, nil)
}

func createNewReportFile(file, text string) error {
	full := absPath(file)
	if err := noLinks(full); err != nil {
		return err
	}
	return writeNewWithMode(full, []byte(text), 0o600, func(f *os.File) error {
		if err := finishReportFile(f, full); err != nil {
			_ = os.Remove(full)
			return err
		}
		return nil
	})
}

func createNew(file, text string) error {
	if err := noLinks(file); err != nil {
		return err
	}
	return writeNew(file, []byte(text))
}

// eolOf is the line terminator to use when adding lines to existing text: keep what the file uses; CRLF for a new
// file (C# default).
func eolOf(text string) string {
	if strings.Contains(text, "\r\n") || !strings.Contains(text, "\n") {
		return "\r\n"
	}
	return "\n"
}

func samePath(a, b string) bool {
	return a != "" && b != "" && strings.EqualFold(absPath(a), absPath(b))
}

func trimEOL(text string) string { return strings.TrimRight(text, "\r\n") }

type LastTest struct {
	Time      string     `json:"time"`
	Success   bool       `json:"success"`
	FirstFail *FirstFail `json:"firstFail,omitempty"`
}

type FirstFail struct {
	Stage  string `json:"Stage"`
	Detail string `json:"Detail"`
}

func loadTests(p Paths) map[string]*LastTest {
	data := map[string]*LastTest{}
	if text, err := readText(p.LastTests()); err == nil {
		_ = json.Unmarshal([]byte(text), &data)
	}
	return data
}

func saveTests(p Paths, data map[string]*LastTest) {
	_ = atomicWrite(p.LastTests(), Encode(data))
}

func recordTest(p Paths, alias string, r *Report) {
	data := loadTests(p)
	entry := &LastTest{Time: isoLocal(time.Now(), false), Success: r.Success()}
	if f := r.FirstFail(); f != nil {
		entry.FirstFail = &FirstFail{Stage: f.Stage, Detail: f.Detail}
	}
	data[strings.ToLower(alias)] = entry
	saveTests(p, data)
}

func moveTest(p Paths, from, to string) {
	data := loadTests(p)
	entry, ok := data[strings.ToLower(from)]
	if !ok {
		return
	}
	delete(data, strings.ToLower(from))
	data[strings.ToLower(to)] = entry
	saveTests(p, data)
}

func forgetTest(p Paths, alias string) {
	data := loadTests(p)
	if _, ok := data[strings.ToLower(alias)]; !ok {
		return
	}
	delete(data, strings.ToLower(alias))
	saveTests(p, data)
}
