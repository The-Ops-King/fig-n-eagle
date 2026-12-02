// Read-only dry run against live GHL: prints each calendar's reading. Posts nothing, saves nothing.
//   GHL_PIT_FIG_N_EAGLE=pit-... node scripts/preview.js
import { loadConfig } from '../lib/config.js';
import { ghlClient } from '../lib/ghl.js';
import { readCalendar } from '../lib/run.js';

const cfg = loadConfig();
const now = Date.now();
for (const biz of cfg.businesses) {
  if (!process.env[biz.tokenEnv]) { console.log(`${biz.name}: skipped, ${biz.tokenEnv} not set`); continue; }
  const ghl = ghlClient(process.env[biz.tokenEnv]);
  for (const cal of biz.calendars) {
    const r = await readCalendar(ghl, cal.id, { now, rules: cfg.rules, timezone: biz.timezone });
    console.log(biz.name, '|', cal.name, '|', r.error ? `ERROR ${r.error}` : `${r.status} window=${r.window}d calls=${r.calls} byDay=${r.byDay.join(',')} suggest=${r.suggestDays}`);
  }
}
