// Decides what changed for one calendar and what to post. Pure: (previous row, new reading) -> (next row, events).
const HOUR = 3_600_000;

export function step(prev, reading, now, rules) {
  const base = prev ? { ...prev } : {
    status: null, pending_status: null, pending_count: 0, window_days: null, long_since: null,
    long_alerted: false, error_count: 0, error_alerted: false, last_calls: null, last_calls_short: null,
  };
  const events = [];

  if (reading.error) {
    const row = { ...base, error_count: base.error_count + 1, checked_at: new Date(now) };
    if (row.error_count >= rules.errorChecks && !row.error_alerted) {
      row.error_alerted = true;
      events.push({ type: 'error', message: reading.error, checks: row.error_count });
    }
    return { row, events };
  }

  const row = {
    ...base, error_count: 0, error_alerted: false, window_days: reading.window,
    last_calls: reading.calls, last_calls_short: reading.callsShorter, checked_at: new Date(now),
  };
  if (base.error_alerted) events.push({ type: 'error_cleared' });

  // How long the window has been "long" (6 or 7+ days). Reset as soon as it drops below.
  const isLong = reading.window >= rules.longWindowDays;
  if (!isLong) { row.long_since = null; row.long_alerted = false; }
  else if (!base.long_since || Number(base.window_days) < rules.longWindowDays) { row.long_since = new Date(now); row.long_alerted = false; }
  if (isLong && !row.long_alerted && now - new Date(row.long_since).getTime() >= rules.longWindowHours * HOUR) {
    row.long_alerted = true;
    events.push({ type: 'long', since: new Date(row.long_since).getTime() });
  }

  // Status changes must hold for confirmChecks checks in a row, so a calendar that hovers around
  // the threshold doesn't post every hour. The first check ever reports anything not ok at once.
  if (base.status === null) {
    row.status = reading.status;
    if (reading.status !== 'ok') events.push({ type: 'status', from: null, to: reading.status });
  } else if (reading.status === base.status) {
    row.pending_status = null; row.pending_count = 0;
  } else {
    const count = base.pending_status === reading.status ? base.pending_count + 1 : 1;
    if (count >= rules.confirmChecks) {
      row.status = reading.status; row.pending_status = null; row.pending_count = 0;
      events.push({ type: 'status', from: base.status, to: reading.status });
    } else {
      row.pending_status = reading.status; row.pending_count = count;
    }
  }
  return { row, events };
}
