import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import ssh2 from 'ssh2';

const user = 'sel_nonexistent_probe_user';
const hostname = 'sel-lab-linux';
const faults = new Set(['none', 'reject-key', 'drop-after-install', 'hold-install', 'revoke-fails',
  'restore-fails', 'restore-unconfirmed', 'restore-wrong-user', 'hostname-wait-for-eof']);

function parseCommand(command) {
  if (command === 'whoami' || command === 'hostname') return { action: command };
  if (!command.startsWith("sh -c 'set -e; ") || !command.endsWith("'")) return;
  const script = command.slice(7, -1).replaceAll(`'"'"'`, "'");
  if (script.startsWith('set -e; c=/etc/ssh/sshd_config; ') &&
      script.includes('SSH-LINK-RESULT:{"Restored":')) return { action: 'restore' };

  const revoke = script.match(/grep -Fv -- '(ssh-ed25519 [A-Za-z0-9+/]+)' "\$f" > "\$tmp"/);
  if (revoke && script.includes('SSH-LINK-RESULT:{"Removed":')) {
    return { action: 'revoke', key: revoke[1] };
  }
  const install = script.match(/printf '%s\\n' '(ssh-ed25519 [A-Za-z0-9+/]+)(?: [^']*)?' >> "\$f"/);
  if (install && script.includes(`grep -Fq -- '${install[1]}' "$f"`) &&
      script.includes('SSH-LINK-RESULT:{"User":') && !(ssh2.utils.parseKey(install[1]) instanceof Error)) {
    return { action: 'install', key: install[1] };
  }
}

export function generateLabKey() {
  const { privateKey } = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
    privateKeyEncoding: { format: 'pem', type: 'sec1' },
  });
  const key = ssh2.utils.parseKey(privateKey);
  if (key instanceof Error) throw key;
  return key;
}

export async function startPeer({ fault: initialFault = 'none', sftp = false, tempPassword = false } = {}) {
  let fault;
  function setFault(next) {
    if (!faults.has(next)) throw new RangeError('Unknown SSH lab fault');
    fault = next;
  }
  setFault(initialFault);
  const password = randomBytes(24).toString('hex');
  const host = generateLabKey();
  const digest = createHash('sha256').update(host.getPublicSSH());
  const fingerprint = 'SHA256:' + digest.digest('base64').replace(/=$/, '');
  const authorizedKeys = new Set();
  const events = [];
  let passwordEnabled = true;

  function authenticate(ctx) {
    const reject = () => ctx.reject(passwordEnabled ? ['publickey', 'password'] : ['publickey']);
    if (ctx.method === 'password') events.push('password');
    if (ctx.username !== user) return reject();
    if (ctx.method === 'password' && passwordEnabled && ctx.password === password) return ctx.accept();
    if (ctx.method !== 'publickey' || ctx.key.algo !== 'ssh-ed25519' ||
        fault === 'reject-key' || fault === 'revoke-fails') return reject();
    const key = 'ssh-ed25519 ' + ctx.key.data.toString('base64');
    if (!authorizedKeys.has(key)) return reject();
    if (!ctx.signature) return ctx.accept();
    const parsed = ssh2.utils.parseKey(key);
    if (parsed instanceof Error || parsed.verify(ctx.blob, ctx.signature) !== true) return reject();
    events.push('publickey');
    ctx.accept();
  }

  function execute(client, channel, { action, key }) {
    events.push(action);
    function finish(value, code = 0) {
      channel.exit(code);
      channel.end(typeof value === 'string' ? value : `SSH-LINK-RESULT:${JSON.stringify(value)}\n`);
    }
    switch (action) {
      case 'whoami':
        if (!passwordEnabled && fault === 'restore-wrong-user') return finish('sel_other_probe_user\n');
        return finish(user + '\n');
      case 'hostname':
        if (fault !== 'hostname-wait-for-eof') return finish(hostname + '\n');
        channel.once('end', () => finish(hostname + '\n'));
        return channel.resume();
      case 'install': {
        if (fault === 'hold-install') return;
        const added = !authorizedKeys.has(key);
        authorizedKeys.add(key);
        if (fault === 'drop-after-install') return client.end();
        return finish({
          User: user, Computer: hostname, File: `/home/${user}/.ssh/authorized_keys`,
          Admin: true, Added: added, TempPassword: tempPassword && passwordEnabled,
        });
      }
      case 'revoke':
        if (fault === 'revoke-fails') return finish('', 1);
        return finish({ Removed: Number(authorizedKeys.delete(key)) });
      case 'restore': {
        if (tempPassword && fault === 'restore-fails') return finish('', 1);
        const restored = tempPassword && passwordEnabled;
        if (restored && fault !== 'restore-unconfirmed') passwordEnabled = false;
        return finish({ Restored: restored });
      }
    }
  }

  const server = new ssh2.Server({ hostKeys: [host.getPrivatePEM()], ident: 'sel-lab-linux' }, client => {
    client.on('error', () => client.end());
    client.on('authentication', authenticate);
    client.on('ready', () => client.on('session', acceptSession => {
      const session = acceptSession();
      if (sftp) session.on('subsystem', (accept, reject, { name }) => {
        if (name !== 'sftp') return reject();
        const channel = accept();
        let init = '';
        channel.on('data', chunk => {
          init += chunk.toString('hex');
          if (init === '000000050100000003') {
            events.push('sftp');
            channel.write(Buffer.from('000000050200000003', 'hex'));
          }
        });
        channel.once('end', () => {
          channel.exit(0);
          channel.end();
        });
      });
      session.on('exec', (accept, reject, { command }) => {
        const parsed = parseCommand(command);
        if (!parsed) return reject();
        execute(client, accept(), parsed);
      });
    }));
  });
  const sockets = new Set();
  const listener = createServer(socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    server.injectSocket(socket);
  });
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');

  async function close() {
    const closed = once(listener, 'close');
    listener.close();
    for (const socket of sockets) socket.destroy();
    await closed;
  }
  return { port: listener.address().port, user, password, hostname, fingerprint, authorizedKeys, events, setFault, close };
}
