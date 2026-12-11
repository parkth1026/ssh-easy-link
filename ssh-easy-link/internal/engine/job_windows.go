//go:build windows

package engine

import (
	"os/exec"
	"path/filepath"
	"strconv"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

func hideWindow(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NO_WINDOW}
}

var procNtResumeProcess = windows.NewLazySystemDLL("ntdll.dll").NewProc("NtResumeProcess")

type killJob struct{ handle windows.Handle }

type basicAccounting struct {
	TotalUserTime, TotalKernelTime, ThisPeriodTotalUserTime, ThisPeriodTotalKernelTime int64
	TotalPageFaultCount, TotalProcesses, ActiveProcesses, TotalTerminatedProcesses     uint32
}

// startGroup starts the child suspended, puts it into a kill-on-close Job Object, then lets it run, so no descendant
// can escape the job. If Windows refuses the job (a restrictive enclosing job), it falls back to taskkill /T.
func startGroup(cmd *exec.Cmd) (procGroup, error) {
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.CreationFlags |= windows.CREATE_SUSPENDED
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	pid := uint32(cmd.Process.Pid)
	process, err := windows.OpenProcess(windows.PROCESS_SET_QUOTA|windows.PROCESS_TERMINATE|windows.PROCESS_SUSPEND_RESUME, false, pid)
	if err != nil {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		return nil, err
	}
	defer windows.CloseHandle(process)
	job, jobErr := newKillJob(process)
	if status, _, _ := procNtResumeProcess.Call(uintptr(process)); status != 0 {
		if job != nil {
			job.close()
		}
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		return nil, windows.NTStatus(status)
	}
	if jobErr != nil {
		return treeKiller{pid}, nil
	}
	return job, nil
}

func newKillJob(process windows.Handle) (*killJob, error) {
	handle, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return nil, err
	}
	job := &killJob{handle}
	var limits windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION
	limits.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	if _, err := windows.SetInformationJobObject(handle, windows.JobObjectExtendedLimitInformation,
		uintptr(unsafe.Pointer(&limits)), uint32(unsafe.Sizeof(limits))); err != nil {
		job.close()
		return nil, err
	}
	if err := windows.AssignProcessToJobObject(handle, process); err != nil {
		job.close()
		return nil, err
	}
	return job, nil
}

func (j *killJob) active() uint32 {
	var info basicAccounting
	if err := windows.QueryInformationJobObject(j.handle, windows.JobObjectBasicAccountingInformation,
		uintptr(unsafe.Pointer(&info)), uint32(unsafe.Sizeof(info)), nil); err != nil {
		return 0
	}
	return info.ActiveProcesses
}

// kill ends every process in the job and waits (up to 1 s) until they are really gone.
func (j *killJob) kill() {
	_ = windows.TerminateJobObject(j.handle, 1)
	for until := time.Now().Add(time.Second); j.active() > 0 && time.Now().Before(until); {
		time.Sleep(5 * time.Millisecond)
	}
}

func (j *killJob) close() { windows.CloseHandle(j.handle) }

type treeKiller struct{ pid uint32 }

func (t treeKiller) kill() {
	kill := exec.Command(filepath.Join(system32(), "taskkill.exe"), "/T", "/F", "/PID", strconv.Itoa(int(t.pid)))
	hideWindow(kill)
	_ = kill.Run()
}

func (treeKiller) close() {}

// saveConsoleModes saves the console modes of stdin/stdout and returns a restore function (OpenSSH password prompts
// can leave echo off).
func saveConsoleModes() func() {
	type saved struct {
		handle windows.Handle
		mode   uint32
	}
	var modes []saved
	for _, id := range []uint32{windows.STD_INPUT_HANDLE, windows.STD_OUTPUT_HANDLE} {
		handle, err := windows.GetStdHandle(id)
		var mode uint32
		if err == nil && handle != 0 && windows.GetConsoleMode(handle, &mode) == nil {
			modes = append(modes, saved{handle, mode})
		}
	}
	return func() {
		for _, s := range modes {
			_ = windows.SetConsoleMode(s.handle, s.mode)
		}
	}
}
