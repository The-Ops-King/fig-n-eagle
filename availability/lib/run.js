// One check of every configured business: read GHL, update state, post what changed.
import { windowDays, durationMs, evaluate } from './capacity.js';
import { step } from './rules.js';
import { eventText, buildMessage, settingsLink } from './slack.js';

// GHL rate-limits bursts per location (and the token is shared with Hot Swap), so keep requests few at a time.
const MEMBER_CONCURRENCY = 3;

export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); } };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

// Reading for one calendar: { window, calls, callsShorter, status, suggestDays, byDay } or { error }.
export async function readCalendar(ghl, calId, { now, rules, timezone, wasLow = false }) {
  try {
    const cal = await ghl.calendar(calId);
    const window = windowDays(cal);
    if (window === null) return { error: 'This calendar has no date range set, so there is no window to check.' };
    const members = (cal.teamMembers || []).filter((m) => m.selected !== false && m.userId);
    if (!members.length) return { error: 'No team members are assigned to this calendar.' };
    const end = now + (Math.ceil(window) + 1) * 86_400_000; // GHL trims to its own date range
    const memberSlots = await mapLimit(members, MEMBER_CONCURRENCY, (m) => ghl.freeSlots(calId, m.userId, now, end, timezone));
    return { window, ...evaluate({ memberSlots, durMs: durationMs(cal), now, window, rules, wasLow, timeZone: timezone }) };
  } catch (e) {
    return { error: e.message };
  }
}

// The cron runs every fastCheckMinutes (10). A calendar is checked that often while it's low (or
// turning low) and for fastAfterChangeMinutes (60) after its window was made longer; otherwise
// every checkMinutes (60). A 1 minute allowance absorbs cron timing jitter.
export function isDue(prev, now, rules) {
  if (!prev?.checked_at) return true;
  const mins = (now - new Date(prev.checked_at).getTime()) / 60_000 + 1;
  const fast = prev.status === 'low' || prev.pending_status === 'low'
    || (prev.fast_until && new Date(prev.fast_until).getTime() > now);
  return mins >= (fast ? rules.fastCheckMinutes : rules.checkMinutes);
}

// deps: { ghl, loadRows, saveRow, post, now, all? }
export async function checkBusiness(biz, rules, deps) {
  const { now } = deps;
  const prevRows = await deps.loadRows(biz.key);
  const results = [];
  const skipped = [];
  for (const cal of biz.calendars) { // one calendar at a time, see MEMBER_CONCURRENCY
    const prev = prevRows.get(cal.id) || null;
    if (!deps.all && !isDue(prev, now, rules)) { skipped.push(cal.name); continue; }
    const reading = await readCalendar(deps.ghl, cal.id, { now, rules, timezone: biz.timezone, wasLow: prev?.status === 'low' });
    const { row, events } = step(prev, reading, now, rules);
    results.push({ cal, reading, row, events });
  }

  const items = results.flatMap(({ cal, reading, events }) => events.map((ev) => ({
    text: eventText(ev, cal, reading, { rules, timezone: biz.timezone, now }),
    url: ev.type === 'error_cleared' ? null : settingsLink(biz, cal.id),
  })));

  // Post first, then save. If Slack fails, nothing is saved and the next check tries again.
  if (items.length) await deps.post(buildMessage(biz.name, items));
  for (const { cal, row } of results) await deps.saveRow(cal.id, biz.key, row);

  return {
    checked: results.map(({ cal, reading, row, events }) => ({
      calendar: cal.name, status: row.status, pending: row.pending_status, window: reading.window ?? null,
      calls: reading.calls ?? null, error: reading.error ?? null, posted: events.map((e) => e.to || e.type),
    })),
    skipped,
  };
}
