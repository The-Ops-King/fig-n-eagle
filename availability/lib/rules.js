// Decides what changed for one calendar and what to post. Pure: (previous row, new reading) -> (next row, events).
const HOUR = 3_600_000;

// Posting limits per calendar:
//   up:      running low (open another day). Never held back. Posts once per window size: again
//            right away if the window was made longer and it's still low, otherwise a reminder
//            once per lowReminderHours (24).
//   tighten: room to tighten, long window. At most once per tightenCooldownHours (24), and not
//            within cooldownHours (12) of any other post.
//   other:   back in range. Not within cooldownHours (12) of any other post.
// A post that is held back isn't dropped: it stays pending and posts on the first check after the
// limit passes, if it's still true then. Errors are about the checker, not availability, so they
// aren't limited (they already post once per outage).
const KIND = { low: 'up', shrink: 'tighten', ok: 'other' };

export function step(prev, reading, now, rules) {
  const base = prev ? { ...prev } : {
    status: null, pending_status: null, pending_count: 0, window_days: null, long_since: null,
    long_alerted: false, error_count: 0, error_alerted: false, last_calls: null, last_calls_short: null,
    last_posted_at: null, last_tighten_at: null, low_window: null, last_low_at: null, fast_until: null, status_window: null,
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
  // Window made longer: watch closely for the next hour in case the new day fills up fast.
  if (base.window_days != null && reading.window > Number(base.window_days)) {
    row.fast_until = new Date(now + rules.fastAfterChangeMinutes * 60_000);
  }

  const hoursSince = (t) => (t ? (now - new Date(t).getTime()) / HOUR : Infinity);
  const allowed = (kind) => kind === 'up' || (
    hoursSince(row.last_posted_at) >= rules.cooldownHours
    && (kind !== 'tighten' || hoursSince(row.last_tighten_at) >= rules.tightenCooldownHours));
  const posted = (kind, ev) => {
    events.push(ev);
    row.last_posted_at = new Date(now);
    if (kind === 'tighten') row.last_tighten_at = new Date(now);
    if (ev.to === 'low') { row.low_window = reading.window; row.last_low_at = new Date(now); }
    if (ev.type === 'status') row.status_window = reading.window;
  };

  // Status changes must hold for confirmChecks checks in a row, so a calendar that hovers around
  // the threshold doesn't post every hour. The first check ever reports anything not ok at once.
  if (base.status === null) {
    row.status = reading.status;
    row.pending_status = null; row.pending_count = 0;
    if (reading.status !== 'ok') posted(KIND[reading.status], { type: 'status', from: null, to: reading.status });
  } else if (reading.status === base.status) {
    row.pending_status = null; row.pending_count = 0;
    // Still low after the window was made longer: say so right away, it needs another day.
    // Same window and nobody acted: one reminder per lowReminderHours (24), 0 = never.
    if (reading.status === 'low' && reading.window > Number(base.low_window ?? Infinity)) {
      posted('up', { type: 'status', from: 'low', to: 'low', reason: 'extended' });
    } else if (reading.status === 'low' && rules.lowReminderHours > 0 && hoursSince(row.last_low_at) >= rules.lowReminderHours) {
      posted('up', { type: 'status', from: 'low', to: 'low', reason: 'reminder' });
    }
  } else {
    const count = base.pending_status === reading.status ? base.pending_count + 1 : 1;
    const kind = KIND[reading.status];
    // Back in range is only news if someone changed the window since the last alert. Recovering on
    // its own (bookings cancelled, or a fresh day entering GHL's window at midnight) is silent.
    const alertWindow = base.status_window ?? (base.status === 'low' ? base.low_window : null) ?? reading.window;
    const silent = reading.status === 'ok' && Number(alertWindow) === reading.window;
    if (count >= rules.confirmChecks && (silent || allowed(kind))) {
      row.status = reading.status; row.pending_status = null; row.pending_count = 0;
      if (silent) row.status_window = reading.window;
      else posted(kind, { type: 'status', from: base.status, to: reading.status });
    } else {
      row.pending_status = reading.status; row.pending_count = count;
    }
  }

  // How long the window has been "long" (6 or 7+ days). Reset as soon as it drops below.
  const isLong = reading.window >= rules.longWindowDays;
  if (!isLong) { row.long_since = null; row.long_alerted = false; }
  else if (!base.long_since || Number(base.window_days) < rules.longWindowDays) { row.long_since = new Date(now); row.long_alerted = false; }
  if (isLong && !row.long_alerted && now - new Date(row.long_since).getTime() >= rules.longWindowHours * HOUR && allowed('tighten')) {
    row.long_alerted = true;
    posted('tighten', { type: 'long', since: new Date(row.long_since).getTime() });
  }
  return { row, events };
}
