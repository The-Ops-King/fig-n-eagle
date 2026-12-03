// Slack copy and delivery (incoming webhook, so buttons can only open links).
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const days = (n) => plural(Number(n), 'day');

export function settingsLink(biz, calendarId) {
  return biz.settingsUrl.replaceAll('{locationId}', biz.locationId).replaceAll('{calendarId}', calendarId);
}

function shortDate(ms, timeZone) {
  return new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', month: 'numeric', day: 'numeric' }).format(ms).replace(',', '');
}

// One alert as a few short lines: what happened, the numbers, what to do.
// `cal` = { name }, `r` = latest reading.
const lines = (label, cal, rows) => [`*${label}:* ${cal.name}`, ...rows.filter(Boolean)].join('\n');

export function eventText(ev, cal, r, { rules, timezone, now }) {
  if (ev.type === 'error') {
    return lines("CAN'T READ", cal, [`GHL failed on the last ${ev.checks} checks: ${ev.message}`, 'Suggested: Check the calendar in GHL. Alerts for it are paused until this clears.']);
  }
  if (ev.type === 'error_cleared') return lines('READABLE AGAIN', cal, ['Back to normal checks.']);
  if (ev.type === 'long') {
    const held = Math.floor((now - ev.since) / 86_400_000);
    return lines('WINDOW LONG', cal, [
      `Window: ${days(r.window)} since ${shortDate(ev.since, timezone)} (${days(held)})`,
      `Time Slots Available: ${r.calls}`,
      r.status === 'shrink' ? `Suggested: Shorten to ${days(r.suggestDays)}` : 'Suggested: Bring it back toward 3 days',
    ]);
  }
  if (ev.to === 'low') {
    const label = ev.reason === 'reminder' ? 'STILL LOW (REMINDER)' : ev.reason === 'extended' ? 'STILL LOW AFTER CHANGE' : 'RUNNING LOW';
    const longAlready = r.window >= rules.longWindowDays;
    return lines(label, cal, [
      `Time Slots Available: ${r.calls}`,
      ev.reason === 'extended' || longAlready ? `Window: ${days(r.window)}` : null,
      longAlready ? 'Suggested: Add closer hours (the window is already long)' : `Suggested: Open to ${days(r.suggestDays)}`,
    ]);
  }
  if (ev.to === 'shrink') {
    return lines('ROOM TO TIGHTEN', cal, [
      `Time Slots Available: ${r.calls} in ${days(r.window)}`,
      `Suggested: Shorten to ${days(r.suggestDays)} (still ${r.byDay[r.suggestDays - 1]} slots)`,
    ]);
  }
  return lines('BACK IN RANGE', cal, [`Time Slots Available: ${r.calls}`, `Window: ${days(r.window)}`]);
}

// items: [{ text, url }]
export function buildMessage(bizName, items) {
  const blocks = [{ type: 'context', elements: [{ type: 'mrkdwn', text: `*${bizName}* booking availability` }] }];
  for (const it of items) {
    const block = { type: 'section', text: { type: 'mrkdwn', text: it.text } };
    if (it.url) block.accessory = { type: 'button', text: { type: 'plain_text', text: 'Open calendar' }, url: it.url };
    blocks.push(block);
  }
  return { text: `${bizName} booking availability: ${items.map((i) => i.text.replace(/\*/g, '').split('\n')[0]).join(', ')}`.slice(0, 2900), blocks };
}

export async function postWebhook(url, payload, { fetchImpl = fetch } = {}) {
  if (!url) throw new Error('Missing Slack webhook URL');
  const res = await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  const body = await res.text();
  if (!res.ok || body !== 'ok') throw new Error(`Slack webhook ${res.status}: ${body.slice(0, 200)}`);
}
