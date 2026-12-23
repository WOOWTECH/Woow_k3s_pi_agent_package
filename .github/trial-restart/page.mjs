// TRIAL BRANCH ONLY (GitHub-only, never merged): one Settings → Agent Connect visit right after a container (pod) start.
//   node page.mjs <base> <label> <out.json> <click|watch> <container-start-epoch-ms>
// click: like a user who presses 啟動服務 as soon as the page shows it (unless the service already shows as started);
//        the time runs from that click until the page settles. A failed press is retried once after 2 s.
// watch: never clicks; reloads the page every 3 s and records whether and when it shows 「服務已啟動 · …」 by itself.
import { chromium } from 'playwright';
import fs from 'node:fs';
const [base, label, out, mode, startedAtText] = process.argv.slice(2);
const containerStart = Number(startedAtText);
const STARTED = /^服務已啟動 · /; // the success line only (a failure text can contain 服務已啟動)
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 430, height: 900 } });
page.on('dialog', d => d.accept());
const text = sel => page.textContent(sel).then(v => (v || '').trim());
const events = [];
const log = m => { const line = `${new Date().toISOString()} ${label} ${m}`; console.log(line); events.push(line); };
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
const sinceStart = () => (Date.now() - containerStart) / 1000;
await page.goto(base + '/paseo/setup', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForSelector('#start', { timeout: 60000 });
const arrival = await until(n => !/讀取/.test(n), 60);
const result = { label, mode, arrival, arrivalSinceContainerStart: sinceStart(), press: null, retry: null };
async function press(kind) {
  await until((n, s) => s === '啟動服務', 30);
  const t0 = Date.now(); await page.click('#start');
  await until((n, s) => s === '啟動中…' || STARTED.test(n), 10);
  const n = await until((n, s) => s !== '啟動中…' && !/正在啟動|讀取/.test(n), 200);
  const r = { seconds: (Date.now() - t0) / 1000, started: STARTED.test(n || ''), notice: n, sinceContainerStart: sinceStart() };
  log(`${kind}: ${r.seconds.toFixed(2)} s started=${r.started}`);
  return r;
}
if (mode === 'click') {
  if (STARTED.test(arrival || '')) result.alreadyStarted = true;
  else {
    result.press = await press('press');
    if (!result.press.started) { await page.waitForTimeout(2000); result.retry = await press('retry'); }
  }
} else {
  // The page only polls while it is starting something itself, so the status is read again by reloading it every 3 s.
  let n = null; const end = Date.now() + 150000;
  while (Date.now() < end) {
    n = await until(n => !/讀取/.test(n), 30);
    if (STARTED.test(n || '') || /服務啟動失敗|最近一次錯誤/.test(n || '')) break;
    await page.waitForTimeout(3000);
    await page.reload({ waitUntil: 'domcontentloaded' }); await page.waitForSelector('#start', { timeout: 60000 });
  }
  result.watch = { started: STARTED.test(n || ''), notice: n, sinceContainerStart: sinceStart() };
  log(`watch: started=${result.watch.started} after ${result.watch.sinceContainerStart.toFixed(2)} s from container start`);
}
await page.waitForTimeout(3000);
result.final = await text('#notice');
result.events = events;
fs.writeFileSync(out, JSON.stringify(result, null, 2) + '\n');
await browser.close();
