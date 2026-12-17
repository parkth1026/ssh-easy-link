//go:build !windows

package engine

func (e *Engine) windowsSFTP(*Options) (sftpState, error) { return sftpState{}, errUnsupported }
func conflictingSFTP(string) bool                         { return true }
func writeMachinePath(machinePathChange) error            { return errUnsupported }
