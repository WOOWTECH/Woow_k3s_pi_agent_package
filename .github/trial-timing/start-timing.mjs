// TRIAL BRANCH ONLY: Settings → Agent Connect 「啟動服務」 timing in headless Chromium against a running image.
//   node start-timing.mjs <base http://ip:30141> <label> <cycles> <out.json> [failure-hook-command]
// First start on the fresh volume, then <cycles> stop→start cycles. Times run from the click to the
// moment the page stops saying it is starting (服務已啟動, or a failure text, which is recorded).
import { chromium } from 'playwright';
import fs from 'node:fs';
import { execSync } from 'node:child_process';
const [base, label, cyclesText, out, failureHook] = process.argv.slice(2);
const cycles = Number(cyclesText);
// Only the success line itself: 「服務啟動失敗：背景服務已啟動，但沒有回應」 also contains 服務已啟動 (verifier, 12-23).
const STARTED = /^服務已啟動 · /;
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 430, height: 900 } });
page.on('dialog', d => d.accept());
const events = [];
const log = m => { const line = `${new Date().toISOString()} ${label} ${m}`; console.log(line); events.push(line); };
const text = sel => page.textContent(sel).then(v => (v || '').trim());
async function open() {
  await page.goto(base + '/paseo/setup', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForSelector('#start', { timeout: 60000 });
  const end = Date.now() + 60000;
  while (Date.now() < end && /讀取中/.test(await text('#notice'))) await page.waitForTimeout(100);
  log(`page: notice="${await text('#notice')}" start="${await text('#start')}"`);
}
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
async function stop() {
  const t0 = Date.now(); await page.click('#stop');
  const n = await until(n => /已停止/.test(n), 150);
  log(`stopped in ${((Date.now() - t0) / 1000).toFixed(2)} s: ${n}`); await page.waitForTimeout(3000);
}
async function start(kind) {
  await until((n, s) => s === '啟動服務', 30);
  const t0 = Date.now(); await page.click('#start');
  await until((n, s) => s === '啟動中…' || STARTED.test(n), 10);
  const n = await until((n, s) => s !== '啟動中…' && !/正在啟動|讀取中/.test(n), 200);
  const seconds = (Date.now() - t0) / 1000;
  const started = STARTED.test(n || '');
  log(`${kind}: ${seconds.toFixed(2)} s started=${started} notice="${n}"`);
  return { kind, seconds, started, notice: n };
}
const results = [];
await open();
if (STARTED.test(await text('#notice'))) await stop();
results.push(await start('first'));
for (let i = 0; i < cycles; i++) { await stop(); results.push(await start(`cycle-${i + 1}`)); }
let failure = null;
if (failureHook) {
  await stop();
  execSync(failureHook, { stdio: 'inherit' });
  await page.reload(); await open();
  failure = await start('failure');
  failure.plainReason = /^服務啟動失敗：/.test(failure.notice || '') || /最近一次錯誤：/.test(failure.notice || '');
}
const ok = results.filter(r => r.started).map(r => r.seconds).sort((a, b) => a - b);
const median = ok.length ? (ok.length % 2 ? ok[(ok.length - 1) / 2] : (ok[ok.length / 2 - 1] + ok[ok.length / 2]) / 2) : null;
fs.writeFileSync(out, JSON.stringify({ label, base, results, median, failure, events }, null, 2) + '\n');
log(`median of ${ok.length} successful starts: ${median}`);
await browser.close();
