import os from 'node:os';
import path from 'node:path';

/**
 * Where the tool reads and writes. Production: the user's profile and %LOCALAPPDATA%\WindowsSshLink (shared with the
 * C# version so its backups stay visible). Tests point SSH_EASY_LINK_HOME / SSH_EASY_LINK_DATA at a sandbox.
 */
export class Paths {
  constructor(home, data) {
    this.home = path.resolve(home);
    this.data = path.resolve(data);
  }
  get sshDir() { return path.join(this.home, '.ssh'); }
  get config() { return path.join(this.sshDir, 'config'); }
  get knownHosts() { return path.join(this.sshDir, 'known_hosts'); }
  get defaultKey() { return path.join(this.sshDir, 'id_ed25519_ssh_link'); }
  get backups() { return path.join(this.data, 'backups'); }
  get lastTests() { return path.join(this.data, 'last-tests.json'); }

  static current(env = process.env) {
    const home = env.SSH_EASY_LINK_HOME || os.homedir();
    const local = env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return new Paths(home, env.SSH_EASY_LINK_DATA || path.join(local, 'WindowsSshLink'));
  }
}
