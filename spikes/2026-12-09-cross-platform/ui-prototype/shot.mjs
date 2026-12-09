import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const require = createRequire(process.env.PLAYWRIGHT_NODE_MODULES ?? import.meta.url);
const { chromium } = require('playwright-core');
const base = pathToFileURL(process.cwd() + '/ssh-easy-link-prototype.html').href;
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1280, height: 860 } });
const errs = []; p.on('pageerror', e => errs.push(e.message));
for (const [v, s] of [['A',0],['A',1],['B',1],['C',1],['A',3],['C',3]]) {
  await p.goto(`${base}?variant=${v}&step=${s}`);
  if (s === 1) await p.click('text=复制命令');
  await p.waitForTimeout(300);
  await p.screenshot({ path: `shot-${v}${s}.png`, fullPage: s !== 1 || v !== 'C' ? false : true });
}
// 交互链路：A 第1屏点下一步 → 复制 → 自动进第3屏
await p.goto(`${base}?variant=A`); await p.click('text=下一步'); await p.click('text=复制命令');
await p.waitForTimeout(5000); console.log('auto-advance heading:', await p.textContent('.A-card h2'));
console.log('errors:', errs.length ? errs : 'none'); await b.close();
