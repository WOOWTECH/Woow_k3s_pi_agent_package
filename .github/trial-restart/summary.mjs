// TRIAL BRANCH ONLY: one line per page visit, for the job summary.
import fs from 'node:fs';
for (const file of fs.readdirSync('.').filter(f => /^page-.*\.json$/.test(f)).sort((a, b) => parseInt(a.slice(5)) - parseInt(b.slice(5)))) {
  const r = JSON.parse(fs.readFileSync(file));
  const f = x => x ? `${x.started ? 'ok' : 'FAIL'} ${x.seconds?.toFixed?.(2) ?? ''}s${x.started ? '' : ' "' + x.notice + '"'}` : '-';
  if (r.mode === 'click') console.log(`${r.label}: arrival="${r.arrival}" ${r.alreadyStarted ? 'already started' : `press=${f(r.press)} retry=${f(r.retry)}`}`);
  else console.log(`${r.label}: arrival="${r.arrival}" watch=${r.watch.started ? 'started' : 'NOT started'} at ${r.watch.sinceContainerStart.toFixed(2)}s from container start${r.watch.started ? '' : ' "' + r.watch.notice + '"'}`);
}
