//go:build !windows

package engine

import (
	"context"
	"os"
	"path/filepath"
	"syscall"
)

func runShellExecuteElevated(context.Context, string, []string) error {
	return errUnsupported
}

func finishReportFile(f *os.File, reportPath string) error {
	if err := f.Chmod(0o600); err != nil {
		return err
	}
	if os.Geteuid() != 0 {
		return nil
	}
	info, err := os.Lstat(filepath.Dir(reportPath))
	if err != nil {
		return nil
	}
	st, ok := info.Sys().(*syscall.Stat_t)
	if !ok || st == nil {
		return nil
	}
	return f.Chown(int(st.Uid), int(st.Gid))
}
