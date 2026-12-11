//go:build !windows

package engine

import "context"

func runShellExecuteElevated(context.Context, string, []string) error {
	return errUnsupported
}
