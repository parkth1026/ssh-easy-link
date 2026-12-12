package engine

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"time"
	"unicode"
)

type Result struct {
	ExitCode       int
	Stdout, Stderr string
}

type TimeoutError struct{ msg string }

func (e *TimeoutError) Error() string { return e.msg }

const quickCheckTimeout = 3 * time.Second

// procGroup owns a started child and every descendant it spawns (a Job Object on Windows).
type procGroup interface {
	kill()
	close()
}

// Runner runs subprocesses. Arguments are passed as a list, never through a shell (C# CommandRunner).
type Runner struct{}

// command runs script helpers (tests' fake programs) through node; everything else directly.
func command(file string, args []string) (string, []string, error) {
	ext := strings.ToLower(filepath.Ext(file))
	if ext != ".mjs" && ext != ".js" {
		return file, args, nil
	}
	node, err := exec.LookPath("node")
	if err != nil {
		return "", nil, fail("无法启动系统命令 %s：%s", filepath.Base(file), err.Error())
	}
	return node, append([]string{file}, args...), nil
}

func withEnv(extra map[string]string) []string {
	env := os.Environ()
	for k, v := range extra {
		env = append(env, k+"="+v) // exec keeps the last duplicate (case-insensitive on Windows)
	}
	return env
}

// jsTrim trims like String.prototype.trim (Unicode spaces and the BOM).
func jsTrim(s string) string {
	return strings.TrimFunc(s, func(r rune) bool { return unicode.IsSpace(r) || r == 0xFEFF })
}

// Run is non-interactive: stdin closed, no console window, stdout/stderr captured. At the timeout the whole process
// tree is ended.
func (rn Runner) Run(file string, args []string, timeout time.Duration, env map[string]string) (Result, error) {
	return rn.RunContext(context.Background(), file, args, timeout, env)
}

func (Runner) RunContext(ctx context.Context, file string, args []string, timeout time.Duration, env map[string]string) (Result, error) {
	exe, argv, err := command(file, args)
	if err != nil {
		return Result{}, err
	}
	cmd := exec.Command(exe, argv...)
	cmd.Env = withEnv(env)
	hideWindow(cmd)
	return collectContext(ctx, cmd, file, timeout)
}

// RunInteractive lets OpenSSH ask for the password on its own console: stdin/stderr stay attached, only
// stdout is captured. When this process has no console (GUI exe), Windows gives ssh.exe its own console window.
func (Runner) RunInteractive(file string, args []string, timeout time.Duration) (Result, error) {
	restore := saveConsoleModes()
	defer restore()
	exe, argv, err := command(file, args)
	if err != nil {
		return Result{}, err
	}
	cmd := exec.Command(exe, argv...)
	cmd.Env = os.Environ()
	if os.Stdin != nil {
		cmd.Stdin = os.Stdin
	}
	// Without a console os.Stderr is a nil *os.File; assigned as is, exec would hand ssh.exe a duplicate of this
	// process handle instead of NUL. Leave it unset so collect captures stderr.
	if os.Stderr != nil {
		cmd.Stderr = os.Stderr
	}
	return collect(cmd, file, timeout)
}

func collect(cmd *exec.Cmd, file string, timeout time.Duration) (Result, error) {
	return collectContext(context.Background(), cmd, file, timeout)
}

func collectContext(ctx context.Context, cmd *exec.Cmd, file string, timeout time.Duration) (Result, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return Result{}, err
	}
	var out, errOut bytes.Buffer
	cmd.Stdout = &out
	if cmd.Stderr == nil {
		cmd.Stderr = &errOut
	} else {
		cmd.Stderr = io.MultiWriter(cmd.Stderr, &errOut)
	}
	// A descendant that keeps our pipe open must not hold Wait forever once the child itself has exited.
	cmd.WaitDelay = 2 * time.Second
	group, err := startGroup(cmd)
	if err != nil {
		return Result{}, fail("无法启动系统命令 %s：%s", filepath.Base(file), err.Error())
	}
	var timedOut, canceled atomic.Bool
	done, killDone := make(chan struct{}), make(chan struct{})
	go func() {
		defer close(killDone)
		timer := time.NewTimer(max(timeout, 0))
		defer timer.Stop()
		select {
		case <-done:
		case <-ctx.Done():
			canceled.Store(true)
			group.kill()
		case <-timer.C:
			timedOut.Store(true)
			group.kill()
		}
	}()
	waitErr := cmd.Wait()
	close(done)
	<-killDone
	group.close()
	if canceled.Load() {
		return Result{ExitCode: -1, Stdout: jsTrim(out.String()), Stderr: jsTrim(errOut.String())}, ctx.Err()
	}
	if timedOut.Load() {
		return Result{}, &TimeoutError{fmt.Sprintf("%s 超时（%ss），已终止进程树。", filepath.Base(file), seconds(timeout))}
	}
	code := -1
	if cmd.ProcessState != nil {
		code = cmd.ProcessState.ExitCode()
	} else if waitErr != nil {
		return Result{}, fail("无法启动系统命令 %s：%s", filepath.Base(file), waitErr.Error())
	}
	return Result{ExitCode: code, Stdout: jsTrim(out.String()), Stderr: jsTrim(errOut.String())}, nil
}

// seconds prints a duration the way JS prints a number of seconds (3, 2.5).
func seconds(d time.Duration) string {
	return strings.TrimSuffix(strings.TrimRight(fmt.Sprintf("%.3f", d.Seconds()), "0"), ".")
}

func requireSuccess(r Result, err error, operation string) (Result, error) {
	if err != nil {
		return r, err
	}
	if r.ExitCode != 0 {
		return r, errors.New(jsTrim(operation + "：" + r.Stderr + " " + r.Stdout))
	}
	return r, nil
}

// Must runs a command and turns a non-zero exit code into an error labelled with the operation.
func (rn Runner) Must(operation, file string, args []string, timeout time.Duration, env map[string]string) (Result, error) {
	r, err := rn.Run(file, args, timeout, env)
	return requireSuccess(r, err, operation)
}
