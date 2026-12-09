import { writeFileSync } from 'node:fs';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import os from 'node:os';
const token = randomBytes(16).toString('hex');
const info = { runtime: typeof Bun !== 'undefined' ? 'bun ' + Bun.version : 'node ' + process.version, platform: process.platform, arch: process.arch, exec: process.execPath };
const page = `<!doctype html><meta charset=utf-8><title>ssh-easy-link spike</title>
<h1>SSH 简易连接</h1><pre id=i>${JSON.stringify(info)}</pre>
<input id=cmd value="powershell -NoProfile -c Write-Host 你好-spike"><button id=b>一键复制</button><p id=r></p>
<script>b.onclick=async()=>{try{await navigator.clipboard.writeText(cmd.value);r.textContent='COPIED';}catch(e){r.textContent='ERR '+e}};</script>`;
const srv = http.createServer((req, res) => {
  if (!req.url.startsWith('/' + token)) { res.writeHead(403); return res.end('forbidden'); }
  if (req.url.endsWith('/api/info')) { res.writeHead(200, {'content-type':'application/json'}); return res.end(JSON.stringify(info)); }
  if (req.url.endsWith('/api/quit')) { res.end('bye'); setTimeout(() => process.exit(0), 50); return; }
  res.writeHead(200, {'content-type':'text/html; charset=utf-8'}); res.end(page);
});
srv.listen(0, '127.0.0.1', () => {
  const url = `http://127.0.0.1:${srv.address().port}/${token}/`;
  console.log('URL ' + url);
  if (process.env.SPIKE_URL_FILE) writeFileSync(process.env.SPIKE_URL_FILE, url);
  if (!process.env.SPIKE_NO_BROWSER && process.platform === 'win32') spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
});
setTimeout(() => process.exit(3), 120000);
