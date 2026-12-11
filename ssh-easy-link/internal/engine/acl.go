package engine

import (
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

var sddlRights = map[string]uint32{
	"GA": 0x10000000, "GR": 0x80000000, "GW": 0x40000000, "GX": 0x20000000,
	"RC": 0x20000, "SD": 0x10000, "WD": 0x40000, "WO": 0x80000,
	"RP": 0x10, "WP": 0x20, "CC": 0x1, "DC": 0x2, "LC": 0x4, "SW": 0x8, "LO": 0x80, "DT": 0x40, "CR": 0x100,
	"FA": 0x1F01FF, "FR": 0x120089, "FW": 0x120116, "FX": 0x1200A0,
	"KA": 0xF003F, "KR": 0x20019, "KW": 0x20006, "KX": 0x20019,
}

const fullControl = 0x1F01FF

var hexRights = regexp.MustCompile(`(?i)^0x[0-9a-f]+$`)

func parseRights(text string) uint32 {
	var mask uint32
	if hexRights.MatchString(text) {
		v, _ := strconv.ParseUint(text[2:], 16, 32)
		mask = uint32(v)
	} else {
		for i := 0; i < len(text); i += 2 {
			end := min(i+2, len(text))
			mask |= sddlRights[strings.ToUpper(text[i:end])]
		}
	}
	// GENERIC_ALL on a file object maps to FILE_ALL_ACCESS.
	if mask&0x10000000 != 0 {
		mask |= fullControl
	}
	return mask
}

type ace struct {
	kind, sid string
	rights    uint32
}

type securityDescriptor struct {
	owner, group string
	aces         []ace
}

// splitAces splits "(…)(…)" honouring nested parentheses (conditional ACEs).
func splitAces(text string) []string {
	var aces []string
	depth, start := 0, -1
	for i := 0; i < len(text); i++ {
		switch text[i] {
		case '(':
			if depth == 0 {
				start = i + 1
			}
			depth++
		case ')':
			depth--
			if depth == 0 {
				aces = append(aces, text[start:i])
			}
		}
	}
	return aces
}

func parseSddl(sddl string, canonical func(string) string) securityDescriptor {
	type mark struct {
		tag byte
		at  int
	}
	var marks []mark
	depth := 0
	for i := 0; i < len(sddl); i++ {
		switch c := sddl[i]; {
		case c == '(':
			depth++
		case c == ')':
			depth--
		case depth == 0 && strings.IndexByte("OGDSM", c) >= 0 && i+1 < len(sddl) && sddl[i+1] == ':':
			marks = append(marks, mark{c, i})
		}
	}
	parts := map[byte]string{}
	for i, m := range marks {
		end := len(sddl)
		if i+1 < len(marks) {
			end = marks[i+1].at
		}
		parts[m.tag] = sddl[m.at+2 : end]
	}
	sd := securityDescriptor{}
	if o, ok := parts['O']; ok && o != "" {
		sd.owner = canonical(o)
	}
	if g, ok := parts['G']; ok && g != "" {
		sd.group = canonical(g)
	}
	for _, text := range splitAces(parts['D']) {
		fields := strings.Split(text, ";")
		field := func(i int) string {
			if i < len(fields) {
				return fields[i]
			}
			return ""
		}
		sd.aces = append(sd.aces, ace{kind: fields[0], rights: parseRights(field(2)), sid: canonical(field(5))})
	}
	return sd
}

const (
	sidAdmins = "S-1-5-32-544"
	sidSystem = "S-1-5-18"
)

func isElevated() bool {
	if localSandboxDir() != "" {
		switch os.Getenv("SSH_EASY_LINK_FAKE_ADMIN") {
		case "1":
			return true
		case "0":
			return false
		}
	}
	return realTokenIsElevated()
}

func requireAdmin() error {
	if !isElevated() {
		return usage(NeedAdminMessage).withCode("NEEDS_ADMIN")
	}
	return nil
}

func describeACL(file string) (securityDescriptor, error) {
	text, err := getSddl(file)
	if err != nil {
		return securityDescriptor{}, err
	}
	return parseSddl(text, canonicalSid), nil
}

// restoreACL puts back owner/group/DACL recorded in a backup; owner/group only when they differ (no restore
// privilege needed).
func restoreACL(file, recorded string) error {
	current, err := describeACL(file)
	if err != nil {
		return err
	}
	wanted := parseSddl(recorded, canonicalSid)
	return setSddl(file, recorded, wanted.owner != "" && wanted.owner != current.owner, wanted.group != "" && wanted.group != current.group)
}

func checkACL(file string, allowed, required []string, checkOwner bool) ([]string, error) {
	if posixModeModel {
		info, err := os.Lstat(file)
		if err != nil {
			return nil, err
		}
		if info.Mode().Perm()&0o077 != 0 {
			return []string{filepath.Base(file) + " 权限过宽"}, nil
		}
		return nil, nil
	}
	acl, err := describeACL(file)
	if err != nil {
		return nil, err
	}
	var found []string
	if checkOwner && !slices.Contains(allowed, acl.owner) {
		found = append(found, "所有者不符合预期")
	}
	for _, a := range acl.aces {
		if !slices.Contains(allowed, a.sid) || a.kind == "D" {
			found = append(found, "额外或拒绝 ACL："+a.sid)
		}
	}
	for _, sid := range required {
		if !slices.ContainsFunc(acl.aces, func(a ace) bool { return a.sid == sid && a.kind == "A" && a.rights&fullControl == fullControl }) {
			found = append(found, "缺少完全控制："+sid)
		}
	}
	return found, nil
}

func aclIssues(file string, allowed, required []string) ([]string, error) {
	return checkACL(file, allowed, required, true)
}

func daclIssues(file string, allowed, required []string) ([]string, error) {
	return checkACL(file, allowed, required, false)
}

func useWindowsSandboxDACLLock() bool {
	return localSandboxDir() != "" && !realTokenIsElevated() && supported && !posixModeModel
}

// setACL gives the file an owner and a protected DACL granting full control to exactly fullAccess, then verifies it.
func setACL(file, owner string, fullAccess []string, inherit bool) error {
	if err := noLinks(file); err != nil {
		return err
	}
	if posixModeModel {
		perm := os.FileMode(0o600)
		if inherit {
			perm = 0o700
		}
		if err := os.Chmod(file, perm); err != nil {
			return err
		}
		if err := maybeLchownPosixFile(file, owner); err != nil {
			return err
		}
		problems, err := aclIssues(file, fullAccess, fullAccess)
		if err != nil {
			return err
		}
		if len(problems) > 0 {
			return fail("ACL 复核失败：%s", strings.Join(problems, "；"))
		}
		return nil
	}
	flags := ""
	if inherit {
		flags = "OICI"
	}
	var b strings.Builder
	b.WriteString("O:" + owner + "D:P")
	for _, sid := range fullAccess {
		b.WriteString("(A;" + flags + ";FA;;;" + sid + ")")
	}
	current, err := describeACL(file)
	if err != nil {
		return err
	}
	if err := setSddl(file, b.String(), current.owner != owner, false); err != nil {
		return err
	}
	problems, err := aclIssues(file, fullAccess, fullAccess)
	if err != nil {
		return err
	}
	if len(problems) > 0 {
		return fail("ACL 复核失败：%s", strings.Join(problems, "；"))
	}
	return nil
}

// ownerTrio is me + Administrators + SYSTEM, the only principals allowed on our files.
func ownerTrio() ([]string, error) {
	me, err := currentUserSid()
	if err != nil {
		return nil, err
	}
	return []string{me, sidAdmins, sidSystem}, nil
}

func ownerOnly(file string) error {
	trio, err := ownerTrio()
	if err != nil {
		return err
	}
	return setACL(file, trio[0], trio, false)
}

func grantOwnerTrioDACL(file string) error {
	if err := noLinks(file); err != nil {
		return err
	}
	if posixModeModel {
		return os.Chmod(file, 0o600)
	}
	trio, err := ownerTrio()
	if err != nil {
		return err
	}
	var b strings.Builder
	b.WriteString("D:P")
	for _, sid := range trio {
		b.WriteString("(A;;FA;;;" + sid + ")")
	}
	return setSddl(file, b.String(), false, false)
}

func lockAuthorizedKeysACL(file string) error {
	if err := noLinks(file); err != nil {
		return err
	}
	if !supported {
		return nil
	}
	if posixModeModel {
		me, _ := currentUserSid()
		return setACL(file, me, nil, false)
	}
	allowed := []string{sidAdmins, sidSystem}
	if !strings.EqualFold(filepath.Base(file), "administrators_authorized_keys") {
		trio, err := ownerTrio()
		if err != nil {
			return err
		}
		return setACL(file, trio[0], trio, false)
	}
	if !useWindowsSandboxDACLLock() {
		return setACL(file, sidAdmins, allowed, false)
	}
	sddl := "D:P(A;;FA;;;" + sidAdmins + ")(A;;FA;;;" + sidSystem + ")"
	if err := setSddl(file, sddl, false, false); err != nil {
		return err
	}
	problems, err := daclIssues(file, allowed, allowed)
	if err != nil {
		return err
	}
	if len(problems) > 0 {
		return fail("ACL 复核失败：%s", strings.Join(problems, "；"))
	}
	return nil
}
