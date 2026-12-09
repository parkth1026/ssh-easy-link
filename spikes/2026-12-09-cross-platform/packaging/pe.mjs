import fs from 'node:fs';
for (const f of process.argv.slice(2)) { const b = fs.readFileSync(f); const pe = b.readUInt32LE(0x3c); const sub = b.readUInt16LE(pe + 24 + 68); console.log(f, (b.length/1048576).toFixed(1)+'MB', 'subsystem=' + ({2:'GUI(无黑窗)',3:'CONSOLE(双击会弹黑窗)'}[sub] ?? sub)); }
