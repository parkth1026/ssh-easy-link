//go:build windows

package web

import (
	"errors"
	"os"

	"golang.org/x/sys/windows"
)

const exclusiveShareMode = 0

func tryLockInstance(lockPath string) (func(), bool, error) {
	p, err := windows.UTF16PtrFromString(lockPath)
	if err != nil {
		return nil, false, err
	}
	handle, err := windows.CreateFile(
		p,
		windows.GENERIC_READ|windows.GENERIC_WRITE,
		exclusiveShareMode,
		nil,
		windows.OPEN_ALWAYS,
		windows.FILE_ATTRIBUTE_NORMAL|windows.FILE_FLAG_OPEN_REPARSE_POINT,
		0,
	)
	if err != nil {
		if errors.Is(err, windows.ERROR_ACCESS_DENIED) {
			if st, statErr := os.Lstat(lockPath); statErr == nil && !st.Mode().IsRegular() {
				return nil, false, errors.New("实例锁文件不是普通文件。")
			}
			return nil, false, nil
		}
		if errors.Is(err, windows.ERROR_SHARING_VIOLATION) || errors.Is(err, windows.ERROR_LOCK_VIOLATION) {
			return nil, false, nil
		}
		return nil, false, err
	}
	var info windows.ByHandleFileInformation
	if err := windows.GetFileInformationByHandle(handle, &info); err != nil {
		_ = windows.CloseHandle(handle)
		return nil, false, err
	}
	if info.FileAttributes&(windows.FILE_ATTRIBUTE_DIRECTORY|windows.FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
		_ = windows.CloseHandle(handle)
		return nil, false, errors.New("实例锁文件不是普通文件。")
	}
	released := false
	release := func() {
		if released {
			return
		}
		released = true
		_ = windows.CloseHandle(handle)
		_ = os.Remove(lockPath)
	}
	return release, true, nil
}

func openRegularNoFollow(filePath string) (*os.File, error) {
	p, err := windows.UTF16PtrFromString(filePath)
	if err != nil {
		return nil, err
	}
	handle, err := windows.CreateFile(
		p,
		windows.GENERIC_READ,
		windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE,
		nil,
		windows.OPEN_EXISTING,
		windows.FILE_ATTRIBUTE_NORMAL|windows.FILE_FLAG_OPEN_REPARSE_POINT,
		0,
	)
	if err != nil {
		return nil, err
	}
	var info windows.ByHandleFileInformation
	if err := windows.GetFileInformationByHandle(handle, &info); err != nil {
		_ = windows.CloseHandle(handle)
		return nil, err
	}
	if info.FileAttributes&(windows.FILE_ATTRIBUTE_DIRECTORY|windows.FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
		_ = windows.CloseHandle(handle)
		return nil, errors.New("不是普通文件。")
	}
	return os.NewFile(uintptr(handle), filePath), nil
}
