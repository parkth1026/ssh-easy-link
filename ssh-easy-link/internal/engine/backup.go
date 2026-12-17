package engine

// v2 backups (C# Backup.cs): per change a directory under <data>\backups holding manifest.json and N.bin copies of
// the original bytes, with owner/DACL (SDDL) and SHA256 per file. The fields What and Created are additive; the C#
// version ignores unknown fields, so both programs can still restore each other's backups.

import (
	"bytes"
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

type manifestFile struct {
	Path    string  `json:"Path"`
	Existed bool    `json:"Existed"`
	Copy    string  `json:"Copy"`
	Sddl    *string `json:"Sddl,omitempty"`
	Sha256  *string `json:"Sha256,omitempty"`
}

type manifest struct {
	MachinePath  *machinePathChange `json:"MachinePath,omitempty"`
	PathCheck    string             `json:"PathCheck,omitempty"`
	Version      int                `json:"Version"`
	Machine      string             `json:"Machine"`
	OperatorSid  string             `json:"OperatorSid"`
	Purpose      string             `json:"Purpose"`
	What         string             `json:"What"`
	Created      string             `json:"Created"`
	Files        []manifestFile     `json:"Files"`
	CreatedRules []string           `json:"CreatedRules"`
	Notes        []string           `json:"Notes"`
}

type snapshot struct {
	directory string
	manifest  manifest
}

const stampLayout = "20060102-150405"

func newSnapshot(p Paths, purpose, what string) (*snapshot, error) {
	now := time.Now()
	s := &snapshot{directory: filepath.Join(p.Backups(), now.Format(stampLayout)+"-"+hex32())}
	if err := noLinks(s.directory); err != nil {
		return nil, err
	}
	if err := os.MkdirAll(p.Data, 0o700); err != nil {
		return nil, err
	}
	_ = maybeLchownPosixFile(p.Data, "")
	if err := os.MkdirAll(p.Backups(), 0o700); err != nil {
		return nil, err
	}
	_ = maybeLchownPosixFile(p.Backups(), "")
	if err := os.MkdirAll(s.directory, 0o700); err != nil {
		return nil, err
	}
	trio, err := ownerTrio()
	if err != nil {
		return nil, err
	}
	// Backup contents must not inherit arbitrary access from the parent folder.
	if err := setACL(s.directory, trio[0], trio, true); err != nil {
		return nil, err
	}
	s.manifest = manifest{Version: 2, Machine: machineName(), OperatorSid: trio[0], Purpose: purpose, What: cmp.Or(what, purpose),
		Created: isoLocal(now, true), Files: []manifestFile{}, CreatedRules: []string{}, Notes: []string{}}
	return s, s.save()
}

func (s *snapshot) save() error {
	return atomicWrite(filepath.Join(s.directory, "manifest.json"), Encode(s.manifest))
}

func (s *snapshot) note(text string) error {
	s.manifest.Notes = append(s.manifest.Notes, text)
	return s.save()
}

func (s *snapshot) track(file string) error {
	file = absPath(file)
	if err := noLinks(file); err != nil {
		return err
	}
	if slices.ContainsFunc(s.manifest.Files, func(f manifestFile) bool { return samePath(f.Path, file) }) {
		return nil
	}
	entry := manifestFile{Path: file, Copy: fmt.Sprintf("%d.bin", len(s.manifest.Files))}
	var content []byte
	var preSddl string
	var err error
	if useWindowsSandboxDACLLock() {
		sandboxKeyMu.Lock()
		content, err = os.ReadFile(file)
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			origSddl, sErr := getSddl(file)
			if sErr != nil {
				sandboxKeyMu.Unlock()
				return err
			}
			if uErr := grantOwnerTrioDACL(file); uErr != nil {
				sandboxKeyMu.Unlock()
				return err
			}
			content, err = os.ReadFile(file)
			relockErr := setSddl(file, origSddl, false, false)
			if err == nil {
				if relockErr != nil {
					sandboxKeyMu.Unlock()
					return relockErr
				}
				preSddl = origSddl
			}
		} else if err == nil {
			preSddl, err = getSddl(file)
		}
		sandboxKeyMu.Unlock()
	} else {
		content, err = os.ReadFile(file)
		if err == nil {
			preSddl, err = getSddl(file)
		}
	}
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if err == nil {
		entry.Existed = true
		sddl := preSddl
		copyPath := filepath.Join(s.directory, entry.Copy)
		if err := os.WriteFile(copyPath, content, 0o600); err != nil {
			return err
		}
		if posixModeModel {
			if err := maybeLchownPosixFile(copyPath, s.manifest.OperatorSid); err != nil {
				return err
			}
		}
		sum := sha256Hex(content)
		entry.Sddl, entry.Sha256 = &sddl, &sum
	}
	s.manifest.Files = append(s.manifest.Files, entry)
	return s.save()
}

