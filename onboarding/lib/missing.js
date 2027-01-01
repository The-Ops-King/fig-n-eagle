// End-of-day list of closer forms still missing, posted once a day in Slack (config missingForms).
// Only first payments of new clients get a form, so renewals and later payments never show up here.
// A client stays on the list every day until their form is submitted. Nothing is posted on a day with
// nothing missing. Off until the form goes live (launchedAt); payments before it never count.

const parts = (ms, timeZone) => Object.fromEntries(new Intl.DateTimeFormat('en-US', {
  timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
}).formatToParts(new Date(ms)).map((p) => [p.type, p.value]));

// The local day (YYYY-MM-DD) and hour (0-23) in the client's time zone.
export function localNow(ms, timeZone) {
  const p = parts(ms, timeZone);
  return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
}

const money = (c) => (c == null ? null
  : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: c % 100 ? 2 : 0 }).format(c / 100));
// A deposit whose balance was paid waits on the form since the balance.
const balanceOf = (r) => (typeof r.balance === 'string' ? JSON.parse(r.balance) : r.balance) || null;
const paidAtOf = (r) => balanceOf(r)?.paidAt || r.paid_at || r.received_at;
const shortDay = (iso, timeZone) => new Intl.DateTimeFormat('en-US', { timeZone, month: 'short', day: 'numeric' }).format(new Date(iso));
const userName = (u) => u && (u.name || [u.firstName, u.lastName].filter(Boolean).join(' ') || u.email);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// One entry per client (a deposit and its balance count once), oldest payment first.
export function missingList(rows) {
  const byClient = new Map();
  for (const r of rows) {
    const key = r.contact_id || (r.email || '').toLowerCase() || r.id;
    const at = paidAtOf(r);
    const seen = byClient.get(key);
    if (!seen || at < paidAtOf(seen)) byClient.set(key, r);
  }
  return [...byClient.values()].sort((a, b) => String(paidAtOf(a)).localeCompare(String(paidAtOf(b))));
}

export function missingText(cfg, list, { users = [], nowMs }) {
  const tz = cfg.timezone;
  const mention = cfg.missingForms.mention ? `<@${cfg.missingForms.mention}> ` : '';
  const lines = list.map((r) => {
    const at = paidAtOf(r);
    const days = Math.floor((nowMs - Date.parse(at)) / 86_400_000);
    const program = cfg.programs.find((p) => p.key === r.program_key)?.name;
    const closer = userName(users.find((u) => u.id === r.closer_user_id));
    return '• ' + [
      `*${r.name || r.email || 'Unknown buyer'}*`,
      program,
      [money(balanceOf(r)?.amountCents ?? r.amount_cents), balanceOf(r) ? 'balance' : null, `paid ${shortDay(at, tz)}`].filter(Boolean).join(' '),
      closer ? `closer ${closer}` : 'no closer found',
      days >= 1 ? `${plural(days, 'day')} waiting` : null,
      r.status === 'error' ? 'needs a look' : null,
    ].filter(Boolean).join(' · ');
  });
  return [
    `${mention}${plural(list.length, 'new client')} paid with no closer form yet. Their agreement isn't sent until the form is in.`,
    ...lines,
  ].join('\n');
}

// Called by the hourly cron. Posts at or after missingForms.hour (local), once per local day.
export async function missingFormsReport(deps) {
  const { cfg, store } = deps;
  const mf = cfg.missingForms;
  if (!mf || !cfg.launchedAt) return 'off';
  const nowMs = deps.now ? deps.now() : Date.now();
  const { day, hour } = localNow(nowMs, cfg.timezone);
  if (hour < (mf.hour ?? 17)) return 'not yet';
  if (!(await store.claimDaily('missing_forms', day))) return 'already sent';
  try {
    const list = missingList(await store.openForms(cfg.launchedAt));
    if (!list.length) return 'none missing';
    const users = await deps.ghl.users().catch((e) => { console.error('users failed', e); return []; });
    await deps.slack.post({ channel: mf.slackChannel, text: missingText(cfg, list, { users, nowMs }) });
    return `posted ${list.length}`;
  } catch (e) {
    // Lets the next hourly run try again today.
    await store.releaseDaily('missing_forms', day);
    throw e;
  }
}
