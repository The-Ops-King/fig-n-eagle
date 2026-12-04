// True when one interval spans all of [start, end].
export function covers(intervals, start, end) {
  return intervals.some(([s, e]) => s <= start && e >= end);
}

// Which of the given hour starts can this person cover? They must be free from the top of the
// hour for `minFreeMinutes` (default: one full 45-minute call).
//
// For an hour already under way, check from now (rounded up to `stepMinutes`) to the end of
// the hour instead.
export function freeHours(intervals, hourStarts, minFreeMinutes = 45, { now = 0, stepMinutes = 30 } = {}) {
  const need = Math.min(minFreeMinutes, 60) * 60_000;
  const step = stepMinutes * 60_000;
  return hourStarts.filter((h) => {
    const end = h + 60 * 60_000;
    if (now <= h) return covers(intervals, h, h + need);
    if (now >= end) return false;
    const from = Math.ceil(now / step) * step;
    if (from >= end) return false;
    return covers(intervals, from, Math.min(from + need, end));
  });
}

// ---------- working hours minus busy time ----------
// GHL's free-slots answers "can a prospect book a call here", so it carries booking-page
// rules (slot grid, buffers, daily caps, notice). Hot-swap needs "is this person working and
// not busy", so it is built from the user's schedule, appointments and blocked time directly.

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

const hm = (s) => { const [h, m] = String(s).split(':').map(Number); return { hour: h, minute: m }; };

// Pick the schedule that governs hot-swap: the one attached to the on-call calendar, else
// all of the user's schedules together. null = the user has no schedule.
export function pickSchedules(schedules, onCallCalendarId) {
  if (!schedules?.length) return null;
  const onCall = schedules.filter((s) => (s.calendarIds || []).includes(onCallCalendarId));
  return onCall.length ? onCall : schedules;
}

// Working intervals [start, end] (ms) for the local dates `dayKeys` (YYYY-MM-DD, in each
// schedule's own timezone). A `date` rule replaces that weekday's hours on that date; a day
// with no rule is not worked. "00:00" as an end time means midnight at the end of the day.
export function workingIntervals(schedules, dayKeys, { zonedToUtc, nextDateKey, weekdayOf, parseDateKey }) {
  const out = [];
  for (const s of schedules) {
    for (const key of dayKeys) {
      const rules = s.rules || [];
      const dated = rules.find((r) => r.type === 'date' && r.date === key);
      const rule = dated || rules.find((r) => r.type === 'wday' && r.day === DAYS[weekdayOf(key)]);
      for (const iv of rule?.intervals || []) {
        const from = hm(iv.from), to = hm(iv.to);
        const start = zonedToUtc({ ...parseDateKey(key), ...from }, s.timezone);
        const endKey = to.hour === 0 && to.minute === 0 ? nextDateKey(key) : key;
        const end = zonedToUtc({ ...parseDateKey(endKey), ...to }, s.timezone);
        if (end > start) out.push([start, end]);
      }
    }
  }
  return mergeIntervals(out);
}

export function mergeIntervals(list) {
  const sorted = list.filter(([s, e]) => e > s).sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const [s, e] of sorted) {
    const last = merged[merged.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else merged.push([s, e]);
  }
  return merged;
}

// `intervals` minus every busy [start, end].
export function subtractBusy(intervals, busy) {
  let free = intervals.map(([s, e]) => [s, e]);
  for (const [bs, be] of mergeIntervals(busy)) {
    free = free.flatMap(([s, e]) => {
      if (be <= s || bs >= e) return [[s, e]];
      const parts = [];
      if (bs > s) parts.push([s, bs]);
      if (be < e) parts.push([be, e]);
      return parts;
    });
  }
  return free;
}