var (
	windowsAbs = regexp.MustCompile(`^[a-zA-Z]:\\|^\\\\`)
	copyName   = regexp.MustCompile(`^\d+\.bin$`)
)

func isBackupAbsPath(p string) bool {
	if localSandboxDir() != "" {
		return strings.HasPrefix(p, "/") || windowsAbs.MatchString(p)
	}
	if posixModeModel {
		return strings.HasPrefix(p, "/")
	}
	return windowsAbs.MatchString(p)
}

func validateManifest(m *manifest, dir string) error {
	me, err := currentUserSid()
	if err != nil {
		return err
	}
	if m.Version != 2 || m.Machine != machineName() || m.OperatorSid != me {
		return errors.New("备份版本、所属电脑或操作员不匹配。")
	}
	if m.Files == nil || m.CreatedRules == nil {
		return errors.New("备份条目无效。")
	}
	if (m.Purpose == "repair-sftp") != (m.MachinePath != nil) || m.MachinePath != nil && (len(m.Files) != 0 || len(m.CreatedRules) != 0 || !m.MachinePath.valid() || m.PathCheck != machinePathBinding(*m.MachinePath)) {
		return errors.New("备份条目无效。")
	}
	unique := map[string]bool{}
	for _, f := range m.Files {
		if err := noLinks(f.Path); err != nil {
			return err
		}
		if !isBackupAbsPath(f.Path) {
			return errors.New("备份路径必须为绝对路径。")
		}
		if !copyName.MatchString(f.Copy) {
			return errors.New("备份条目无效。")
		}
		bin := filepath.Join(dir, f.Copy)
		if err := noLinks(bin); err != nil {
			return err
		}
		if f.Existed {
			content, err := os.ReadFile(bin)
			if err != nil || f.Sha256 == nil || sha256Hex(content) != *f.Sha256 {
				return errors.New("备份不完整或字节校验失败。")
			}
			if f.Sddl == nil {
				return errors.New("备份缺少 ACL。")
			}
		}
		if f.Sddl != nil && !validSddl(*f.Sddl) {
			return errors.New("备份 ACL 无法解析。")
		}
		unique[strings.ToLower(absPath(f.Path))] = true
	}
	if len(unique) != len(m.Files) {
		return errors.New("备份包含重复路径。")
	}
	return nil
}

// restoreFiles puts back the original bytes (no text conversion) and owner/DACL; files that did not exist are
// deleted again.
func restoreFiles(m *manifest, dir string) error {
	if err := validateManifest(m, dir); err != nil {
		return err
	}
	useSandboxLock := useWindowsSandboxDACLLock()
	if useSandboxLock {
		sandboxKeyMu.Lock()
		defer sandboxKeyMu.Unlock()
	}
	for _, f := range m.Files {
		if !f.Existed {
			if useSandboxLock && exists(f.Path) {
				origSddl, sErr := getSddl(f.Path)
				if sErr == nil {
					if uErr := grantOwnerTrioDACL(f.Path); uErr != nil {
						return uErr
					}
				}
				if err := os.Remove(f.Path); err != nil && !errors.Is(err, os.ErrNotExist) {
					if sErr == nil {
						_ = setSddl(f.Path, origSddl, false, false)
					}
					return err
				}
				continue
			}
			if err := os.Remove(f.Path); err != nil && !errors.Is(err, os.ErrNotExist) {
				return err
			}
			continue
		}
		if err := os.MkdirAll(filepath.Dir(f.Path), 0o755); err != nil {
			return err
		}
		content, err := os.ReadFile(filepath.Join(dir, f.Copy))
		if err != nil {
			return err
		}
		var origSddl string
		unlocked := false
		if useSandboxLock && exists(f.Path) {
			origSddl, err = getSddl(f.Path)
			if err != nil {
				return err
			}
			if err := grantOwnerTrioDACL(f.Path); err != nil {
				return err
			}
			unlocked = true
		}
		if err := os.WriteFile(f.Path, content, 0o644); err != nil {
			if unlocked {
				_ = setSddl(f.Path, origSddl, false, false)
			}
			return err
		}
		if err := restoreACL(f.Path, *f.Sddl); err != nil {
			if unlocked {
				_ = setSddl(f.Path, origSddl, false, false)
			}
			return err
		}
	}
	return nil
}

