// Command-line front end (C# Program.RunCommand). Same report, same exit codes; `connect list` and `backups` print
// their data object (`{"hosts":[…]}`, `{"backups":[…]}`) because that is also what the web API returns.
import fs from 'node:fs';
import path from 'node:path';
import { Report, encode } from './report.mjs';
import { Options } from './options.mjs';
import { UsageError } from './errors.mjs';
import { Paths } from './paths.mjs';
import { CommandRunner } from './runner.mjs';
import { createNew, noLinks } from './fsutil.mjs';
import { isWindows } from './platform/index.mjs';
import { PRODUCT, VERSION } from './version.mjs';

export const HELP = `${PRODUCT} ${VERSION} — 把两台电脑用 SSH 连起来（引擎与 windows-ssh-link 2.1 同一套行为）
${PRODUCT} <connect|accept> <action> [选项]

推荐两步（全程只输一次密码）：
  accept serve [--port 22] [--peer-ip IP]        被连接端管理员：安装/启动系统 sshd，修复失效 ListenAddress
  connect link --host IP --user NAME [--alias NAME] [--fingerprint SHA256:...]
                                                 发起端：密码登录一次，写入公钥/known_hosts/config 并免密复测

管理已保存的连接（发起端）：
  connect list [--check]                         列出 ~/.ssh/config 里的全部连接；--check 并发快速检查（每台 3 秒）
  connect test --alias A                         完整测试一台：ssh -G、TCP、主机校验、公钥认证、whoami/hostname
  connect rename --alias A --new-alias B         改名（受管连接）
  connect edit --alias A [--host IP] [--port N] [--user NAME] [--fingerprint SHA256:...]
  connect retrust --alias A --fingerprint SHA256:...   对方重装系统后重新信任新指纹
  connect repair --alias A                       免密失效时重新放一次钥匙（再输一次密码）
  connect remove --alias A [--revoke-remote]     删除连接；--revoke-remote 先收回对方电脑上的钥匙
  connect adopt --alias A                        把手写的 Host 交给本程序管理（原内容一行不改）
  backups                                        列出本工具做过的备份（新的在前）

进阶（不允许密码登录时，手工交接公钥与目标文件）：
  connect check | connect keygen --no-passphrase | connect agent
  accept check --peer-ip IP --user NAME
  accept setup --peer-ip IP --user NAME --public-key-file controller.pub
  accept export --peer-ip IP --user NAME --local-ip IP --alias NAME --out-file target.json
  connect trust --target-file target.json --fingerprint SHA256:完整指纹
  connect setup --target-file target.json
  connect test --target-file target.json [--check-codex]
  <connect|accept> restore --manifest <本机备份 manifest.json>

  --apply             执行变更；改动类命令默认只出计划（每步一行 PLAN）
  --key-path PATH     发起端私钥；默认 ~/.ssh/id_ed25519_ssh_link
  --json              结构化输出，SchemaVersion=2
  --report-file PATH  新建诊断报告，不覆盖已有文件
  --help / --version

退出码：0=无 FAIL；1=失败；2=仅计划，未执行。Executed=false 不代表成功。WARN/UNKNOWN 仍需核实。`;

const COLORS = { PASS: 32, WARN: 33, FAIL: 31, PLAN: 36, INFO: 36, SKIP: 33, UNKNOWN: 33 };
const GENERIC_REMEDY = '按首个失败层级处理；详见 SKILL.md「按状态选下一步」。若已开始变更，核对 Backup 和回退结果。';

export async function runCommand(args, { env = process.env, out = text => process.stdout.write(text + '\n') } = {}) {
  let report = new Report(), options = null, engine = null;
  try {
    options = Options.parse(args);
    if (!isWindows) throw new Error('需要 64 位 Windows。');
    if (options.has('report-file')) {
      const file = path.resolve(options.get('report-file'));
      noLinks(file);
      if (fs.existsSync(file)) throw new Error('报告文件已存在，不覆盖；请选择新文件名。');
      if (!fs.existsSync(path.dirname(file))) throw new Error('报告父目录不存在。');
    }
    const { Engine } = await import('./engine.mjs');
    const { WindowsHost } = await import('./platform/windows-host.mjs');
    const runner = new CommandRunner();
    engine = new Engine(Paths.current(env), runner, new WindowsHost(runner));
    report = engine.report;
    try { await engine.execute(options); }
    catch (error) {
      report.add('操作错误', 'FAIL', error.message, error instanceof UsageError && error.remedy ? error.remedy : GENERIC_REMEDY);
      if (error instanceof UsageError) {
        report.Meta.code = error.code;
        if (error.field) report.Meta.field = error.field;
      }
    }
  } catch (error) { report.add('参数/环境错误', 'FAIL', error.message); }

  const payload = report.Success && engine?.payload ? engine.payload : null;
  const json = encode(payload ?? report);
  if (options?.has('report-file')) {
    try { createNew(options.get('report-file'), json); } catch (error) { report.add('保存报告', 'FAIL', error.message); }
  }
  if (args.includes('--json')) out(report.Success ? json : encode(report));
  else printText(report, payload, out, env);
  return report.exitCode();
}

