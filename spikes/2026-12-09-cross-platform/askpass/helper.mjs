import fs from 'node:fs';
fs.appendFileSync(process.env.PROBE_LOG, JSON.stringify({ argv: process.argv.slice(2), at: Date.now() }) + '\n');
const p = (process.argv[2] || '').toLowerCase();
process.stdout.write(p.includes('yes/no') ? 'yes\n' : 'definitely-wrong-password\n');
