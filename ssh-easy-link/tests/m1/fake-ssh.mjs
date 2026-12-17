// Stand-in for ssh.exe in tests (selected through SSH_EASY_LINK_SSH). It appends its arguments as one JSON line to
// FAKE_SSH_LOG, then either answers like a healthy target (FAKE_SSH_MODE=ok) or hands the call to the real system
// ssh.exe unchanged (FAKE_SSH_MODE=delegate), so tests can inspect every ssh call the program makes.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
if (process.env.FAKE_SSH_LOG && process.env.FAKE_SSH_MODE !== 'tree-child') fs.appendFileSync(process.env.FAKE_SSH_LOG, JSON.stringify(args) + '\n');
const realSsh = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe');

if (process.env.FAKE_SSH_MODE === 'tree-child') {
  fs.writeFileSync(process.env.FAKE_SSH_LOG + '.grandchild.pid', String(process.pid));
  await new Promise(resolve => setTimeout(resolve, 12000));
  fs.writeFileSync(process.env.FAKE_SSH_LOG + '.grandchild.completed', '');
  process.exit(0);
}
if (['slow', 'hanging', 'hanging-tree'].includes(process.env.FAKE_SSH_MODE) && !args.includes('-G')) {
  fs.writeFileSync(process.env.FAKE_SSH_LOG + '.pid', String(process.pid));
  if (process.env.FAKE_SSH_MODE === 'hanging-tree') {
    spawn(process.execPath, [process.argv[1]], {
      env: { ...process.env, FAKE_SSH_MODE: 'tree-child' }, windowsHide: true, stdio: 'ignore',
    });
  }
  await new Promise(resolve => setTimeout(resolve, process.env.FAKE_SSH_MODE === 'slow' ? 4200 : 12000));
  fs.writeFileSync(process.env.FAKE_SSH_LOG + '.completed', '');
  process.exit(0);
}
if (process.env.FAKE_SSH_MODE === 'ok' && !args.includes('-G')) {
  const command = args.at(-1);
  if (command === 'sftp') {
    const mode = process.env.FAKE_SFTP;
    const init = await new Promise(resolve => process.stdin.once('data', resolve));
    if (init.toString('hex') !== '000000050100000003') process.exit(1);
    process.stderr.write('untrusted-marker');
    if (mode === 'banner') process.stdout.write('untrusted-marker');
    if (mode !== 'hang') process.stdout.write(Buffer.from('000000050200000003', 'hex'));
    if (mode === 'hang' || mode === 'hang-exit') {
      fs.writeFileSync(process.env.FAKE_SSH_LOG + '.pid', String(process.pid));
      spawn(process.execPath, [process.argv[1]], {
        env: { ...process.env, FAKE_SSH_MODE: 'tree-child' }, windowsHide: true, stdio: 'ignore',
      });
      await new Promise(resolve => setTimeout(resolve, 30000));
    }
    await new Promise(resolve => process.stdin.once('end', resolve));
    process.exit(mode === 'nonzero' ? 1 : 0);
  } else if (command === 'whoami') process.stdout.write('fake-pc\\xiaoming\n');
  else if (command === 'hostname') process.stdout.write('FAKE-PC\n');
  process.exit(0);
}
if (process.env.FAKE_SSH_MODE === 'hanging-interactive' && !args.includes('-G') && !args.includes('BatchMode=yes')) {
  await new Promise(resolve => setTimeout(resolve, 12000));
  process.exit(0);
}
if (process.env.FAKE_SSH_MODE === 'login-grace-timeout' && !args.includes('-G') && !args.includes('BatchMode=yes')) {
  process.stderr.write("sel_nonexistent_user@127.0.0.1's password: \r\nConnection closed by authenticating user sel_nonexistent_user 127.0.0.1 port 22\r\n");
  process.exit(255);
}
if (process.env.FAKE_SSH_MODE === 'wrong-password' && !args.includes('-G') && !args.includes('BatchMode=yes')) {
  process.stderr.write("sel_nonexistent_user@127.0.0.1's password: \r\nPermission denied, please try again.\r\nPermission denied (publickey,password,keyboard-interactive).\r\n");
  process.exit(255);
}
const result = spawnSync(realSsh, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
process.stdout.write(result.stdout ?? '');
process.stderr.write(result.stderr ?? '');
process.exit(result.status ?? 255);
