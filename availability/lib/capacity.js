// Pure availability math. No I/O.
const DAY = 86_400_000;
const UNIT_MS = { mins: 60_000, minutes: 60_000, hours: 3_600_000, days: DAY, weeks: 7 * DAY, months: 30 * DAY };

// GHL "Date range" (allowBookingFor) in days, or null when the calendar has no limit.
export function windowDays(cal) {
  const n = Number(cal.allowBookingFor);
  if (!n || n <= 0) return null;
  const unit = UNIT_MS[cal.allowBookingForUnit || 'days'];
  if (!unit) throw new Error(`Unknown allowBookingForUnit "${cal.allowBookingForUnit}"`);
  return (n * unit) / DAY;
}

export function durationMs(cal) {
  const n = Number(cal.slotDuration);
  const unit = UNIT_MS[cal.slotDurationUnit || 'mins'];
  if (!n || !unit) throw new Error(`Bad slot duration ${cal.slotDuration} ${cal.slotDurationUnit}`);
  return n * unit;
}

// Max number of calls one person could take from their bookable start times without overlap.
// Greedy by earliest start is optimal when every call has the same length.
export function countCalls(slotStarts, durMs) {
  let n = 0;
  let freeFrom = -Infinity;
  for (const s of [...slotStarts].sort((a, b) => a - b)) {
    if (s >= freeFrom) { n++; freeFrom = s + durMs; }
  }
  return n;
}

// callsByDay[d - 1] = open calls (all closers added up) that start within d days from now.
export function callsByDay(memberSlots, durMs, now, maxDays) {
  const days = Math.ceil(maxDays);
  const out = [];
  for (let d = 1; d <= days; d++) {
    const end = now + Math.min(d, maxDays) * DAY;
    out.push(memberSlots.reduce((sum, slots) => sum + countCalls(slots.filter((s) => s >= now && s < end), durMs), 0));
  }
  return out;
}

// Status of one calendar right now. Two thresholds keep a calendar from flip-flopping:
//   low:    fewer than minCalls (6) open calls in the window. Once low, it stays low until it
//           reaches clearCalls (8), so 6 or 7 calls right after a low alert is still low.
//   shrink: a window at least one day shorter (never below minWindowDays) would still have
//           clearCalls (8), so shrinking can't drop it straight back to low.
//   ok:     neither
export function evaluate({ memberSlots, durMs, now, window, rules, wasLow = false }) {
  const byDay = callsByDay(memberSlots, durMs, now, window);
  const calls = byDay[byDay.length - 1] ?? 0;
  const shorter = window - 1;
  const callsShorter = shorter >= rules.minWindowDays ? byDay[Math.ceil(shorter) - 1] : null;
  let status = 'ok';
  let suggestDays = null;
  if (calls < rules.minCalls || (wasLow && calls < rules.clearCalls)) {
    status = 'low';
    suggestDays = Math.floor(window) + 1;
  } else if (callsShorter !== null && callsShorter >= rules.clearCalls) {
    status = 'shrink';
    suggestDays = byDay.findIndex((n, i) => i + 1 >= rules.minWindowDays && n >= rules.clearCalls) + 1;
  }
  return { status, calls, callsShorter, suggestDays, byDay };
}
