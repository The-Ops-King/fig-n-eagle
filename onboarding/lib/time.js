// Time-zone helpers with no dependencies. All instants are epoch milliseconds.
const HOUR = 3_600_000;

export function parts(ms, timeZone) {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short',
  });
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return {
    year: +p.year, month: +p.month, day: +p.day,
    hour: +p.hour, minute: +p.minute, second: +p.second,
    weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday),
  };
}

function offsetAt(ms, timeZone) {
  const p = parts(ms, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

// Wall-clock time in `timeZone` -> epoch ms. Handles DST by re-checking the offset.
export function zonedToUtc({ year, month, day, hour = 0, minute = 0 }, timeZone) {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  let ms = guess - offsetAt(guess, timeZone);
  const second = guess - offsetAt(ms, timeZone);
  if (second !== ms) ms = second;
  return ms;
}

// Business-hours windows [startMs, endMs) for each local day touching [fromMs, toMs].
function windows(fromMs, toMs, bh, timeZone) {
  const out = [];
  const p = parts(fromMs, timeZone);
  for (let i = 0; ; i++) {
    const d = new Date(Date.UTC(p.year, p.month - 1, p.day + i));
    const y = d.getUTCFullYear(), m = d.getUTCMonth() + 1, day = d.getUTCDate();
    const start = zonedToUtc({ year: y, month: m, day, hour: bh.start }, timeZone);
    if (start > toMs) break;
    if (bh.days.includes(d.getUTCDay())) out.push([start, zonedToUtc({ year: y, month: m, day, hour: bh.end }, timeZone)]);
    if (i > 400) break;
  }
  return out;
}

// Milliseconds of business hours between two instants.
export function workingMsBetween(fromMs, toMs, bh, timeZone) {
  if (toMs <= fromMs) return 0;
  let total = 0;
  for (const [s, e] of windows(fromMs, toMs, bh, timeZone)) {
    const a = Math.max(s, fromMs), b = Math.min(e, toMs);
    if (b > a) total += b - a;
  }
  return total;
}

// End of the first business day that starts after `ms`'s own local day.
export function endOfNextBusinessDay(ms, bh, timeZone) {
  const p = parts(ms, timeZone);
  const todayEnd = zonedToUtc({ year: p.year, month: p.month, day: p.day, hour: 23, minute: 59 }, timeZone);
  const next = windows(todayEnd, todayEnd + 30 * 24 * HOUR, bh, timeZone).find(([s]) => s > todayEnd);
  return next ? next[1] : todayEnd + 24 * HOUR;
}

export function formatDateTime(ms, timeZone) {
  return new Intl.DateTimeFormat('en-US', { timeZone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(new Date(ms));
}