func readManifest(file string) (*manifest, error) {
	text, err := readText(file)
	if err != nil {
		return nil, err
	}
	var m manifest
	if err := json.Unmarshal([]byte(text), &m); err != nil {
		return nil, fail("备份 manifest 无法解析：%s", err.Error())
	}
	if m.MachinePath != nil || strings.Contains(strings.ToLower(text), `"machinepath"`) {
		var compact, canonical bytes.Buffer
		if json.Compact(&compact, []byte(text)) != nil || json.Compact(&canonical, []byte(Encode(m))) != nil || !bytes.Equal(compact.Bytes(), canonical.Bytes()) {
			return nil, errors.New("备份条目无效。")
		}
	}
	return &m, nil
}

// BackupItem is one entry of `backups` and the web API.
type BackupItem struct {
	ID         string   `json:"id"`
	Time       string   `json:"time"`
	What       *string  `json:"what"`
	Format     int      `json:"format"`
	Files      []string `json:"files"`
	Restorable bool     `json:"restorable"`
	Manifest   string   `json:"manifest"`
}

func timeFromID(id string) (string, bool) {
	if len(id) < len(stampLayout) {
		return "", false
	}
	t, err := time.ParseInLocation(stampLayout, id[:len(stampLayout)], time.Local)
	if err != nil {
		return "", false
	}
	return isoLocal(t, false), true
}

// numberOf is JS Number(v) for a manifest Version (NaN → 0).
func numberOf(v any) int {
	switch x := v.(type) {
	case float64:
		return int(x)
	case string:
		n, _ := strconv.Atoi(strings.TrimSpace(x))
		return n
	}
	return 0
}

// listBackups lists newest first. v1 (old script) backups are listed but marked not restorable.
func listBackups(p Paths) []BackupItem {
	ids, err := os.ReadDir(p.Backups())
	if err != nil {
		return []BackupItem{}
	}
	home := strings.ToLower(p.Home)
	show := func(file string) string {
		if file == "" {
			return ""
		}
		if strings.HasPrefix(strings.ToLower(file), home+string(filepath.Separator)) {
			rel, _ := filepath.Rel(p.Home, file)
			return "~/" + strings.ReplaceAll(rel, `\`, "/")
		}
		base := filepath.Base(file)
		if strings.EqualFold(base, "sshd_config") {
			return "sshd_config"
		}
		if strings.EqualFold(base, "administrators_authorized_keys") {
			return "administrators_authorized_keys"
		}
		return file
	}
	type sortable struct {
		at   time.Time
		item BackupItem
	}
	var items []sortable
	for _, d := range ids {
		id := d.Name()
		dir := filepath.Join(p.Backups(), id)
		manifestPath := filepath.Join(dir, "manifest.json")
		info, err := os.Stat(manifestPath)
		if err != nil {
			continue
		}
		var raw map[string]any
		text, err := readText(manifestPath)
		if err == nil {
			_ = json.Unmarshal([]byte(text), &raw)
		}
		format := numberOf(raw["Version"])
		if format == 0 {
			format = 1
		}
		restorable := false
		if raw != nil && format == 2 {
			if m, err := readManifest(manifestPath); err == nil {
				restorable = validateManifest(m, dir) == nil
			}
		}
		fallback, ok := timeFromID(id)
		if !ok {
			fallback = isoLocal(info.ModTime(), false)
		}
		when := fallback
		if created, ok := raw["Created"].(string); ok {
			when = created
		}
		stamp, err := time.Parse(time.RFC3339Nano, when)
		if err != nil {
			stamp, _ = time.Parse(time.RFC3339Nano, fallback)
		}
		// Older backups only recorded seconds; recover the fraction from their directory's original creation time
		// when available.
		if stamp.Nanosecond() == 0 {
			if dirInfo, err := os.Stat(dir); err == nil {
				if born, ok := birthTime(dirInfo); ok && born.Unix() == stamp.Unix() {
					stamp = born
				}
			}
		}
		item := BackupItem{ID: id, Time: when, Format: format, Files: []string{}, Restorable: restorable, Manifest: manifestPath}
		if format == 2 {
			for _, key := range []string{"What", "Purpose"} {
				if s, ok := raw[key].(string); ok {
					item.What = &s
					break
				}
			}
		}
		if raw["MachinePath"] != nil {
			item.Files = append(item.Files, "Windows Machine Path")
		}
		files, _ := raw["Files"].([]any)
		for _, f := range files {
			obj, _ := f.(map[string]any)
			path := ""
			if v, ok := pick(obj, "Path"); ok {
				path = fmt.Sprint(v)
			}
			if shown := show(path); shown != "" {
				item.Files = append(item.Files, shown)
			}
		}
		items = append(items, sortable{stamp, item})
	}
	slices.SortStableFunc(items, func(a, b sortable) int {
		return cmp.Or(b.at.Compare(a.at), cmp.Compare(b.item.ID, a.item.ID))
	})
	out := make([]BackupItem, len(items))
	for i, s := range items {
		out[i] = s.item
	}
	return out
}
