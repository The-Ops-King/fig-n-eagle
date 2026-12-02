// Slack copy and delivery (incoming webhook, so buttons can only open links).
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const days = (n) => plural(Number(n), 'day');
const dayWindow = (n) => `${Number(n)}-day`;

export function settingsLink(biz, calendarId) {
  return biz.settingsUrl.replaceAll('{locationId}', biz.locationId).replaceAll('{calendarId}', calendarId);
}

function shortDate(ms, timeZone) {
  return new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', month: 'numeric', day: 'numeric' }).format(ms).replace(',', '');
}

// One line of text for one event. `cal` = { name }, `r` = latest reading.
export function eventText(ev, cal, r, { rules, timezone, now }) {
  const name = `*${cal.name}*`;
  if (ev.type === 'error') {
    return `Couldn't read ${name} from GHL on the last ${ev.checks} checks, so it isn't being watched until that clears. GHL said: ${ev.message}`;
  }
  if (ev.type === 'error_cleared') return `${name} is readable again, back to normal checks.`;
  if (ev.type === 'long') {
    const held = Math.floor((now - ev.since) / 86_400_000);
    return `${name} has had a ${dayWindow(r.window)} booking window since ${shortDate(ev.since, timezone)} (${days(held)}). The goal is 3 days, 4 or 5 is fine.`;
  }
  if (ev.to === 'low') {
    const head = ev.reason === 'reminder'
      ? `Reminder: ${name} is still running low, ${plural(r.calls, 'open call')} in its ${dayWindow(r.window)} window.`
      : ev.reason === 'extended'
      ? `${name} is still low after the change: ${plural(r.calls, 'open call')} in its ${dayWindow(r.window)} window.`
      : `${name} is running low: ${plural(r.calls, 'open call')} left in its ${dayWindow(r.window)} window.`;
    return r.window >= rules.longWindowDays
      ? `${head} The window is already long, so this needs more closer hours, not another day.`
      : `${head} Opening day ${r.suggestDays} would give leads more times to pick from.`;
  }
  if (ev.to === 'shrink') {
    return `${name} has room to tighten: ${plural(r.calls, 'open call')} in its ${dayWindow(r.window)} window, and ${r.byDay[r.suggestDays - 1]} of them are in the first ${days(r.suggestDays)}. The window could come down to ${days(r.suggestDays)}.`;
  }
  return `${name} is back in range: ${plural(r.calls, 'open call')} in its ${dayWindow(r.window)} window.`;
}

// items: [{ text, url }]
export function buildMessage(bizName, items) {
  const blocks = [{ type: 'context', elements: [{ type: 'mrkdwn', text: `*${bizName}* booking availability` }] }];
  for (const it of items) {
    const block = { type: 'section', text: { type: 'mrkdwn', text: it.text } };
    if (it.url) block.accessory = { type: 'button', text: { type: 'plain_text', text: 'Open calendar' }, url: it.url };
    blocks.push(block);
  }
  return { text: `${bizName} booking availability: ${items.map((i) => i.text.replace(/\*/g, '')).join(' ')}`.slice(0, 2900), blocks };
}

export async function postWebhook(url, payload, { fetchImpl = fetch } = {}) {
  if (!url) throw new Error('Missing Slack webhook URL');
  const res = await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  const body = await res.text();
  if (!res.ok || body !== 'ok') throw new Error(`Slack webhook ${res.status}: ${body.slice(0, 200)}`);
}
