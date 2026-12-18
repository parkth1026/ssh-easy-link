package engine

import (
	"crypto/sha256"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

func readInventory(paths Paths) ([]*hostRecord, error) {
	e := New(paths)
	text, err := e.configText()
	if err != nil {
		return nil, err
	}
	trust, err := e.knownHostsText()
	if err != nil {
		return nil, err
	}
	tests := loadLastTests(paths)
	var records []*hostRecord
	hosts, config := parseHostInventory(text, e.where())
	keys := map[string]string{}
	for _, h := range hosts {
		r := &hostRecord{target: h}
		r.PublicHost = PublicHost{h.Alias, h.IP, h.Port, h.User, h.OS, h.Managed, tests[strings.ToLower(h.Alias)]}
		digest := sha256.New()
		fmt.Fprintf(digest, "%q %d %q %t %q %q", h.IP, h.Port, deref(h.User), h.Managed, deref(h.OS), h.File)
		var keyPaths []string
		var trustIDs []string
		var aliasSet, keySet bool
		config.walkIdentity(strings.ToLower(h.Alias), definite, make(map[*parsedConfig]applicability), func(d *directive, active applicability) {
			fmt.Fprintf(digest, " %q=%q", d.key, d.value)
			if len(d.args) == 0 {
				return
			}
			value := d.args[0]
			switch d.key {
			case "hostkeyalias":
				if !aliasSet && value != "" {
					trustIDs = append(trustIDs, value)
					aliasSet = active == definite
				}
			case "identityfile":
				keyPaths = append(keyPaths, e.identityOf(&HostEntry{IdentityFile: &value}))
				keySet = keySet || active == definite
			}
		})
		if !keySet {
			keyPaths = append(keyPaths, paths.DefaultKey())
		}
		for _, key := range keyPaths {
			for _, file := range []string{key, key + ".pub", key + "-cert.pub"} {
				if _, ok := keys[file]; !ok {
					keys[file] = keyVersion(file)
				}
				fmt.Fprintf(digest, " %q %q", file, keys[file])
			}
		}
		if !aliasSet {
			trustIDs = append(trustIDs, h.HostID())
		}
		for _, id := range trustIDs {
			fmt.Fprintf(digest, " trust=%q", id)
			for _, entry := range entriesFor(trust, id) {
				fmt.Fprintf(digest, " %q %q %q", entry.marker, entry.keyType, entry.keyBlob)
			}
		}
		copy(r.identity[:], digest.Sum(nil))
		records = append(records, r)
	}
	return records, nil
}

func keyVersion(path string) string {
	info, err := os.Stat(path)
	if err != nil {
		return "missing"
	}
	if !info.Mode().IsRegular() || info.Size() > 1<<20 || noLinks(path) != nil {
		return fmt.Sprint(info.Mode(), info.Size(), info.ModTime())
	}
	f, err := os.Open(path)
	if err != nil {
		return "unreadable"
	}
	defer f.Close()
	hash := sha256.New()
	fmt.Fprint(hash, info.Mode())
	if _, err = io.Copy(hash, io.LimitReader(f, 1<<20)); err != nil {
		return "unreadable"
	}
	return string(hash.Sum(nil))
}

type applicability uint8

const (
	inactive applicability = iota
	possible
	definite
)

func (p *parsedConfig) walkIdentity(alias string, scope applicability, seen map[*parsedConfig]applicability, emit func(*directive, applicability)) {
	if seen[p] >= scope {
		return
	}
	seen[p] = scope
	active := scope
	for _, d := range p.directives {
		switch d.key {
		case "host":
			active = inactive
			if matchesAlias(alias, d.args) {
				active = scope
			}
			continue
		case "match":
			active = min(scope, matchScope(alias, d.args))
		}
		if active == inactive {
			continue
		}
		emit(d, active)
		for _, child := range d.included {
			child.walkIdentity(alias, active, seen, emit)
		}
	}
}

func matchesAlias(alias string, patterns []string) bool {
	matched := false
	for _, pat := range patterns {
		if strings.HasPrefix(pat, "#") {
			break
		}
		pattern, negated := strings.CutPrefix(pat, "!")
		if ok, _ := filepath.Match(strings.ToLower(pattern), alias); ok {
			if negated {
				return false
			}
			matched = true
		}
	}
	return matched
}

// A dynamic condition may select an alias, but cannot rule out later choices.
func matchScope(alias string, args []string) applicability {
	result := definite
	for len(args) > 0 {
		name, negated := strings.CutPrefix(strings.ToLower(args[0]), "!")
		args = args[1:]
		if strings.HasPrefix(name, "#") {
			break
		}
		switch name {
		case "all":
			if negated {
				return inactive
			}
		case "canonical", "final":
			result = possible
		case "originalhost":
			if len(args) == 0 {
				return possible
			}
			if matchesAlias(alias, strings.Split(args[0], ",")) == negated {
				return inactive
			}
			args = args[1:]
		case "exec", "host", "user", "localuser", "localnetwork", "tagged", "command":
			if len(args) == 0 {
				return possible
			}
			result = possible
			args = args[1:]
		default:
			return possible
		}
	}
	return result
}
