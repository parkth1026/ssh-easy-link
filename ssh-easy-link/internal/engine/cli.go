package engine

import (
	"cmp"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

var Help = Product + " " + Version + ` — 把两台电脑用 SSH 连起来（引擎与 windows-ssh-link 2.1 同一套行为）
` + Product + `                          启动本机回环网页界面（127.0.0.1 随机端口）
` + Product + ` <connect|accept> <action> [选项]

推荐两步（全程只输一次密码）：
  accept serve [--port 22] [--peer-ip IP]        被连接端管理员：安装/启动系统 sshd，修复失效 ListenAddress
  connect link --host IP --user NAME [--alias NAME] [--fingerprint SHA256:...]
                                                 发起端：密码登录一次，写入公钥/known_hosts/config 并免密复测

管理已保存的连接（发起端）：
  connect list [--check]                         列出 ~/.ssh/config 里的全部连接；--check 并发快速检查（每台 3 秒）
  connect test --alias A                         完整测试一台：ssh -G、TCP、主机校验、公钥认证、whoami/hostname、SFTP 握手（不测试写入）
  connect rename --alias A --new-alias B         改名（受管连接）
  connect edit --alias A [--host IP] [--port N] [--user NAME] [--fingerprint SHA256:...]
  connect retrust --alias A --fingerprint SHA256:...   对方重装系统后重新信任新指纹
  connect repair --alias A                       免密失效时重新放一次钥匙（再输一次密码）
  connect remove --alias A [--revoke-remote]     删除连接；--revoke-remote 先收回对方电脑上的钥匙
  connect adopt --alias A                        把手写的 Host 交给本程序管理（原内容一行不改）
  backups                                        列出本工具做过的备份（新的在前）

管理本机被连接端（accept）：
  accept status                                  查看本机 SSH 服务、端口、密码登录、来源范围与授权钥匙
  accept stop                                    停止本机 SSH 服务
  accept autostart --enabled true|false          开关本机 SSH 服务开机自启
  accept password-login --enabled true|false     开关本机密码登录（零钥匙时拒绝关闭）
  accept firewall [--peer-ip IP,...]             更新防火墙允许连入的来源 IP（留空表示同网络任何电脑）
  accept port --port N                           修改本机 SSH 端口、放行防火墙并重启服务
  accept setup --public-key-file key.pub         添加一把授权公钥并修复权限
  accept repair-sftp [--user U --peer-ip IP]     检查 Windows SFTP，仅补齐系统 Path
  accept revoke --fingerprint SHA256:...         删除一把授权公钥并修复权限

进阶（不允许密码登录时，手工交接公钥与目标文件）：
  connect check | connect keygen --no-passphrase | connect agent
  accept check --peer-ip IP --user NAME
  accept setup --peer-ip IP --user NAME --public-key-file controller.pub
  accept export --peer-ip IP --user NAME --local-ip IP --alias NAME --out-file target.json
  connect trust --target-file target.json --fingerprint SHA256:完整指纹
  connect setup --target-file target.json
  connect test --target-file target.json [--check-codex]  SFTP 握手（不测试写入）
  <connect|accept> restore --manifest <本机备份 manifest.json>

  --apply             执行变更；改动类命令默认只出计划（每步一行 PLAN）
  --key-path PATH     发起端私钥；默认 ~/.ssh/id_ed25519_ssh_link
  --json              结构化输出，SchemaVersion=2
  --lang zh|en        输出语言（默认 zh，也可用环境变量 SSH_EASY_LINK_LANG=zh|en）
  --report-file PATH  新建诊断报告，不覆盖已有文件
  --help / --version

退出码：0=无 FAIL；1=失败；2=仅计划，未执行。Executed=false 不代表成功。WARN/UNKNOWN 仍需核实。`

var colors = map[string]int{"PASS": 32, "WARN": 33, "FAIL": 31, "PLAN": 36, "INFO": 36, "SKIP": 33, "UNKNOWN": 33}

const genericRemedy = "按首个失败层级处理；详见 SKILL.md「按状态选下一步」。若已开始变更，核对 Backup 和回退结果。"

func checkReportFile(file string) error {
	full := absPath(file)
	if err := noLinks(full); err != nil {
		return err
	}
	if exists(full) {
		return errors.New("报告文件已存在，不覆盖；请选择新文件名。")
	}
	if !exists(filepath.Dir(full)) {
		return errors.New("报告父目录不存在。")
	}
	return nil
}

func execute(e *Engine, o *Options) {
	err := func() (err error) {
		defer func() {
			if p := recover(); p != nil {
				err = fmt.Errorf("内部错误：%v", p)
			}
		}()
		return e.Execute(o)
	}()
	if err == nil {
		return
	}
	var u *UsageError
	remedy := genericRemedy
	if errors.As(err, &u) && u.Remedy != "" {
		remedy = u.Remedy
	}
	e.Report.Add("操作错误", "FAIL", err.Error(), remedy)
	if u != nil {
		e.Report.Meta.Set("code", u.Code)
		if u.Field != "" {
			e.Report.Meta.Set("field", u.Field)
		}
	}
}

func RunCommand(args []string, out io.Writer) int {
	report := NewReport()
	var engine *Engine
	var options *Options
	lang, cleanArgs, err := ResolveCLILang(args)
	if err == nil {
		options, err = ParseOptions(cleanArgs)
	}
	if err == nil && !supported {
		err = errUnsupported
	}
	if err == nil && options.Has("report-file") {
		err = checkReportFile(options.Get("report-file", ""))
	}
	if err != nil {
		report.Add("参数/环境错误", "FAIL", err.Error(), "")
	} else {
		engine = New(CurrentPaths())
		report = engine.Report
		execute(engine, options)
	}

	var payload any
	if report.Success() && engine != nil && engine.Payload != nil {
		payload = engine.Payload
	}
	localizedReport := LocalizeReport(lang, report)
	localizedPayload := LocalizePayload(lang, payload)
	var json string
	if localizedPayload != nil {
		json = Encode(localizedPayload)
	} else {
		json = Encode(localizedReport)
	}
	if options != nil && options.Has("report-file") {
		reportPath := options.Get("report-file", "")
		if err := createNewReportFile(reportPath, json); err != nil {
			report.Add("保存报告", "FAIL", err.Error(), "")
			localizedReport = LocalizeReport(lang, report)
			localizedPayload = nil
			json = Encode(localizedReport)
		}
	}
	print := func(line string) { fmt.Fprintln(out, line) }
	if slices.Contains(args, "--json") {
		print(json)
	} else {
		printText(lang, localizedReport, localizedPayload, print, useColor(out))
	}
	return report.ExitCode()
}

func useColor(out io.Writer) bool {
	f, ok := out.(*os.File)
	if !ok || os.Getenv("NO_COLOR") != "" {
		return false
	}
	info, err := f.Stat()
	return err == nil && info.Mode()&os.ModeCharDevice != 0
}

func printText(lang Lang, r *Report, payload any, out func(string), color bool) {
	en := lang == LangEN
	paint := func(code int, text string) string {
		if color && code != 0 {
			return fmt.Sprintf("\x1b[%dm%s\x1b[0m", code, text)
		}
		return text
	}
	out(strings.TrimRight(fmt.Sprintf("%s / %s / %s %s", r.Machine, r.User, r.Role, r.Action), " \t"))
	sep := "："
	remedyPrefix := "  建议："
	if en {
		sep = ": "
		remedyPrefix = "  Remedy: "
	}
	for _, row := range r.Rows {
		c := colors[row.State]
		stage := TranslateStage(lang, row.Stage)
		if row.State == "FAIL" || row.State == "WARN" {
			out(paint(c, fmt.Sprintf("[%s] %s%s%s", row.State, stage, sep, row.Detail)))
			if row.Remedy != nil {
				out(paint(c, remedyPrefix+*row.Remedy))
			}
		} else {
			out(fmt.Sprintf("%s %s%s%s", paint(c, "["+row.State+"]"), stage, sep, row.Detail))
			if row.Remedy != nil {
				out(remedyPrefix + *row.Remedy)
			}
		}
	}
	switch p := payload.(type) {
	case HostsPayload:
		printHosts(lang, p, out)
	case BackupsPayload:
		printBackups(lang, p.Backups, out)
	case LocalStatusPayload:
		printLocalStatus(lang, p, out)
	}
	if r.Backup != "" {
		if en {
			out("Backup: " + r.Backup)
		} else {
			out("备份：" + r.Backup)
		}
	}
	if s := r.Meta.String("PublicKey"); s != "" {
		if en {
			out("Share only this public key with the target: " + s)
		} else {
			out("仅把此公钥交给目标端：" + s)
		}
	}
	if s := r.Meta.String("ExportFile"); s != "" {
		if en {
			out("Target file: " + s)
		} else {
			out("目标信息：" + s)
		}
	}
	const line = "============================================================"
	banner := func(code int, lines ...string) {
		for _, l := range append(append([]string{line}, lines...), line) {
			out(paint(code, l))
		}
	}
	if fail := r.FirstFail(); fail != nil {
		if en {
			lines := []string{
				"[FAILED / INCOMPLETE] Stage: " + TranslateStage(lang, fail.Stage),
				"  Reason: " + fail.Detail,
			}
			if deref(fail.Remedy) != "" {
				lines = append(lines, "  Remedy: "+*fail.Remedy)
			}
			banner(31, lines...)
		} else {
			lines := []string{"【失败 / 未完成】卡在阶段：" + fail.Stage, "  明确原因：" + fail.Detail}
			if deref(fail.Remedy) != "" {
				lines = append(lines, "  处理建议："+*fail.Remedy)
			}
			banner(31, lines...)
		}
		return
	}
	if !r.Executed {
		if r.hasState("PLAN") {
			if en {
				out("Plan only; no changes were made. Re-run with --apply to execute.")
			} else {
				out("以上是计划，什么都没有改。确认后加 --apply 再运行一次。")
			}
		}
		return
	}
	whoami := r.find("whoami", "PASS")
	switch {
	case r.Role == "connect" && slices.Contains([]string{"link", "test", "repair"}, r.Action) && whoami != nil:
		where := ""
		if c := r.find("有效配置", "PASS"); c != nil {
			where = c.Detail
		} else if c := r.find("ssh -G", "PASS"); c != nil {
			where = c.Detail
		}
		if en {
			lines := []string{"[CONNECTED / PASSWORDLESS LOGIN VERIFIED]"}
			if alias := r.Meta.String("Alias"); alias != "" {
				lines = append(lines, "  SSH command : ssh "+alias)
			}
			host := "verified"
			if h := r.find("hostname", "PASS"); h != nil {
				host = h.Detail
			}
			lines = append(lines,
				fmt.Sprintf("  Target host : %s (%s)", host, where),
				fmt.Sprintf("  Verified as : %s (strict host key + public-key login verified)", jsTrim(whoami.Detail)),
			)
			if closeRow := r.find("关闭临时密码登录", ""); closeRow != nil {
				lines = append(lines, fmt.Sprintf("  Cleanup     : [%s] %s", closeRow.State, closeRow.Detail))
			}
			banner(32, lines...)
		} else {
			lines := []string{"【已打通 / 实锤免密验证通过】"}
			if alias := r.Meta.String("Alias"); alias != "" {
				lines = append(lines, "  连接命令 ：ssh "+alias)
			}
			host := "已验证"
			if h := r.find("hostname", "PASS"); h != nil {
				host = h.Detail
			}
			lines = append(lines, fmt.Sprintf("  实测主机 ：%s（%s）", host, where),
				fmt.Sprintf("  实测身份 ：%s（严格主机指纹 + 纯公钥无密码登录实测通过）", jsTrim(whoami.Detail)))
			if closeRow := r.find("关闭临时密码登录", ""); closeRow != nil {
				lines = append(lines, fmt.Sprintf("  安全收尾 ：[%s] %s", closeRow.State, closeRow.Detail))
			}
			banner(32, lines...)
		}
	case r.Role == "accept" && r.Action == "serve" && r.Meta.String("NextCommand") != "":
		if en {
			banner(32, "[TARGET SSH SERVICE READY]", "  Next step (run on initiator): "+r.Meta.String("NextCommand"))
		} else {
			banner(32, "【目标端服务已就绪】", "  下一步（回发起端运行）："+r.Meta.String("NextCommand"))
		}
	}
}

var (
	stateText   = map[string]string{"ok": "正常", "unreachable": "连不上", "hostkey_changed": "身份变了", "auth_failed": "不认钥匙", "port_open": "端口通"}
	stateTextEN = map[string]string{"ok": "OK", "unreachable": "Unreachable", "hostkey_changed": "Host key changed", "auth_failed": "Key rejected", "port_open": "Port open"}
)

func printHosts(lang Lang, p HostsPayload, out func(string)) {
	en := lang == LangEN
	if len(p.Hosts) == 0 {
		if en {
			out("No saved connections yet.")
		} else {
			out("还没有保存任何连接。")
		}
		return
	}
	results, _ := p.Results.([]CheckResult)
	for i, h := range p.Hosts {
		tag := "[手写]"
		if en {
			tag = "[manual]"
		}
		if h.Managed {
			tag = "[受管]"
			if en {
				tag = "[managed]"
			}
		}
		parts := []string{tag, h.Alias}
		endpoint := fmt.Sprintf("%s:%d", h.IP, h.Port)
		if deref(h.User) != "" {
			endpoint = *h.User + "@" + endpoint
		}
		parts = append(parts, endpoint, deref(h.OS))
		if i < len(results) {
			r := results[i]
			if en {
				parts = append(parts, "Check: "+cmp.Or(r.Why, stateTextEN[r.State], r.State))
			} else {
				parts = append(parts, "检查："+cmp.Or(r.Why, stateText[r.State], r.State))
			}
		}
		if h.LastTest != nil {
			if en {
				result := "FAIL"
				if h.LastTest.Success {
					result = "PASS"
				}
				parts = append(parts, fmt.Sprintf("Last tested %s %s", h.LastTest.Time, result))
			} else {
				result := "失败"
				if h.LastTest.Success {
					result = "通过"
				}
				parts = append(parts, fmt.Sprintf("上次测试 %s %s", h.LastTest.Time, result))
			}
		}
		out(strings.Join(slices.DeleteFunc(parts, func(s string) bool { return s == "" }), "  "))
	}
}

func printBackups(lang Lang, backups []BackupItem, out func(string)) {
	en := lang == LangEN
	if len(backups) == 0 {
		if en {
			out("No backups yet.")
		} else {
			out("还没有备份。")
		}
		return
	}
	for _, b := range backups {
		what := "（旧版备份）"
		if en {
			what = "(legacy backup)"
		}
		if b.What != nil {
			what = *b.What
		}
		restore := "不可恢复"
		if en {
			restore = "not restorable"
		}
		if b.Restorable {
			if en {
				restore = fmt.Sprintf(`restorable: restore --manifest "%s"`, b.Manifest)
			} else {
				restore = fmt.Sprintf(`可恢复：restore --manifest "%s"`, b.Manifest)
			}
		}
		out(fmt.Sprintf("%s  %s  %s  %s", b.Time, what, strings.Join(b.Files, ", "), restore))
	}
}
