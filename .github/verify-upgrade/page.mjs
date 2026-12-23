// VERIFIER TRIAL ONLY (never merged): one Settings → Agent Connect visit.
//   node page.mjs <base> <label> <out.json>
// Records what the page shows on arrival; if the service is not running, clicks 啟動服務 and times it.
import { chromium } from 'playwright';
import fs from 'node:fs';
const [base, label, out] = process.argv.slice(2);
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 430, height: 900 } });
page.on('dialog', d => d.accept());
const text = sel => page.textContent(sel).then(v => (v || '').trim());
const log = m => console.log(`${new Date().toISOString()} ${label} ${m}`);
async function until(test, secs) {
  const end = Date.now() + secs * 1000; let last = '';
  while (Date.now() < end) {
    const n = await text('#notice'), s = await text('#start');
    if (`${n}|${s}` !== last) { last = `${n}|${s}`; log(`notice="${n}" start="${s}"`); }
    if (test(n, s)) return n;
    await page.waitForTimeout(100);
  }
  return null;
}
await page.goto(base + '/paseo/setup', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForSelector('#start', { timeout: 60000 });
const arrival = await until(n => !/讀取中/.test(n), 60);
const result = { label, arrival, start: null };
if (!/服務已啟動/.test(arrival || '')) {
  await until((n, s) => s === '啟動服務', 30);
  const t0 = Date.now(); await page.click('#start');
  await until((n, s) => s === '啟動中…' || /服務已啟動/.test(n), 10);
  const n = await until((n, s) => s !== '啟動中…' && !/正在啟動|讀取中/.test(n), 200);
  result.start = { seconds: (Date.now() - t0) / 1000, started: /服務已啟動/.test(n || ''), notice: n };
  log(`start: ${result.start.seconds.toFixed(2)} s started=${result.start.started}`);
}
await page.waitForTimeout(3000);
result.final = await text('#notice');
fs.writeFileSync(out, JSON.stringify(result, null, 2) + '\n');
await browser.close();
