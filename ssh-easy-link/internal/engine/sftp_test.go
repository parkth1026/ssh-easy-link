package engine

import (
	"bytes"
	"encoding/hex"
	"testing"
	"testing/iotest"
)

func TestSFTPVersion(t *testing.T) {
	for _, test := range []struct {
		name, packet string
		valid        bool
	}{
		{"v3", "000000050200000003", true},
		{"binary extension", "000000140200000003000000017800000006efbbbf20090d", true},
		{"EOF", "", false},
		{"banner", "68656c6c6f000000050200000003", false},
		{"short header", "000000", false},
		{"too short", "000000040200000003", false},
		{"oversized", "000100010200000003", false},
		{"truncated", "000000060200000003", false},
		{"bad type", "000000050100000003", false},
		{"bad version", "000000050201000003", false},
		{"missing extension data", "0000000a02000000030000000178", false},
		{"bad extension length", "000000090200000003ffffffff", false},
	} {
		t.Run(test.name, func(t *testing.T) {
			data, err := hex.DecodeString(test.packet)
			if err != nil {
				t.Fatal(err)
			}
			if got := readSFTPVersion(iotest.OneByteReader(bytes.NewReader(data))); got != test.valid {
				t.Fatalf("valid = %v", got)
			}
		})
	}
}

func TestSFTPOnlyForExplicitTest(t *testing.T) {
	t.Setenv("SSH_EASY_LINK_SSH", t.TempDir()+"/missing-ssh")
	for _, action := range []string{"link", "repair", "list", "test"} {
		e := Engine{Report: &Report{}}
		e.testSFTP(&Options{Role: "connect", Action: action}, []string{"sel-test"})
		if action != "test" {
			if len(e.Report.Rows) != 0 {
				t.Fatalf("%s unexpectedly reported an SFTP check", action)
			}
			continue
		}
		row := e.Report.FirstFail()
		if row == nil || row.Stage != "SFTP 子系统" || row.Remedy == nil {
			t.Fatal("missing SSH executable should produce an actionable SFTP failure")
		}
	}
}
