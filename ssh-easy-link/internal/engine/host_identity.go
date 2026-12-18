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
	hosts, configs := parseHostInventory(text, e.where())
	keys := map[string]string{}
	for _, h := range hosts {
		r := &hostRecord{target: h}
		r.PublicHost = PublicHost{h.Alias, h.IP, h.Port, h.User, h.OS, h.Managed, tests[strings.ToLower(h.Alias)]}
		digest := sha256.New()
		fmt.Fprintf(digest, "%q %d %q %t %q %q", h.IP, h.Port, deref(h.User), h.Managed, deref(h.OS), h.File)
		var keyPaths []string
		var hostKeyAlias string
		for _, p := range configs {
			active := true
			for _, line := range p.lines {
				d := parseDirective(line.text)
				if d == nil {
					continue
				}
				if d.key == "host" {
					active = false
					for _, pat := range splitArgs(d.value) {
						match, _ := filepath.Match(strings.ToLower(strings.TrimPrefix(pat, "!")), strings.ToLower(h.Alias))
						if match {
							active = !strings.HasPrefix(pat, "!")
							if !active {
								break
							}
						}
					}
					continue
				}
				if d.key == "match" {
					active = true
				}
				if !active {
					continue
				}
				fmt.Fprintf(digest, " %q=%q", d.key, d.value)
				if d.key == "hostkeyalias" && hostKeyAlias == "" {
					hostKeyAlias = firstArg(d.value)
				}
				if d.key == "identityfile" {
					value := firstArg(d.value)
					keyPaths = append(keyPaths, e.identityOf(&HostEntry{IdentityFile: &value}))
				}
			}
		}
		if len(keyPaths) == 0 {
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
		if hostKeyAlias == "" {
			hostKeyAlias = h.HostID()
		}
		for _, entry := range entriesFor(trust, hostKeyAlias) {
			fmt.Fprintf(digest, " %q %q %q", entry.marker, entry.keyType, entry.keyBlob)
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