function printText(report, payload, out, env) {
  const color = Boolean(process.stdout.isTTY) && !env.NO_COLOR;
  const paint = (code, text) => (color && code ? `\x1b[${code}m${text}\x1b[0m` : text);
  out(`${report.Machine} / ${report.User} / ${report.Role} ${report.Action}`.trimEnd());
  for (const row of report.Rows) {
    const c = COLORS[row.State];
    if (row.State === 'FAIL' || row.State === 'WARN') {
      out(paint(c, `[${row.State}] ${row.Stage}：${row.Detail}`));
      if (row.Remedy != null) out(paint(c, '  建议：' + row.Remedy));
    } else {
      out(`${paint(c, `[${row.State}]`)} ${row.Stage}：${row.Detail}`);
      if (row.Remedy != null) out('  建议：' + row.Remedy);
    }
  }
  if (payload?.hosts) printHosts(payload, out);
  if (payload?.backups) printBackups(payload.backups, out);
  if (report.Backup != null) out('备份：' + report.Backup);
  if (report.Meta.PublicKey) out('仅把此公钥交给目标端：' + report.Meta.PublicKey);
  if (report.Meta.ExportFile) out('目标信息：' + report.Meta.ExportFile);
  const line = '============================================================';
  const banner = (code, lines) => { for (const l of [line, ...lines, line]) out(paint(code, l)); };
  if (!report.Success) {
    const fail = report.firstFail();
    banner(31, [`【失败 / 未完成】卡在阶段：${fail.Stage}`, `  明确原因：${fail.Detail}`, ...(fail.Remedy ? [`  处理建议：${fail.Remedy}`] : [])]);
    return;
  }
  if (!report.Executed) { if (report.Rows.some(r => r.State === 'PLAN')) out('以上是计划，什么都没有改。确认后加 --apply 再运行一次。'); return; }
  const pass = stage => report.Rows.find(r => r.Stage === stage && r.State === 'PASS');
  if (report.Role === 'connect' && ['link', 'test', 'repair'].includes(report.Action) && pass('whoami')) {
    const close = report.Rows.find(r => r.Stage === '关闭临时密码登录');
    banner(32, ['【已打通 / 实锤免密验证通过】', ...(report.Meta.Alias ? [`  连接命令 ：ssh ${report.Meta.Alias}`] : []),
      `  实测主机 ：${pass('hostname')?.Detail ?? '已验证'}（${(pass('有效配置') ?? pass('ssh -G'))?.Detail ?? ''}）`,
      `  实测身份 ：${pass('whoami').Detail.trim()}（严格主机指纹 + 纯公钥无密码登录实测通过）`,
      ...(close ? [`  安全收尾 ：[${close.State}] ${close.Detail}`] : [])]);
  } else if (report.Role === 'accept' && report.Action === 'serve' && report.Meta.NextCommand) {
    banner(32, ['【目标端服务已就绪】', `  下一步（回发起端运行）：${report.Meta.NextCommand}`]);
  }
}

const STATE_TEXT = { ok: '正常', unreachable: '连不上', hostkey_changed: '身份变了', auth_failed: '不认钥匙', port_open: '端口通' };
function printHosts({ hosts, results }, out) {
  if (!hosts.length) { out('还没有保存任何连接。'); return; }
  hosts.forEach((h, i) => {
    const r = results?.[i];
    const last = h.lastTest ? `上次测试 ${h.lastTest.time} ${h.lastTest.success ? '通过' : '失败'}` : '';
    out([h.managed ? '[受管]' : '[手写]', h.alias, `${h.user ? h.user + '@' : ''}${h.ip}:${h.port}`, h.os ?? '',
      r ? `检查：${r.why ?? STATE_TEXT[r.state] ?? r.state}` : '', last].filter(Boolean).join('  '));
  });
}
function printBackups(backups, out) {
  if (!backups.length) { out('还没有备份。'); return; }
  for (const b of backups)
    out(`${b.time}  ${b.what ?? '（旧版备份）'}  ${b.files.join(', ')}  ${b.restorable ? `可恢复：restore --manifest "${b.manifest}"` : '不可恢复'}`);
}
