// Entry point of the single-file program. M1: no arguments prints usage (the local web page arrives in M2).
import { HELP, runCommand } from './cli.mjs';
import { PRODUCT, VERSION } from './version.mjs';
import { INTERNAL_QUICK_CHECK, runQuickCheckWorker } from './runner.mjs';

const args = process.argv.slice(2);
let code = 0;
if (args.length === 1 && args[0] === INTERNAL_QUICK_CHECK) {
  try { code = await runQuickCheckWorker(); } catch { code = 1; }
}
else if (args.length === 0 || (args.length === 1 && ['--help', 'help', '-h'].includes(args[0]))) console.log(HELP);
else if (args.length === 1 && args[0] === '--version') console.log(`${PRODUCT} ${VERSION}`);
else code = await runCommand(args);
// Let stdout drain into a pipe before exiting (GUI-subsystem exe is often read through a pipe by an AI caller).
await new Promise(resolve => process.stdout.write('', resolve));
process.exit(code);
