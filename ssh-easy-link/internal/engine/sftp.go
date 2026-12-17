package engine

import (
	"encoding/binary"
	"io"
	"os/exec"
	"time"
)

func (e *Engine) testSFTP(o *Options, strict []string) {
	if o.Action != "test" {
		return
	}
	last := len(strict) - 1
	args := with(strict[:last], "-o", "StdinNull=no", "-T", "-s", strict[last], "sftp")
	if reason := probeSFTP(args, 10*time.Second); reason != "" {
		e.Report.Add("SFTP 子系统", "FAIL", reason, "请检查对方 sshd 的 Subsystem sftp 配置、服务程序路径和日志。若对方使用 Windows，请在对方电脑运行 accept repair-sftp --json 预览。")
		return
	}
	e.Report.Add("SFTP 子系统", "PASS", "SFTP v3 握手成功，未测试写入权限。", "")
}

func probeSFTP(args []string, timeout time.Duration) string {
	const startFailure = "无法启动 SSH 子进程。"
	ssh, err := findTool("ssh")
	if err != nil {
		return startFailure
	}
	exe, argv, err := command(ssh, args)
	if err != nil {
		return startFailure
	}
	cmd := exec.Command(exe, argv...)
	cmd.Env = withEnv(sshEnv)
	hideWindow(cmd)
	in, err := cmd.StdinPipe()
	if err != nil {
		return startFailure
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		in.Close()
		return startFailure
	}
	group, err := startGroup(cmd)
	if err != nil {
		return startFailure
	}
	defer group.close()
	killed := make(chan struct{})
	timer := time.AfterFunc(timeout, func() {
		group.kill()
		out.Close()
		close(killed)
	})
	_, writeErr := in.Write([]byte{0, 0, 0, 5, 1, 0, 0, 0, 3})
	valid := writeErr == nil && readSFTPVersion(out)
	in.Close()
	waitErr := cmd.Wait()
	if !timer.Stop() {
		<-killed
		return "SFTP 握手或退出超时。"
	}
	if waitErr != nil {
		return "SSH 子进程异常退出，SFTP 检查失败。"
	}
	if !valid {
		return "未收到有效的 SFTP v3 VERSION 帧。"
	}
	return ""
}

func readSFTPVersion(r io.Reader) bool {
	var header [4]byte
	if _, err := io.ReadFull(r, header[:]); err != nil {
		return false
	}
	size := binary.BigEndian.Uint32(header[:])
	if size < 5 || size > 64<<10 {
		return false
	}
	frame := make([]byte, size)
	if _, err := io.ReadFull(r, frame); err != nil || frame[0] != 2 || binary.BigEndian.Uint32(frame[1:]) != 3 {
		return false
	}
	// VERSION extensions are pairs of length-prefixed name and data strings.
	for rest := frame[5:]; len(rest) > 0; {
		for range 2 {
			if len(rest) < 4 {
				return false
			}
			n := binary.BigEndian.Uint32(rest)
			if n > uint32(len(rest)-4) {
				return false
			}
			rest = rest[4+n:]
		}
	}
	return true
}
