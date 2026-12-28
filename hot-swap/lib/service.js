// Orchestration: GHL + Slack + DB. Each exported function is one user-visible action.
import { coverageHours, headcountFor, dayCoverage } from './config.js';
import { freeHours, pickSchedules, workingIntervals, subtractBusy } from './availability.js';
import { planWeek } from './roster.js';
import { HOUR, addDays, dateKey, nextDateKey, hourStart, hourLabel, formatDay, formatTime, weekdayOf, zonedToUtc, parseDateKey } from './time.js';
import { mention } from './slack.js';
import { formatDayShort } from './views.js';
import * as store from './db.js';

// ---------- people ----------

// The pool, straight from GHL: every active calendar in the closers' calendar group is one
// closer (its owner), using that calendar for availability. Adding a closer's calendar to the
// group during onboarding is all it takes. `include` adds setters/others; `exclude` removes.
export async function poolFromGhl(cfg, ghl, overrides = []) {
  const pool = cfg.pool;
  const byId = new Map();
  if (pool.closerCalendarGroupId) {
    for (const cal of await ghl.calendarsInGroup(pool.closerCalendarGroupId)) {
      const owner = (cal.teamMembers || [])[0]?.userId;
      if (!owner || (cal.teamMembers || []).length !== 1 || byId.has(owner)) continue;
      const u = await ghl.user(owner);
      if (!u || u.deleted) continue;
      byId.set(owner, { name: u.name || [u.firstName, u.lastName].filter(Boolean).join(' '), firstName: u.firstName, ghlUserId: owner, email: (u.email || '').toLowerCase(), role: 'closer', availabilityCalendarId: cal.id });
    }
  }
  for (const p of pool.include || []) byId.set(p.ghlUserId, { role: 'setter', ...p });
  for (const id of pool.exclude || []) byId.delete(id);
  // Slack-made changes (/hotswap add|remove) win over the group and config.
  for (const o of overrides) {
    if (o.action === 'remove') byId.delete(o.ghl_user_id);
    else if (o.action === 'add' && byId.has(o.ghl_user_id)) {
      if (o.slack_user_id) byId.get(o.ghl_user_id).slackUserId = o.slack_user_id; // linked from Slack
    } else if (o.action === 'add') {
      byId.set(o.ghl_user_id, { name: o.name, ghlUserId: o.ghl_user_id, email: o.email, role: o.availability_calendar_id ? 'closer' : 'added', slackUserId: o.slack_user_id, availabilityCalendarId: o.availability_calendar_id || null });
    }
  }
  return [...byId.values()].map((p) => ({ ...p, id: p.ghlUserId }));
}

export async function resolvePeople(cfg, slack, ghl) {
  const slackIds = cfg.pool.slackUserIds || {};
  const overrides = await store.poolOverrides(cfg.client).catch((e) => { console.error('pool overrides', e.message); return []; });
  const people = await Promise.all((await poolFromGhl(cfg, ghl, overrides)).map(async (p) => ({
    ...p,
    slackUserId: slackIds[p.ghlUserId] || p.slackUserId || (await slack.userIdByEmail(p.email)),
  })));
  const m = cfg.slack.manager || {};
  const manager = { ...m, slackUserId: m.slackUserId || (await slack.userIdByEmail(m.email)) };
  // Admins can run every manager command; only the manager gets the alerts and escalation tags.
  const admins = (cfg.slack.admins || []).map((a) => a.slackUserId).filter(Boolean);
  return { people, manager, admins, byId: new Map(people.map((p) => [p.id, p])) };
}

export async function personForSlackUser(team, slack, slackUserId) {
  const direct = team.people.find((p) => p.slackUserId === slackUserId);
  if (direct) return direct;
  const email = await slack.emailByUserId(slackUserId).catch(() => null);
  return team.people.find((p) => p.email && p.email.toLowerCase() === email) || null;
}

// Manager or admin: may run manager commands and act on anyone's hours.
export const isManager = (team, slackUserId) => !!slackUserId
  && (team.manager.slackUserId === slackUserId || (team.admins || []).includes(slackUserId));

// ---------- availability ----------

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k]); }
  }));
  return out;
}

// For each person: which local hours they can be on call, plus their call load that day.
// Free = inside their GHL working hours (Availability schedule) and not busy: no appointment
// on any calendar (on-call shifts excluded) and no blocked time (including Google/Outlook busy
// time GHL syncs in). Someone with no schedule counts as working all day.
//
// availabilityRange: several days in one pass (one schedule/events/blocks read per person).
//   days: [{ day, hours }]  ->  people with byDay: Map<day, { free, load }> and open (their
//   working hours across those days; coverage hours when they have no schedule).
// One person's working time minus busy time over [from, to). `fallback`: working intervals to
// use when they have no GHL schedule (they count as working all of it).
async function personFreeTime(cfg, ghl, p, from, to, dayKeys, fallback) {
  const [schedules, events, blocks] = await Promise.all([
    ghl.userSchedules(p.ghlUserId),
    ghl.userEvents(p.ghlUserId, from - 12 * HOUR, to + 12 * HOUR),
    ghl.blockedSlots(p.ghlUserId, from - 12 * HOUR, to + 12 * HOUR),
  ]);
  const picked = pickSchedules(schedules, cfg.ghl.onCall?.calendarId);
  const working = picked
    ? workingIntervals(picked, [...new Set(dayKeys)], { zonedToUtc, nextDateKey, weekdayOf, parseDateKey })
    : fallback;
  const busy = [...events, ...blocks].map((e) => [Date.parse(e.startTime), Date.parse(e.endTime)]);
  return { picked, events, working, freeTime: subtractBusy(working, busy) };
}

// Who is free to take a call starting at `start`: the same test the roster uses (working hours,
// no other call or blocked time, on-call shifts don't count as busy), applied from the call's
// start (or from now, if it has started) for coverage.minFreeMinutes (default 45).
export async function freeForCall(cfg, ghl, people, start, now = Date.now()) {
  const tz = cfg.timezone;
  const day = dateKey(start, tz);
  const bounds = [[hourStart(day, 0, tz), hourStart(nextDateKey(day), 0, tz)]];
  const dayKeys = [dateKey(bounds[0][0] - 12 * HOUR, 'UTC'), day, nextDateKey(day)];
  const results = await mapLimit(people, 4, async (p) => {
    try {
      const { freeTime } = await personFreeTime(cfg, ghl, p, bounds[0][0], bounds[0][1], dayKeys, bounds);
      return freeHours(freeTime, [start], cfg.coverage.minFreeMinutes ?? 45, { now, stepMinutes: 5 }).length ? p : null;
    } catch (e) {
      console.error(`free check failed for ${p.name}:`, e.message);
      return null;
    }
  });
  return results.filter(Boolean);
}

// The "who's free" line on a hot-swap alert.
export function freeLine(team, free) {
  return free.length
    ? `Free then: ${free.map((p) => mention(p.slackUserId, p.name)).join(' ')}`
    : `Nobody is free then. ${mention(team.manager.slackUserId, team.manager.name)}, this call needs cover.`;
}

export async function availabilityRange(cfg, ghl, people, days, now = Date.now()) {
  const tz = cfg.timezone;
  if (!days.length) return people.map((p) => ({ ...p, byDay: new Map(), open: 0 }));
  const bounds = days.map(({ day }) => [hourStart(day, 0, tz), hourStart(nextDateKey(day), 0, tz)]);
  const from = bounds[0][0];
  const to = bounds[bounds.length - 1][1];
  // Local dates around the window, so schedules in any timezone are expanded for every ET day.
  const dayKeys = [dateKey(from - 12 * HOUR, 'UTC'), ...days.map((d) => d.day), nextDateKey(days[days.length - 1].day)];

  return mapLimit(people, 4, async (p) => {
    try {
      const { picked, events, working, freeTime } = await personFreeTime(cfg, ghl, p, from, to, dayKeys, bounds);
      const byDay = new Map();
      let openMs = 0;
      days.forEach(({ day, hours }, i) => {
        const [dayStart, dayEnd] = bounds[i];
        const starts = new Map(hours.map((h) => [hourStart(day, h, tz), h]));
        const free = new Set(freeHours(freeTime, [...starts.keys()], cfg.coverage.minFreeMinutes ?? 45,
          { now, stepMinutes: 5 }).map((ms) => starts.get(ms)));
        const load = events.filter((e) => Date.parse(e.startTime) >= dayStart && Date.parse(e.startTime) < dayEnd).length;
        byDay.set(day, { free, load });
        openMs += picked
          ? working.reduce((n, [a, b]) => n + Math.max(0, Math.min(b, dayEnd) - Math.max(a, dayStart)), 0)
          : hours.length * HOUR;
      });
      return { ...p, byDay, open: openMs / HOUR };
    } catch (e) {
      console.error(`availability failed for ${p.name}:`, e.message);
      return { ...p, byDay: new Map(days.map(({ day }) => [day, { free: new Set(), load: 0 }])), open: 0, error: e.message };
    }
  });
}

// One day, as { ...person, free, load }.
export async function availability(cfg, ghl, people, day, hours) {
  return (await availabilityRange(cfg, ghl, people, [{ day, hours }]))
    .map(({ byDay, open, ...p }) => ({ ...p, ...byDay.get(day) }));
}

// Hours still worth covering: configured window, skip the day if not a coverage day,
// skip hours that have already ended.
export async function loadRules(cfg) {
  return store.coverageRules(cfg.client).catch((e) => {
    if (!/DATABASE_URL/.test(e.message)) console.error('coverage rules', e.message);
    return [];
  });
}

// All coverage hours for the day after applying /hotswap dates rules.
export async function hoursForDay(cfg, day, rules) {
  return dayCoverage(cfg, day, rules ?? await loadRules(cfg), weekdayOf(day)).hours;
}

// Coverage hours that haven't ended yet.
export async function hoursToCover(cfg, day, now = Date.now(), rules) {
  return (await hoursForDay(cfg, day, rules)).filter((h) => hourStart(day, h, cfg.timezone) + HOUR > now);
}

// ---------- roster ----------

// Days the planner looks at, starting with `day` (coverage.planDays, default 7).
export function planDays(cfg, day) {
  const n = Math.max(1, Math.min(14, cfg.coverage.planDays ?? 7));
  return Array.from({ length: n }, (_, i) => addDays(day, i));
}

// Plan (and optionally apply) the roster for `day` and the days after it (the week ahead), so
// closers get their hours before calls fill their calendars. Returns `day`'s result plus
// `week`: Map<day, { hours, assignments, gaps }> for every planned day.
// apply=false: preview only (evening gap check). apply=true: create GHL on-call appointments
// + DB rows, release auto picks the new plan moved, trim overstaffed hours.
// fillOnly=true: every existing hour stays with its person; only open hours get filled
// (used when someone leaves the pool, so nobody else's hours move).
export async function buildRoster(cfg, { ghl, team, day, apply, now = Date.now(), days, fillOnly = false }) {
  const rules = await loadRules(cfg);
  const keys = days || planDays(cfg, day);
  const plannedDays = [];
  const errors = [];
  for (const key of keys) {
    const hours = await hoursToCover(cfg, key, now, rules);
    if (apply) {
      errors.push(...await repairSlots(cfg, ghl, team, key));
      errors.push(...await trimOverstaffed(cfg, ghl, team, key));
      if (!fillOnly) errors.push(...await releaseUncovered(cfg, ghl, team, key, await hoursForDay(cfg, key, rules), now));
    }
    const existing = apply ? await store.activeSlots(cfg.client, key) : [];
    // Hours people took or were given, and hours under way or over, stay put (and count toward
    // that person's totals). Future auto picks are only a preference: the planner keeps them
    // unless the week can be shared out more fairly or the person is no longer free.
    const locked = new Map();
    const current = new Map();
    const autoSlot = new Map();
    for (const s of existing) {
      const started = hourStart(key, s.hour, cfg.timezone) <= now;
      const into = !fillOnly && s.source === 'auto' && !started && hours.includes(s.hour) ? current : locked;
      into.set(s.hour, [...(into.get(s.hour) || []), s.ghl_user_id]);
      if (into === current) autoSlot.set(`${s.hour}|${s.ghl_user_id}`, s);
    }
    plannedDays.push({ key, hours, headcount: (h) => headcountFor(cfg, h), locked, current, autoSlot });
  }

  const [avail, recent] = await Promise.all([
    availabilityRange(cfg, ghl, team.people, plannedDays.map((d) => ({ day: d.key, hours: d.hours })), now),
    recentHours(cfg, keys[0]),
  ]);
  // If we couldn't read someone's calendar, don't move them off hours they already have.
  for (const p of avail.filter((x) => x.error)) {
    for (const d of plannedDays) {
      for (const [hour, ids] of d.current) {
        if (!ids.includes(p.id)) continue;
        d.current.set(hour, ids.filter((id) => id !== p.id));
        d.locked.set(hour, [...(d.locked.get(hour) || []), p.id]);
        d.autoSlot.delete(`${hour}|${p.id}`);
      }
    }
  }
  errors.push(...avail.filter((p) => p.error).map((p) => `${p.name}: ${p.error}`));
  const plan = planWeek({
    days: plannedDays,
    people: avail.map((p) => ({ ...p, recent: recent.get(p.id) || 0 })),
    maxPerDay: cfg.coverage.maxHoursPerDay ?? Infinity,
    maxPerDayHard: cfg.coverage.maxHoursPerDayLimit ?? Infinity,
    maxConsecutive: cfg.coverage.maxConsecutiveHours ?? 3,
  });

  if (apply) {
    for (const d of plannedDays) {
      const { assignments } = plan.get(d.key);
      // Release auto picks the new plan moved to someone else, then book the new picks. If a
      // release fails, that hour keeps its old person and gets no new one (never two at once).
      const stuck = new Set();
      for (const slot of d.autoSlot.values()) {
        if ((assignments.get(slot.hour) || []).includes(slot.ghl_user_id)) continue;
        try {
          if (slot.block_event_id) await ghl.deleteEvent(slot.block_event_id);
          await store.releaseSlot(slot.id);
        } catch (e) {
          stuck.add(slot.hour);
          errors.push(`${team.byId.get(slot.ghl_user_id)?.name || slot.ghl_user_id} ${formatDayShort(d.key)} ${hourLabel(slot.hour)}: ${e.message}`);
        }
      }
      for (const [hour, ids] of assignments) {
        for (const id of ids) {
          if (stuck.has(hour) || (d.locked.get(hour) || []).includes(id) || d.autoSlot.has(`${hour}|${id}`)) continue;
          try {
            await assignHour(cfg, ghl, { day: d.key, hour, ghlUserId: id, source: 'auto', team });
          } catch (e) {
            errors.push(`${team.byId.get(id)?.name} ${formatDayShort(d.key)} ${hourLabel(hour)}: ${e.message}`);
          }
        }
      }
    }
  }
  const week = new Map(plannedDays.map((d) => [d.key, { hours: d.hours, ...plan.get(d.key) }]));
  const first = week.get(day) || { hours: [], assignments: new Map(), gaps: [] };
  return { day, ...first, week, errors };
}

// On-call hours each person had over the previous week, so round robin carries across days.
async function recentHours(cfg, day) {
  const out = new Map();
  const rows = await store.slotsBetween(cfg.client, addDays(day, -7), addDays(day, -1)).catch((e) => {
    console.error('recent hours', e.message);
    return [];
  });
  for (const r of rows) if (r.status === 'active') out.set(r.ghl_user_id, (out.get(r.ghl_user_id) || 0) + 1);
  return out;
}

// "(Tyler) Hot Swap On-Call". First name, skipping a leading initial ("J Tyler Ray" -> "Tyler").
export function shortName(p) {
  const words = String(p?.firstName || p?.name || '').trim().split(/\s+/).filter(Boolean);
  const first = words.find((w) => w.replace(/\./g, '').length > 1) || words[0] || '';
  return first;
}

function onCallTitle(cfg, team, ghlUserId) {
  const who = shortName(team.byId.get(ghlUserId));
  return who ? `(${who}) ${cfg.blockTitle}` : cfg.blockTitle;
}

// An hour with more people on call than its headcount (e.g. headcount was lowered after the
// plan was built): keep the people who chose or were given the hour over auto picks, then
// the earliest, and release the rest (on-call appointment deleted).
export function extraSlots(slots, headcount) {
  return [...slots]
    .sort((a, b) => ((a.source === 'auto') - (b.source === 'auto')) || (Number(a.id) - Number(b.id)))
    .slice(headcount);
}

async function trimOverstaffed(cfg, ghl, team, day) {
  const errors = [];
  const byHour = new Map();
  for (const s of await store.activeSlots(cfg.client, day)) byHour.set(s.hour, [...(byHour.get(s.hour) || []), s]);
  for (const [hour, slots] of byHour) {
    if (hourStart(day, hour, cfg.timezone) + HOUR <= Date.now()) continue;
    const extra = extraSlots(slots, headcountFor(cfg, hour));
    for (const slot of extra) {
      try {
        if (slot.block_event_id) await ghl.deleteEvent(slot.block_event_id);
        await store.releaseSlot(slot.id);
      } catch (e) {
        errors.push(`${team.byId.get(slot.ghl_user_id)?.name || slot.ghl_user_id} ${hourLabel(hour)}: ${e.message}`);
      }
    }
  }
  return errors;
}

// Cancel on-call hours outside the day's coverage hours (day turned off, hours shortened), so
// the closer can take calls then. Hours that have ended stay for the record.
async function releaseUncovered(cfg, ghl, team, day, hours, now = Date.now()) {
  const errors = [];
  for (const slot of await store.activeSlots(cfg.client, day)) {
    if (hours.includes(slot.hour) || hourStart(day, slot.hour, cfg.timezone) + HOUR <= now) continue;
    try {
      if (slot.block_event_id) await ghl.deleteEvent(slot.block_event_id);
      await store.releaseSlot(slot.id);
    } catch (e) {
      errors.push(`${team.byId.get(slot.ghl_user_id)?.name || slot.ghl_user_id} ${formatDayShort(day)} ${hourLabel(slot.hour)}: ${e.message}`);
    }
  }
  return errors;
}

// Make sure every assigned hour really has an on-call appointment in GHL:
// - no event id, or a leftover blocked slot from before appointments  -> replace with an appointment
// - the appointment was deleted/cancelled in GHL                      -> free the hour (planner refills it)
async function repairSlots(cfg, ghl, team, day) {
  const errors = [];
  const onCal = cfg.ghl.onCall.calendarId;
  for (const slot of await store.activeSlots(cfg.client, day)) {
    if (hourStart(day, slot.hour, cfg.timezone) + HOUR <= Date.now()) continue;
    const name = team.byId.get(slot.ghl_user_id)?.name || slot.ghl_user_id;
    try {
      const ev = slot.block_event_id ? await ghl.findEvent(slot.block_event_id) : null;
      const isOnCall = ev && ev.calendarId === onCal;
      const gone = !ev || ev.deleted || ['cancelled', 'invalid'].includes(ev.appointmentStatus);
      if (isOnCall && !gone) {
        const want = onCallTitle(cfg, team, slot.ghl_user_id);
        if (ev.title !== want) await ghl.setAppointmentTitle(slot.block_event_id, want);
        continue;
      }
      if (isOnCall && gone) { await store.releaseSlot(slot.id); continue; }
      // Legacy block (or missing id): convert to an on-call appointment.
      if (slot.block_event_id) await ghl.deleteEvent(slot.block_event_id).catch(() => {}); // remove leftover block
      if (!team.byId.has(slot.ghl_user_id)) { await store.releaseSlot(slot.id); continue; }
      const [start, end] = onCallWindow(cfg, day, slot.hour);
      const id = await ghl.createOnCall({ userId: slot.ghl_user_id, startMs: start, endMs: end, title: onCallTitle(cfg, team, slot.ghl_user_id) });
      await store.setSlotEvent(slot.id, id);
    } catch (e) {
      errors.push(`${name} ${hourLabel(slot.hour)}: ${e.message}`);
    }
  }
  return errors;
}

// The on-call appointment for an hour. For the hour already under way it starts now
// (rounded down to 5 min) so nothing is booked in the past.
function onCallWindow(cfg, day, hour, now = Date.now()) {
  const start = hourStart(day, hour, cfg.timezone);
  const end = start + HOUR;
  const from = now > start ? Math.floor(now / 300_000) * 300_000 : start;
  return [Math.min(from, end - 300_000), end];
}

async function assignHour(cfg, ghl, { day, hour, ghlUserId, source, team }) {
  const [start, end] = onCallWindow(cfg, day, hour);
  const title = team ? onCallTitle(cfg, team, ghlUserId) : cfg.blockTitle;
  const eventId = await ghl.createOnCall({ userId: ghlUserId, startMs: start, endMs: end, title });
  const row = await store.insertSlot({ client: cfg.client, day, hour, ghlUserId, blockEventId: eventId, source });
  if (!row && eventId) await ghl.deleteEvent(eventId).catch(() => {}); // already assigned: undo the duplicate
  return row;
}

async function currentRoster(cfg, day) {
  const rows = await store.activeSlots(cfg.client, day);
  const byHour = new Map();
  for (const r of rows) byHour.set(r.hour, [...(byHour.get(r.hour) || []), r]);
  return byHour;
}

// Tomorrow's plan shows plain names (no notifications); today's roster tags people. That way each
// on-call person gets one tag per day, in the morning, and the shift is already on their calendar.
// When every hour of tomorrow is covered, the plan just says so (Tyler 12-14); it lists the
// hours only when some still need someone.
export function renderRoster(cfg, team, day, byHour, { phase = 'confirm', now = Date.now(), hours = [] } = {}) {
  const name = (id) => team.byId.get(id);
  const tag = (id) => (phase === 'plan' ? `*${name(id)?.name || id}*` : mention(name(id)?.slackUserId, name(id)?.name || id));
  const lines = hours.map((h) => {
    const ids = (byHour.get(h) || []).map((r) => r.ghl_user_id ?? r);
    const want = headcountFor(cfg, h);
    const who = ids.map(tag).join(', ');
    if (hourStart(day, h, cfg.timezone) + HOUR <= now) return `~${hourLabel(h)}: ${ids.map((id) => name(id)?.name || id).join(', ') || '-'}~`;
    if (!ids.length) return `⚠️ *${hourLabel(h)}*: *NOT COVERED*. Tap *Cover an hour* to take it.`;
    if (ids.length < want) return `*${hourLabel(h)}*: ${who}  ⚠️ short ${want - ids.length}`;
    return `*${hourLabel(h)}*: ${who}`;
  });
  const covered = hours.length > 0 && hours.every((h) => (byHour.get(h) || []).length >= headcountFor(cfg, h));
  const body = phase === 'plan' && covered ? '✅ *Tomorrow is fully covered.*' : lines.join('\n');
  const text = `${phase === 'plan' ? "Tomorrow's hot-swap plan" : "Today's hot-swap roster"}: ${formatDay(day)} (ET)`;
  const blocks = [
    { type: 'header', text: { type: 'plain_text', text } },
    { type: 'section', text: { type: 'mrkdwn', text: body || '_No hot-swap coverage scheduled for this day._' } },
    { type: 'context', elements: [{ type: 'mrkdwn', text: 'Times are ET. Your on-call hours are on your GHL and Google calendar, so round robin won\'t book you then. If a transfer comes in during your hour, claim it.' }] },
    {
      type: 'actions',
      elements: [
        { type: 'button', text: { type: 'plain_text', text: 'Request a hot swap' }, style: 'primary', action_id: 'request_open', value: day },
        { type: 'button', text: { type: 'plain_text', text: "Can't make my hour" }, action_id: 'release_open', value: day },
        { type: 'button', text: { type: 'plain_text', text: 'Cover an hour' }, action_id: 'volunteer_open', value: day },
      ],
    },
  ];
  return { text, blocks };
}

// Slack says the message we saved is gone (someone deleted it, or the channel changed).
const GONE = new Set(['message_not_found', 'channel_not_found', 'thread_not_found', 'is_archived', 'not_in_channel']);
export const isGone = (e) => GONE.has(e?.slackError);

// Edit the message we posted earlier. If there isn't one, it was deleted, or it lives in a
// channel we no longer post to, post a fresh one in the configured channel instead.
// Returns { channel, ts, posted }: posted=true means the caller must save the new ts.
// `replacement` ({ text, blocks }) is what to post when the old message is gone, if it should
// differ from the edit (e.g. without @-tags, so a deleted message doesn't re-notify people).
export async function upsertMessage(cfg, slack, prev, text, blocks, replacement = null) {
  if (prev && prev.channel === cfg.slack.channelId) {
    try {
      await slack.update(prev.channel, prev.ts, text, blocks);
      return { channel: prev.channel, ts: prev.ts, posted: false };
    } catch (e) {
      if (!isGone(e)) throw e;
    }
  }
  const fresh = prev && replacement ? replacement : { text, blocks };
  const { channel, ts } = await slack.post(cfg.slack.channelId, fresh.text, fresh.blocks);
  return { channel, ts, posted: true };
}

// Night before (phase 'plan') and morning (phase 'confirm'):
// build/extend the roster, block hours in GHL, post a fresh roster message, DM the manager gaps.
// Re-running keeps what people took or were given, fills holes, and rebalances future auto
// picks only where that spreads the day more evenly, so the morning run picks up
// anyone who became free overnight.
// fresh=true (scheduled runs): always post a new message. fresh=false (manual re-run):
// edit today's existing message in place if there is one.
export async function publishRoster(cfg, { ghl, slack, team, day, phase, fresh = true }) {
  const sync = await ghl.setCalendarTeam(cfg.ghl.onCall.calendarId, team.people.map((p) => p.ghlUserId))
    .catch((e) => ({ error: e.message }));
  const result = await buildRoster(cfg, { ghl, team, day, apply: true });
  if (sync.error) result.errors.push(`Couldn't update the Hot Swap On-Call calendar team: ${sync.error}`);
  if (sync.added?.length || sync.removed?.length) {
    const nm = (id) => team.byId.get(id)?.name || id;
    result.notes = [
      ...(sync.added?.length ? [`Added to the pool: ${sync.added.map(nm).join(', ')}`] : []),
      ...(sync.removed?.length ? [`Removed from the Hot Swap On-Call calendar: ${sync.removed.length} user(s) no longer in the pool`] : []),
    ];
  }
  const byHour = await currentRoster(cfg, day);
  const msg = renderRoster(cfg, team, day, byHour, { phase, hours: await hoursForDay(cfg, day) });
  await clearCoverMessages(cfg, slack, day).catch((e) => result.errors.push(`Cleaning up cover messages: ${e.message}`));
  const prev = fresh ? null : await store.getRosterPost(cfg.client, day);
  const out = await upsertMessage(cfg, slack, prev, msg.text, msg.blocks);
  if (out.posted) await store.saveRosterPost(cfg.client, day, out.channel, out.ts);

  // Open hours go to the whole pool first; the manager only hears about what's left later.
  await refreshGapBoard(cfg, { slack, team }, day, { post: true }).catch((e) => result.errors.push(`Gap board: ${e.message}`));
  if (phase === 'confirm') await escalateGaps(cfg, { slack, team }, day);

  if (team.manager.slackUserId && (result.notes?.length || result.errors.length)) {
    const parts = [`Hot-swap roster for ${formatDay(day)}:`];
    if (result.notes?.length) parts.push(result.notes.join('\n'));
    if (result.errors.length) parts.push(`Problems:\n• ${result.errors.join('\n• ')}`);
    await slack.dm(team.manager.slackUserId, parts.join('\n\n'));
  }
  return result;
}

async function refreshRosterMessage(cfg, { slack, team, day }) {
  const post = await store.getRosterPost(cfg.client, day);
  if (!post) return;
  const byHour = await currentRoster(cfg, day);
  const today = dateKey(Date.now(), cfg.timezone);
  const msg = renderRoster(cfg, team, day, byHour, { phase: day > today ? 'plan' : 'confirm', hours: await hoursForDay(cfg, day) });
  const out = await upsertMessage(cfg, slack, post, msg.text, msg.blocks);
  if (out.posted) await store.saveRosterPost(cfg.client, day, out.channel, out.ts);
}

async function rosterThread(cfg, slack, day, text, blocks) {
  const post = await store.getRosterPost(cfg.client, day);
  if (post && post.channel === cfg.slack.channelId) {
    try {
      return await slack.post(post.channel, text, blocks, { thread_ts: post.ts, reply_broadcast: !!blocks });
    } catch (e) {
      if (!isGone(e)) throw e;
    }
  }
  return slack.post(cfg.slack.channelId, text, blocks);
}

// Person can't make one of their hours: free it, mark the hour NOT COVERED, and post a
// "cover it" button in the roster thread tagging whoever is free. First click takes it.
export async function releaseHour(cfg, { ghl, slack, team, day, slotId, slackUserId }) {
  const slots = await store.activeSlots(cfg.client, day);
  const slot = slots.find((s) => String(s.id) === String(slotId));
  if (!slot) return { ok: false, message: 'That hour is no longer assigned to you.' };
  const me = team.byId.get(slot.ghl_user_id);
  if (me?.slackUserId !== slackUserId && !isManager(team, slackUserId)) return { ok: false, message: 'You can only release your own hours.' };
  if (hourStart(day, slot.hour, cfg.timezone) + HOUR <= Date.now()) return { ok: false, message: 'That hour is already over.' };

  if (slot.block_event_id) await ghl.deleteEvent(slot.block_event_id).catch((e) => console.error('unblock failed', e.message));
  await store.releaseSlot(slot.id);
  await refreshRosterMessage(cfg, { slack, team, day });

  const stillCovered = slots.filter((s) => s.hour === slot.hour && s.id !== slot.id).map((s) => s.ghl_user_id);
  const candidates = team.people.filter((p) => p.id !== slot.ghl_user_id && !stillCovered.includes(p.id));
  const free = (await availability(cfg, ghl, candidates, day, [slot.hour])).filter((p) => p.free.has(slot.hour));

  const who = free.length
    ? `Free then: ${free.map((p) => mention(p.slackUserId, p.name)).join(' ')}`
    : `Nobody is free then. ${mention(team.manager.slackUserId, team.manager.name)}, this hour needs cover.`;
  const msg = coverRequestMessage(day, slot.hour, `${mention(me?.slackUserId, me?.name)} can't make *${formatDay(day)}, ${hourLabel(slot.hour)}*. It's *NOT COVERED*.\n${who}`);
  const posted = await rosterThread(cfg, slack, day, msg.text, msg.blocks);
  if (posted?.ts) await store.addCoverMessage({ client: cfg.client, day, hour: slot.hour, channel: posted.channel, ts: posted.ts });
  return { ok: true, message: `Released ${hourLabel(slot.hour)}. It's marked not covered and the free people were tagged.` };
}

function coverRequestMessage(day, hour, text) {
  return {
    text,
    blocks: [
      { type: 'section', text: { type: 'mrkdwn', text } },
      { type: 'actions', elements: [
        { type: 'button', text: { type: 'plain_text', text: `I'll cover ${hourLabel(hour)}` }, style: 'primary', action_id: 'cover_hour', value: `${day}|${hour}` },
      ] },
    ],
  };
}

// Name what makes someone look busy in an hour: blocked time on their GHL calendar (including
// events synced from Google/Catalyst) and non-call appointments. Empty when GHL doesn't say
// (outside working hours, or a private event).
async function whatBlocks(cfg, ghl, person, from, to) {
  const overlaps = (e) => Date.parse(e.startTime) < to && Date.parse(e.endTime) > from;
  const [blocks, events] = await Promise.all([
    ghl.blockedSlots(person.ghlUserId, from - 12 * HOUR, to).catch(() => []),
    ghl.userEvents(person.ghlUserId, from - 12 * HOUR, to, { includeOnCall: true }).catch(() => []),
  ]);
  const seen = new Set();
  return [...blocks, ...events.filter((e) => e.calendarId !== cfg.ghl.onCall?.calendarId)]
    .filter(overlaps)
    .map((e) => ({ title: (e.title || 'Busy').trim(), start: Date.parse(e.startTime), end: Date.parse(e.endTime) }))
    .filter((b) => { const k = `${b.title}|${b.start}`; if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => a.start - b.start);
}

// Put `person` on call for an hour (volunteer or manager assignment), up to the hour's headcount.
// A real GHL call in that hour always blocks it (no double-booking a prospect). The person's
// calendar availability (working hours, linked Google/Catalyst busy time) blocks it too unless
// `force`: the person chose "Cover it anyway", or the manager assigned it.
async function takeHour(cfg, { ghl, slack, team }, { day, hour, person, source, force = false }) {
  const hStart = hourStart(day, hour, cfg.timezone);
  const hEnd = hStart + HOUR;
  const now = Date.now();
  const who = person.name.split(' ')[0];
  if (hEnd <= now) return { ok: false, message: `${hourLabel(hour)} is already over.` };

  const coveringNow = () => currentRoster(cfg, day).then((m) => m.get(hour) || []);
  const before = await coveringNow();
  if (before.some((r) => r.ghl_user_id === person.id)) return { ok: false, message: `${who} is already on call at ${hourLabel(hour)}.` };
  if (before.length >= headcountFor(cfg, hour)) {
    const names = before.map((r) => team.byId.get(r.ghl_user_id)?.name).filter(Boolean).join(', ');
    return { ok: false, message: `${hourLabel(hour)} is already covered${names ? ` by ${names}` : ''}.` };
  }
  const from = Math.max(now, hStart);
  const clash = (await ghl.userEvents(person.ghlUserId, from - HOUR, hEnd))
    .find((e) => Date.parse(e.startTime) < hEnd && Date.parse(e.endTime) > from);
  if (clash) return { ok: false, message: `${who} has a call at ${formatTime(Date.parse(clash.startTime), cfg.timezone)} ET during ${hourLabel(hour)}.` };
  if (!force && now < hStart) {
    const [a] = await availability(cfg, ghl, [person], day, [hour]);
    if (!a.free.has(hour)) {
      const blockers = await whatBlocks(cfg, ghl, person, hStart, hEnd);
      return { ok: false, calendarBusy: true, blockers, message: `${who}'s calendar shows busy at ${hourLabel(hour)} ET.` };
    }
  }

  const row = await assignHour(cfg, ghl, { day, hour, ghlUserId: person.id, source, team });
  if (!row) return { ok: false, message: `${who} is already on call at ${hourLabel(hour)}.` };
  // Two people at once: keep the first ones up to headcount, undo the rest.
  const after = (await coveringNow()).sort((a, b) => Number(a.id) - Number(b.id));
  if (after.findIndex((r) => r.id === row.id) >= headcountFor(cfg, hour)) {
    if (row.block_event_id) await ghl.deleteEvent(row.block_event_id).catch(() => {});
    await store.releaseSlot(row.id);
    return { ok: false, message: `Someone else just took ${hourLabel(hour)}.` };
  }
  await refreshRosterMessage(cfg, { slack, team, day });
  await clearCoverMessages(cfg, slack, day);
  await refreshGapBoard(cfg, { slack, team }, day);
  return { ok: true };
}

export async function volunteerHour(cfg, ctx) {
  const { slack, team, day, hour, slackUserId, force = false } = ctx;
  const me = await personForSlackUser(team, slack, slackUserId);
  if (!me) return { ok: false, message: "You're not in the hot-swap pool. Ask your manager to add you." };
  const r = await takeHour(cfg, ctx, { day, hour, person: me, source: 'volunteer', force });
  if (r.ok) return { ok: true, message: `You're on call at ${hourLabel(hour)}. It's on your GHL and Google calendar.` };
  if (r.calendarBusy) {
    const tz = cfg.timezone;
    const what = (r.blockers || []).slice(0, 3)
      .map((b) => `*${b.title}* (${formatTime(b.start, tz)}–${formatTime(b.end, tz)} ET)`).join(', ');
    const text = what
      ? `Your calendar has ${what} during ${hourLabel(hour)}. Are you sure you can take transfers then?`
      : `Your calendar shows you unavailable at ${hourLabel(hour)} ET (outside your working hours, or a private event). Are you sure you can take transfers then?`;
    return {
      ok: false, message: text,
      blocks: [
        { type: 'section', text: { type: 'mrkdwn', text } },
        { type: 'actions', elements: [
          { type: 'button', text: { type: 'plain_text', text: `Cover ${hourLabel(hour)} anyway` }, style: 'primary', action_id: 'cover_force', value: `${day}|${hour}` },
        ] },
      ],
    };
  }
  return r;
}

// Manager puts someone on call for an hour and lets them know.
export async function assignHourTo(cfg, ctx, { day, hour, slackUserId, by }) {
  const person = await personForSlackUser(ctx.team, ctx.slack, slackUserId);
  if (!person) return { ok: false, message: `<@${slackUserId}> isn't in the hot-swap pool. Add them first with \`/hotswap add\`.` };
  const r = await takeHour(cfg, ctx, { day, hour, person, source: 'assigned', force: true });
  if (!r.ok) return r;
  await ctx.slack.dm(slackUserId, `<@${by}> put you on hot-swap call for *${hourLabel(hour)} ET* on ${formatDay(day)}. It's on your GHL and Google calendar. If a transfer comes in during that hour, claim it.`).catch(() => {});
  return { ok: true, message: `${person.name} is on call at ${hourLabel(hour)} ET on ${formatDay(day)}. They've been told.` };
}

// Delete "needs cover" messages for hours that are now fully covered or already over,
// so the channel only shows hours that still need someone.
export async function clearCoverMessages(cfg, slack, day) {
  const byHour = await currentRoster(cfg, day);
  const hours = await hoursForDay(cfg, day);
  for (const m of await store.coverMessages(cfg.client, day)) {
    const full = (byHour.get(m.hour) || []).length >= headcountFor(cfg, m.hour);
    const over = hourStart(day, m.hour, cfg.timezone) + HOUR <= Date.now();
    const dropped = !hours.includes(m.hour);
    if (!full && !over && !dropped) continue;
    await slack.remove(m.channel, m.ts).catch((e) => { if (e.slackError !== 'message_not_found') throw e; });
    await store.removeCoverMessage(m.channel, m.ts);
  }
}

// Hourly housekeeping: today's covered/finished requests plus anything left from earlier days.
export async function sweepCoverMessages(cfg, slack, now = Date.now(), team) {
  const today = dateKey(now, cfg.timezone);
  // Every day that has cover requests, not just today: the planner fills future days too.
  const days = new Set([today, ...(await store.coverMessageDays(cfg.client, today)).map(dayKey)]);
  for (const d of days) await clearCoverMessages(cfg, slack, d);
  if (team) await refreshGapBoard(cfg, { slack, team }, today);
  for (const m of await store.staleCoverMessages(cfg.client, today)) {
    await slack.remove(m.channel, m.ts).catch(() => {});
    await store.removeCoverMessage(m.channel, m.ts);
  }
}

export async function openHoursFor(cfg, day) {
  const byHour = await currentRoster(cfg, day);
  return (await hoursToCover(cfg, day)).filter((h) => (byHour.get(h) || []).length < headcountFor(cfg, h));
}

// Remaining hours that still need people (including the one under way).
export async function coverableHours(cfg, day) {
  const byHour = await currentRoster(cfg, day);
  return (await hoursToCover(cfg, day))
    .map((h) => ({ hour: h, count: (byHour.get(h) || []).length, need: headcountFor(cfg, h) - (byHour.get(h) || []).length }))
    .filter((h) => h.need > 0);
}

export async function myFutureSlots(cfg, team, day, slackUserId) {
  const rows = await store.activeSlots(cfg.client, day);
  return rows.filter((r) => {
    const p = team.byId.get(r.ghl_user_id);
    return (p?.slackUserId === slackUserId || isManager(team, slackUserId))
      && hourStart(day, r.hour, cfg.timezone) + HOUR > Date.now();
  });
}

// ---------- gap board ----------

// One message per day listing hours that still need people, with an "I'll cover" button per hour.
// It tags the pool once, when first posted; after that it's only edited (edits don't notify),
// so the pool gets at most one tag per day, and only on days with gaps.
// Deleted when nothing is open.
export async function refreshGapBoard(cfg, { slack, team }, day, { post = false } = {}) {
  const open = await coverableHours(cfg, day);
  const board = await store.getGapBoard(cfg.client, day);
  if (!open.length) {
    if (board) {
      await slack.remove(board.channel, board.ts).catch((e) => { if (e.slackError !== 'message_not_found') throw e; });
      await store.deleteGapBoard(cfg.client, day);
    }
    return;
  }
  const today = dateKey(Date.now(), cfg.timezone);
  const when = day === today ? `Today (${formatDay(day)})` : day === nextDateKey(today) ? `Tomorrow (${formatDay(day)})` : formatDay(day);
  const tags = team.people.filter((p) => p.slackUserId).map((p) => `<@${p.slackUserId}>`).join(' ');
  const list = open.map((h) => `${hourLabel(h.hour)} ET${h.need > 1 ? ` (needs ${h.need})` : ''}`).join(', ');
  const text = `⚠️ *${when} still needs hot-swap cover:* ${list}\nCan you take one? ${tags}`;
  const quietText = `⚠️ *${when} still needs hot-swap cover:* ${list}\nCan you take one?`;
  const buttons = open.slice(0, 25).map((h) => ({
    type: 'button', text: { type: 'plain_text', text: `I'll cover ${hourLabel(h.hour)}` }, action_id: `cover_hour_${h.hour}`, value: `${day}|${h.hour}`,
  }));
  const blocks = [{ type: 'section', text: { type: 'mrkdwn', text } }];
  const actions = [];
  for (let i = 0; i < buttons.length; i += 5) actions.push({ type: 'actions', elements: buttons.slice(i, i + 5) });
  blocks.push(...actions);
  if (board || post) {
    // A board deleted by hand comes back on the next refresh, without tags: the pool was
    // already tagged once today.
    const quiet = { text: quietText, blocks: [{ type: 'section', text: { type: 'mrkdwn', text: quietText } }, ...actions] };
    const out = await upsertMessage(cfg, slack, board, text, blocks, quiet);
    if (out.posted) await store.saveGapBoard(cfg.client, day, out.channel, out.ts);
  }
}

// Tell the manager about hours nobody has taken, once per hour: an hour already reported
// is never repeated. Silent when everything is covered.
export async function escalateGaps(cfg, { slack, team }, day) {
  if (!team.manager.slackUserId) return;
  const already = await store.alertedHours(cfg.client, day);
  const open = (await coverableHours(cfg, day)).filter((h) => !already.has(h.hour));
  if (!open.length) return;
  const today = dateKey(Date.now(), cfg.timezone);
  const when = day === today ? 'today' : 'tomorrow';
  const list = open.map((h) => `• ${hourLabel(h.hour)} ET${h.need > 1 ? ` (needs ${h.need})` : ''}`).join('\n');
  await slack.dm(team.manager.slackUserId,
    `Nobody has picked up these hot-swap hours for ${when} (${formatDay(day)}):\n${list}\nThe pool was already tagged. You may need to line someone up.`);
  await store.markAlerted(cfg.client, day, open.map((h) => h.hour));
}

// ---------- test reset ----------

export const isTestClient = (cfg) => /-test$/.test(cfg.client);

// Wipe test activity: on-call appointments, every appointment on the test pool's own calendars
// (+/- 14 days), the app's Slack messages and pending alerts, and logged activity.
// Refuses to run for anything but a "-test" client.
export async function resetTestData(cfg, { ghl, slack, team }, now = Date.now()) {
  if (!isTestClient(cfg)) throw new Error(`Refusing to reset "${cfg.client}": reset only runs on a -test client.`);
  const from = now - 14 * 24 * HOUR;
  const to = now + 14 * 24 * HOUR;
  const poolIds = new Set(team.people.map((p) => p.ghlUserId));
  const testCalendars = (cfg.pool.include || []).map((p) => p.availabilityCalendarId).filter(Boolean);
  const errors = [];
  const del = async (id) => { try { await ghl.deleteEvent(id); return 1; } catch (e) { if (e.status !== 404) errors.push(e.message.slice(0, 80)); return 0; } };

  let appts = 0;
  const ids = new Set(await store.slotEventIds(cfg.client));
  for (const e of await ghl.calendarEvents(cfg.ghl.onCall.calendarId, from, to)) if (poolIds.has(e.assignedUserId)) ids.add(e.id);
  for (const cal of testCalendars) for (const e of await ghl.calendarEvents(cal, from, to)) ids.add(e.id);
  for (const id of ids) appts += await del(id);

  let msgs = 0;
  try {
    for (const m of await slack.scheduledIn(cfg.slack.channelId)) {
      await slack.unschedule(cfg.slack.channelId, m.id).then(() => msgs++).catch(() => {});
    }
  } catch (e) { errors.push(`scheduled messages: ${e.message}`); }
  for (const m of await store.trackedMessages(cfg.client)) {
    await slack.remove(m.channel, m.ts).then(() => msgs++).catch((e) => { if (e.slackError !== 'message_not_found') errors.push(`slack: ${e.slackError || e.message}`); });
  }

  await store.wipeActivity(cfg.client);
  return { appts, msgs, errors };
}

// ---------- insights ----------

const median = (xs) => {
  if (!xs.length) return null;
  const a = [...xs].sort((x, y) => x - y);
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
};
const mins = (ms) => (ms == null ? '-' : ms < 60_000 ? `${Math.round(ms / 1000)}s` : `${(ms / 60_000).toFixed(1)} min`);
const asDay = (d) => (typeof d === 'string' ? d.slice(0, 10) : new Date(d).toISOString().slice(0, 10));

export async function insights(cfg, team, days = 7, now = Date.now()) {
  const today = dateKey(now, cfg.timezone);
  let from = today;
  for (let i = 1; i < days; i++) {
    const [y, m, d] = from.split('-').map(Number);
    from = new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
  }
  const since = hourStart(from, 0, cfg.timezone);
  const name = (id) => team.byId.get(id)?.name || 'someone no longer in the pool';
  const rules = await loadRules(cfg);
  const [requests, slots] = await Promise.all([
    store.requestsSince(cfg.client, new Date(since).toISOString()),
    store.slotsBetween(cfg.client, from, today),
  ]);

  // Coverage: finished hours in the window that had their full headcount.
  let total = 0; let covered = 0; const shortHours = new Map();
  for (let day = from; day <= today; day = nextDateKey(day)) {
    for (const h of dayCoverage(cfg, day, rules, weekdayOf(day)).hours) {
      if (hourStart(day, h, cfg.timezone) + HOUR > now) continue;
      total++;
      const n = slots.filter((x) => asDay(x.day) === day && x.hour === h && x.status === 'active').length;
      if (n >= headcountFor(cfg, h)) covered++;
      else shortHours.set(hourLabel(h), (shortHours.get(hourLabel(h)) || 0) + 1);
    }
  }

  // Swaps.
  const escalateMs = (cfg.claim?.escalateAfterMinutes ?? 3) * 60_000;
  const claimed = requests.filter((r) => r.status === 'claimed');
  const claimMs = claimed.map((r) => Date.parse(r.claimed_at) - Date.parse(r.requested_at));
  const slow = claimMs.filter((ms) => ms > escalateMs).length;
  const missed = requests.filter((r) => r.status === 'open' && Date.parse(r.appt_start) < now).length;
  const creditIssues = claimed.filter((r) => r.reassign_error).length;

  const tally = (arr, key) => {
    const m = new Map();
    for (const x of arr) if (x[key]) m.set(x[key], (m.get(x[key]) || 0) + 1);
    return [...m].sort((a, b) => b[1] - a[1]);
  };
  const list = (pairs, n = 5) => (pairs.length ? pairs.slice(0, n).map(([id, c]) => `${name(id)} (${c})`).join(', ') : 'none');

  const inWindow = (t) => t && Date.parse(t) >= since;
  const released = tally(slots.filter((x) => x.status === 'released' && inWindow(x.released_at)), 'ghl_user_id');
  const pickedUp = tally(slots.filter((x) => x.source === 'volunteer' && inWindow(x.created_at)), 'ghl_user_id');
  const pct = total ? Math.round((covered / total) * 100) : null;
  const shortList = [...shortHours].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([h, c]) => `${h} (${c}x)`).join(', ');

  return [
    `*Hot-swap insights: last ${days} day${days === 1 ? '' : 's'}* (${formatDay(from)} to ${formatDay(today)})`,
    '',
    '*Coverage*',
    `• ${pct == null ? 'No finished coverage hours yet' : `${pct}% of hours fully covered (${covered}/${total})`}`,
    shortHours.size ? `• Most often short: ${shortList}` : '• No short hours',
    '',
    '*Hot swaps*',
    `• ${requests.length} requested, ${claimed.length} claimed${missed ? `, *${missed} never claimed*` : ''}`,
    `• Median time to claim: ${mins(median(claimMs))}${slow ? ` · ${slow} took longer than ${cfg.claim?.escalateAfterMinutes ?? 3} min` : ''}`,
    creditIssues ? `• ${creditIssues} claim(s) where GHL credit didn't fully update` : null,
    '',
    '*People*',
    `• Handed off the most calls: ${list(tally(requests, 'from_ghl_user_id'))}`,
    `• Took the most calls: ${list(tally(claimed, 'claimed_by_ghl'))}`,
    `• Picked up the most open hours: ${list(pickedUp)}`,
    `• Released the most hours: ${list(released)}`,
  ].filter((l) => l !== null).join('\n');
}

// ---------- coverage exceptions (/hotswap dates) ----------

const describeCoverage = (dc) => {
  if (!dc.hours.length) return dc.holiday ? `Off (${dc.holiday})` : 'Off';
  const range = `${hourLabel(dc.hours[0])}–${hourLabel(dc.hours[dc.hours.length - 1] + 1)}`;
  return dc.source === 'default' ? `Normal (${range})` : range;
};

export async function upcomingCoverage(cfg, days = 14, now = Date.now()) {
  const rules = await loadRules(cfg);
  const out = [];
  let day = dateKey(now, cfg.timezone);
  for (let i = 0; i < days; i++) {
    const dc = dayCoverage(cfg, day, rules, weekdayOf(day));
    out.push({ day, label: describeCoverage(dc), source: dc.source });
    day = nextDateKey(day);
  }
  return out;
}

// Save a rule, then bring every day already planned (today through the week ahead) in line right away.
export async function setCoverage(cfg, ctx, { day, scope, mode, firstHour, lastHour, by }) {
  const kind = scope === 'weekday' ? 'weekday' : 'date';
  const key = kind === 'date' ? day : String(weekdayOf(day));
  if (mode === 'normal') await store.clearCoverageRule(cfg.client, kind, key);
  else await store.setCoverageRule({ client: cfg.client, kind, key, mode, firstHour, lastHour, by });

  const today = dateKey(Date.now(), cfg.timezone);
  const affected = [today, ...planDays(cfg, nextDateKey(today))].filter((d) => (kind === 'date' ? d === day : weekdayOf(d) === weekdayOf(day)));
  const errors = [];
  for (const d of affected) errors.push(...await applyCoverageChange(cfg, ctx, d));

  const what = mode === 'normal' ? 'normal coverage' : mode === 'off' ? 'no coverage' : `${hourLabel(firstHour)}–${hourLabel(lastHour + 1)} ET`;
  const when = kind === 'date' ? formatDay(day) : `every ${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][weekdayOf(day)]}`;
  // "Normal" on a holiday still means off: say so, and how to open it.
  const holiday = kind === 'date' && mode === 'normal' ? dayCoverage(cfg, day, [], weekdayOf(day)).holiday : null;
  const note = holiday ? ` It's ${holiday}, so there's still no on-call that day. To cover it, set custom hours for the date.` : '';
  return { ok: true, message: `Saved: ${when} → ${what}.${note}${affected.length ? ' Updated the roster.' : ''}${errors.length ? `\nProblems: ${errors.join('; ')}` : ''}` };
}

// Cancel on-call hours that are no longer covered, drop their cover requests, refill new hours.
async function applyCoverageChange(cfg, ctx, day) {
  const errors = await releaseUncovered(cfg, ctx.ghl, ctx.team, day, await hoursForDay(cfg, day));
  await clearCoverMessages(cfg, ctx.slack, day);
  const today = dateKey(Date.now(), cfg.timezone);
  if (await store.getRosterPost(cfg.client, day)) {
    const r = await publishRoster(cfg, { ...ctx, day, phase: day > today ? 'plan' : 'confirm', fresh: false });
    errors.push(...r.errors);
  }
  return errors;
}

// ---------- pool management from Slack ----------

// The GHL user behind a Slack user. People already known to the app (current pool,
// config `pool.include`, `pool.slackUserIds`) resolve by Slack ID with no lookups;
// anyone else is matched by their Slack email to a GHL user's email.
// Returns { user } or { error } (a message saying exactly what didn't match).
export async function ghlUserForSlack(cfg, { ghl, slack, team }, slackUserId, { ghlEmail } = {}) {
  const toUser = (u, email) => ({ ghlUserId: u.id, name: u.name || [u.firstName, u.lastName].filter(Boolean).join(' '), email: (u.email || email || '').toLowerCase() });
  // Manager said which GHL user this is (their Slack email is a different address).
  if (ghlEmail) {
    const u = await ghl.userByEmail(ghlEmail.toLowerCase());
    return u ? { user: toUser(u, ghlEmail) } : { error: `No GHL user has the email ${ghlEmail}.` };
  }
  const known = team?.people.find((p) => p.slackUserId === slackUserId)
    || (cfg.pool.include || []).find((p) => p.slackUserId === slackUserId);
  if (known) return { user: { ghlUserId: known.ghlUserId, name: known.name, email: (known.email || '').toLowerCase() } };

  const mapped = Object.entries(cfg.pool.slackUserIds || {}).find(([, s]) => s === slackUserId)?.[0];
  if (mapped) {
    const u = await ghl.user(mapped);
    return u ? { user: toUser(u) } : { error: `<@${slackUserId}> is mapped to GHL user ${mapped} in the config, but GHL has no such user.` };
  }

  let email = null;
  let why = 'their Slack profile has no email';
  try { email = await slack.emailByUserId(slackUserId); } catch (e) { why = e.slackError === 'missing_scope' ? "the Slack app is missing the users:read.email scope" : e.message; }
  if (!email) return { error: `Couldn't read <@${slackUserId}>'s email from Slack (${why}), so I can't find them in GHL.` };
  const u = await ghl.userByEmail(email);
  return u ? { user: toUser(u, email) } : { error: `No GHL user has the email ${email} (<@${slackUserId}>'s Slack email). If their GHL login uses another address, link them with \`/hotswap add <@${slackUserId}> as their-ghl@email.com\`.` };
}

// The person's own calendar in pool.calendarGroupId (or closerCalendarGroupId): a calendar
// in that group whose only team member is them. Used to read their free hours.
// ghlEmail (optional): the GHL user to link this Slack user to, for people whose Slack email
// isn't their GHL email. If that GHL user is already in the pool under another Slack account,
// the pool switches to this one (their hours stay, they're tagged on the new account).
export async function addToPool(cfg, ctx, { slackUserId, by, ghlEmail }) {
  if (!ghlEmail && ctx.team.people.some((p) => p.slackUserId === slackUserId)) return { ok: true, message: `<@${slackUserId}> is already in the hot-swap pool.` };
  const { user: u, error } = await ghlUserForSlack(cfg, ctx, slackUserId, { ghlEmail });
  if (!u) return { ok: false, message: error };
  const existing = ctx.team.people.find((p) => p.ghlUserId === u.ghlUserId);
  const fixed = (cfg.pool.slackUserIds || {})[u.ghlUserId];
  if (fixed && fixed !== slackUserId) {
    return { ok: false, message: `${u.name} is tied to <@${fixed}> in the config (pool.slackUserIds), so I can't link them to <@${slackUserId}> from Slack.` };
  }
  if (existing?.slackUserId === slackUserId) return { ok: true, message: `<@${slackUserId}> is already in the hot-swap pool as ${u.name}.` };
  if (existing) {
    await store.setPoolOverride({ client: cfg.client, ghlUserId: u.ghlUserId, action: 'add', name: u.name, email: u.email, slackUserId, changedBy: by, availabilityCalendarId: existing.availabilityCalendarId || null });
    const was = existing.slackUserId ? ` instead of <@${existing.slackUserId}>` : '';
    return { ok: true, message: `${u.name} is now <@${slackUserId}> in the hot-swap pool${was}. Their hours stay as they are; they can cover, swap and get tagged from this account.` };
  }
  await store.setPoolOverride({ client: cfg.client, ghlUserId: u.ghlUserId, action: 'add', name: u.name, email: u.email, slackUserId, changedBy: by });
  await ctx.ghl.setCalendarTeam(cfg.ghl.onCall.calendarId, [...new Set([...ctx.team.people.map((p) => p.ghlUserId), u.ghlUserId])]);
  const schedules = await ctx.ghl.userSchedules(u.ghlUserId).catch(() => null);
  const how = schedules?.length
    ? 'Their free hours are their GHL working hours, minus calls and blocked time.'
    : schedules
      ? 'They have no working hours set in GHL, so they count as available all day except during calls and blocked time. Set their hours in GHL to fix that.'
      : "I couldn't read their GHL working hours just now; I'll try again at the next roster run.";
  return { ok: true, message: `Added <@${slackUserId}> (${u.name}) to the hot-swap pool. ${how} They'll be included from the next roster run.` };
}

// Take someone out of the pool and hand their remaining hours to whoever is free right away.
// Only their hours are refilled; nobody else's hours move. One dated summary goes to the
// channel (who took each hour, and what nobody could take); open hours get the day's gap board.
export async function removeFromPool(cfg, ctx, { slackUserId, by, now = Date.now() }) {
  const person = ctx.team.people.find((p) => p.slackUserId === slackUserId);
  if (!person) return { ok: true, message: `<@${slackUserId}> isn't in the hot-swap pool, so there's nothing to remove.` };
  const u = { ghlUserId: person.ghlUserId, name: person.name, email: (person.email || '').toLowerCase() };
  await store.setPoolOverride({ client: cfg.client, ghlUserId: u.ghlUserId, action: 'remove', name: u.name, email: u.email, slackUserId, changedBy: by });
  const team = { ...ctx.team, people: ctx.team.people.filter((p) => p.ghlUserId !== u.ghlUserId) };

  // Free their hours that haven't ended (on-call appointment deleted, slot released).
  const today = dateKey(now, cfg.timezone);
  const freed = [];
  const errors = [];
  for (const slot of await store.futureSlotsFor(cfg.client, u.ghlUserId, today)) {
    const day = dayKey(slot.day);
    if (hourStart(day, slot.hour, cfg.timezone) + HOUR <= now) continue;
    try {
      if (slot.block_event_id) await ctx.ghl.deleteEvent(slot.block_event_id);
      if (await store.releaseSlot(slot.id)) freed.push({ day, hour: slot.hour });
    } catch (e) {
      errors.push(`${formatDay(day)} ${hourLabel(slot.hour)}: ${e.message}`);
    }
  }
  const sync = await ctx.ghl.setCalendarTeam(cfg.ghl.onCall.calendarId, team.people.map((p) => p.ghlUserId))
    .catch((e) => ({ error: e.message }));
  if (sync.error) errors.push(`Hot Swap On-Call calendar team: ${sync.error}`);

  let filled = [];
  if (freed.length) {
    const days = [...new Set(freed.map((f) => f.day))].sort();
    const r = await buildRoster(cfg, { ghl: ctx.ghl, team, day: days[0], days, apply: true, fillOnly: true, now });
    errors.push(...r.errors);
    const rosters = new Map();
    for (const d of days) rosters.set(d, await currentRoster(cfg, d));
    filled = freed.map((f) => ({ ...f, ids: (rosters.get(f.day).get(f.hour) || []).map((s) => s.ghl_user_id) }));
    for (const d of days) {
      await refreshRosterMessage(cfg, { slack: ctx.slack, team, day: d }).catch((e) => errors.push(`Roster post ${formatDay(d)}: ${e.message}`));
      await clearCoverMessages(cfg, ctx.slack, d).catch((e) => errors.push(`Cover messages ${formatDay(d)}: ${e.message}`));
      if (filled.some((f) => f.day === d && !f.ids.length)) {
        await refreshGapBoard(cfg, { slack: ctx.slack, team }, d, { post: true }).catch((e) => errors.push(`Gap board ${formatDay(d)}: ${e.message}`));
      }
    }
    await ctx.slack.post(cfg.slack.channelId, removalSummary(team, u.name, filled)).catch((e) => errors.push(`Summary post: ${e.message}`));
  }
  const problems = errors.length ? `\nProblems:\n• ${errors.join('\n• ')}` : '';
  return { ok: true, message: `Removed <@${slackUserId}> (${u.name}) from the hot-swap pool.${freed.length ? `\n${removalSummary(team, u.name, filled, { tag: false })}` : ' They had no upcoming hours.'}${problems}` };
}

// "Riley is out of the hot-swap pool. Their hours were handed out:" with one dated line per hour.
// Tags the people who picked up an hour (it's news to them); tag=false for the manager's copy.
export function removalSummary(team, name, filled, { tag = true } = {}) {
  const who = (id) => {
    const p = team.byId.get(id);
    return tag ? mention(p?.slackUserId, p?.name || id) : (p?.name || id);
  };
  const first = String(name || '').split(' ')[0] || 'They';
  const lines = [...filled]
    .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.hour - b.hour))
    .map((f) => `• ${formatDay(f.day)}, ${hourLabel(f.hour)} ET: ${f.ids.length ? f.ids.map(who).join(', ') : '⚠️ *NOT COVERED* (nobody is free)'}`);
  const open = filled.filter((f) => !f.ids.length).length;
  const tail = open ? `\n${open === 1 ? 'That hour needs' : `Those ${open} hours need`} someone. Use the cover post for that day.` : '';
  return `*${first} is out of the hot-swap pool.* Their on-call hours were handed out:\n${lines.join('\n')}${tail}`;
}

// A DATE column comes back as 'YYYY-MM-DD' or a Date at midnight UTC.
const dayKey = (d) => (typeof d === 'string' ? d.slice(0, 10) : dateKey(new Date(d).getTime() + 12 * HOUR, 'UTC'));

export function describePool(team) {
  const lines = team.people.map((p) => `• ${p.slackUserId ? `<@${p.slackUserId}>` : p.name} (${p.role})`);
  return `Hot-swap pool (${team.people.length}):\n${lines.join('\n')}`;
}

// ---------- hot swap requests ----------

// Upcoming appointments the requester could hand off (next 12h). Anyone can request a hot swap:
// the pool is only who covers. The requester's GHL user is their pool entry if they have one,
// otherwise the GHL user whose email matches their Slack email. Managers see the whole pool.
export async function handoffCandidates(cfg, { ghl, team, slack, slackUserId, now = Date.now() }) {
  const manager = isManager(team, slackUserId);
  const owners = [];
  const me = await personForSlackUser(team, slack, slackUserId);
  if (me) owners.push({ ghlUserId: me.ghlUserId, name: me.name });
  else {
    const email = await slack.emailByUserId(slackUserId).catch(() => null);
    const u = email ? await ghl.userByEmail(email) : null;
    if (u) owners.push({ ghlUserId: u.id, name: u.name || [u.firstName, u.lastName].filter(Boolean).join(' ') || email });
    else if (!manager) return { appointments: [], unmatched: { email } };
  }
  if (manager) for (const p of team.people) if (!owners.some((o) => o.ghlUserId === p.ghlUserId)) owners.push(p);
  const out = [];
  for (const p of owners) {
    const events = await ghl.userEvents(p.ghlUserId, now - 15 * 60_000, now + 12 * HOUR);
    for (const e of events) out.push({ ...e, ownerName: p.name });
  }
  return { appointments: out.sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime)).slice(0, 25) };
}

function requestBlocks(cfg, team, req, { onCall, headline, done }) {
  const start = Date.parse(req.appt_start);
  const from = team.people.find((p) => p.slackUserId === req.from_slack_user_id);
  const lines = [
    headline,
    `*${req.contact_name}*: ${formatTime(start, cfg.timezone)} ET (${formatDay(dateKey(start, cfg.timezone))})`,
    `From ${mention(req.from_slack_user_id, from?.name || 'closer')}${req.reason ? `: _${req.reason}_` : ''}`,
  ];
  if (onCall) lines.push(onCall);
  const blocks = [{ type: 'section', text: { type: 'mrkdwn', text: lines.join('\n') } }];
  if (!done) {
    blocks.push({ type: 'actions', block_id: `req_${req.id}`, elements: [
      { type: 'button', text: { type: 'plain_text', text: "I've got it" }, style: 'primary', action_id: 'claim', value: String(req.id) },
      { type: 'users_select', action_id: 'assign_claim', placeholder: { type: 'plain_text', text: 'Manager: assign to…' } },
    ] });
  }
  return { text: `Hot swap: ${req.contact_name} at ${formatTime(start, cfg.timezone)} ET`, blocks };
}

// Who a new request goes to. The on-call closer always gets it first; everyone only if nobody is
// on call, or once it sits unclaimed. A call starting within escalateAfterMinutes (or already
// started) waits urgentEscalateAfterMinutes (default 1) instead of the normal 3.
export function requestRouting(cfg, start, onCallCount, now = Date.now()) {
  const normalMin = cfg.claim?.escalateAfterMinutes ?? 3;
  const soon = start - now <= normalMin * 60_000;
  const waitMin = soon ? (cfg.claim?.urgentEscalateAfterMinutes ?? 1) : normalMin;
  return { urgent: onCallCount === 0, soon, waitMin };
}

export async function createSwapRequest(cfg, { ghl, slack, team, appointmentId, reason, slackUserId }) {
  const appt = await ghl.getAppointment(appointmentId);
  const start = Date.parse(appt.startTime);
  const contactName = appt.contactId ? await ghl.contactName(appt.contactId).catch(() => appt.title) : appt.title;
  const req = await store.createRequest({
    client: cfg.client, appointmentId, calendarId: appt.calendarId, contactId: appt.contactId, contactName,
    apptStart: start, fromGhlUserId: appt.assignedUserId, fromSlackUserId: slackUserId, reason,
  });
  if (!req) return { ok: false, message: 'There is already an open hot-swap request for that appointment.' };

  const day = dateKey(start, cfg.timezone);
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: cfg.timezone, hour: 'numeric', hourCycle: 'h23' }).format(new Date(start)));
  const onCallRows = (await store.activeSlots(cfg.client, day)).filter((r) => r.hour === hour && r.ghl_user_id !== appt.assignedUserId);
  const onCallPeople = onCallRows.map((r) => team.byId.get(r.ghl_user_id)).filter(Boolean);

  const { urgent, soon, waitMin } = requestRouting(cfg, start, onCallPeople.length);
  const escalateMs = waitMin * 60_000;
  const everyone = team.people.filter((p) => p.slackUserId && p.slackUserId !== slackUserId);
  const allMentions = [...everyone.map((p) => `<@${p.slackUserId}>`), mention(team.manager.slackUserId, team.manager.name)].join(' ');

  // Everyone who could take it (not the closer handing it off), for the "Free then" line.
  const others = team.people.filter((p) => p.ghlUserId !== appt.assignedUserId && p.slackUserId !== slackUserId);
  const whoIsFree = async () => freeLine(team, await freeForCall(cfg, ghl, others, start));

  const onCallText = urgent
    ? `Nobody is on call this hour, so this goes to everyone: ${allMentions}\n${await whoIsFree()}`
    : `On call: ${onCallPeople.map((p) => mention(p.slackUserId, p.name)).join(', ')}${soon ? ` (starting now: goes to everyone if unclaimed in ${waitMin} min)` : ''}`;
  const msg = requestBlocks(cfg, team, req, { onCall: onCallText, headline: '🔥 *Hot swap needed*' });
  const posted = await slack.post(cfg.slack.channelId, msg.text, msg.blocks);

  await store.setRequestMessage(req.id, posted.channel, posted.ts, null);
  if (!urgent) {
    // Wait, then decide: alert only if it's still unclaimed right now. Nothing is pre-scheduled,
    // so a claim can never be followed by an "unclaimed" alert.
    const notify = async () => {
      await new Promise((r) => setTimeout(r, escalateMs));
      const latest = await store.getRequest(req.id);
      if (latest?.status !== 'open') return;
      const esc = requestBlocks(cfg, team, latest, {
        headline: `⏰ *Unclaimed after ${waitMin} min.* Anyone free?`,
        onCall: `${allMentions}\n${await whoIsFree()}`,
      });
      const sent = await slack.post(posted.channel, esc.text, esc.blocks, { thread_ts: posted.ts, reply_broadcast: true });
      await store.setEscalationTs(req.id, sent.ts);
      // Claimed in the instant between the check and the post: remove it again.
      if ((await store.getRequest(req.id))?.status !== 'open') await slack.remove(posted.channel, sent.ts).catch(() => {});
    };
    return { ok: true, message: 'Posted. Stay on your current call. Someone will claim it.', after: notify };
  }
  return { ok: true, message: 'Posted. Stay on your current call. Someone will claim it.' };
}

// Remove the "unclaimed" alert if it already went out (it's noise once someone has the call).
// Also cancels alerts pre-scheduled by older versions of the app.
async function cancelEscalation(cfg, slack, req) {
  const channel = req.channel || cfg.slack.channelId;
  const fresh = await store.getRequest(req.id);
  if (fresh?.escalation_ts) await slack.remove(channel, fresh.escalation_ts).catch(() => {});
  if (fresh?.escalation_msg_id) await slack.unschedule(channel, fresh.escalation_msg_id).catch(() => {});
}

export async function claimSwap(cfg, { ghl, slack, team, requestId, slackUserId, assignedBy, force = false }) {
  const req = await store.getRequest(requestId);
  if (!req) return { ok: false, message: 'Request not found.' };
  if (req.status !== 'open') return { ok: false, message: 'Already claimed.' };
  const me = await personForSlackUser(team, slack, slackUserId);
  if (!me) return { ok: false, message: assignedBy ? `<@${slackUserId}> isn't in the hot-swap pool. Add them first with \`/hotswap add\`.` : "You're not in the hot-swap pool, so the appointment can't be assigned to you in GHL." };
  if (me.ghlUserId === req.from_ghl_user_id) return { ok: false, message: "That's your own appointment." };

  // A call on their calendar at the same time needs a second click, not a hard stop: the
  // calendar can't know that call was pushed, no-showed or ended early (Dec 16: Vince's 4 PM
  // swap moved to 4:30 by text, so he couldn't claim Suzanne Deitering's 4 PM).
  if (!force) {
    const start = Date.parse(req.appt_start);
    const clash = (await ghl.userEvents(me.ghlUserId, start - HOUR, start + HOUR))
      .filter((e) => e.id !== req.appointment_id)
      .find((e) => Date.parse(e.startTime) < start + 45 * 60_000 && Date.parse(e.endTime) > start);
    if (clash) return clashPrompt(cfg, req, clash, { slackUserId, name: me.name, assignedBy });
  }

  const won = await store.claimRequest(req.id, me.ghlUserId, slackUserId);
  if (!won) return { ok: false, message: 'Someone else just claimed it.' };

  await cancelEscalation(cfg, slack, req);

  // The appointment moves to the claimer when they're on its calendar's team (GHL allows no one
  // else), so it lands on their GHL and Google calendar. Credit also moves via deal + contact owner.
  const { done: did, problems, later, tagged, moved, link } = await creditClaimer(cfg, ghl, team, req, me);
  const next = moved
    ? newLinkNote(link, Date.parse(req.appt_start))
    : `To join, open the appointment in GHL, use its Zoom link and ask ${mention(req.from_slack_user_id, 'the original closer')} to make you host.`;
  if (tagged) await store.markTagged(req.id);
  if (moved) await store.markClaimMoved(req.id);
  const status = [
    did.length ? `Moved to you in GHL: ${did.join(', ')}.` : '',
    later ? `The appointment moves to ${me.name} after the call, so the credit goes to them (it can't move sooner: ${later}). Nothing to fix.` : '',
    problems.length ? `⚠️ Not updated: ${problems.join('; ')}. Fix it in GHL so you get credit.` : '',
  ].filter(Boolean).join(' ');

  const msg = requestBlocks(cfg, team, { ...req, ...won }, {
    headline: `✅ *Claimed by ${mention(slackUserId, me.name)}*${assignedBy ? ` (assigned by <@${assignedBy}>)` : ''}`,
    onCall: `${status} ${next}`,
    done: true,
  });
  const out = await upsertMessage(cfg, slack, req.channel ? req : null, msg.text, msg.blocks);
  if (out.posted) await store.setRequestMessage(req.id, out.channel, out.ts, req.escalation_msg_id ?? null);
  if (assignedBy) {
    await slack.dm(slackUserId, `<@${assignedBy}> assigned you a hot swap: *${req.contact_name}* at ${formatTime(Date.parse(req.appt_start), cfg.timezone)} ET. ${status} ${next}`).catch(() => {});
    return { ok: true, message: `Assigned to ${me.name}. ${status}` };
  }
  return { ok: true, message: `${status} ${next}`.trim() };
}

const REMINDER_CUTOFF = 10 * 60_000;

// GHL cancels the original Zoom meeting when an appointment changes owner and makes a new one
// under the claimer (tested Dec 28), so the link the lead already has stops working. GHL's own
// reminder sends the new link about 5 minutes before the call; any closer to the start than
// REMINDER_CUTOFF, don't count on it. `link` comes from creditClaimer: the new URL, '' when the
// appointment has no online link (a phone call), null when it couldn't be confirmed.
export function newLinkNote(link, startMs, now = Date.now()) {
  if (link === '') return 'Join from your calendar.';
  if (!link) return "The lead's old Zoom link may have stopped working. Open the appointment in GHL and send the lead the link that's on it now.";
  const url = `<${link.replace(/&/g, '&amp;')}>`;
  return startMs - now > REMINDER_CUTOFF
    ? `The lead's old Zoom link no longer works. You're the host of the new one: ${url}. GHL sends it to the lead about 5 minutes before the call.`
    : `⚠️ The lead's old Zoom link no longer works. Send them the new one now: ${url}. You're the host.`;
}

// "Take it anyway" prompt for a claim that overlaps a call already on the claimer's calendar.
// For a manager assignment it goes to the manager and names the person being assigned.
export function clashPrompt(cfg, req, clash, { slackUserId, name, assignedBy }) {
  const tz = cfg.timezone;
  const what = `*${(clash.title || 'a call').trim()}* at ${formatTime(Date.parse(clash.startTime), tz)} ET`;
  const text = assignedBy
    ? `${name} already has ${what} on their calendar. If that call moved or isn't happening, assign *${req.contact_name}* to them anyway.`
    : `You already have ${what} on your calendar. If that call moved or isn't happening, you can still take *${req.contact_name}*.`;
  const button = assignedBy
    ? { text: `Assign to ${name.split(' ')[0]} anyway`, action_id: 'assign_force', value: `${req.id}|${slackUserId}` }
    : { text: 'Take it anyway', action_id: 'claim_force', value: String(req.id) };
  return {
    ok: false, clash: true, message: text,
    blocks: [
      { type: 'section', text: { type: 'mrkdwn', text } },
      { type: 'actions', elements: [{ type: 'button', style: 'primary', text: { type: 'plain_text', text: button.text }, action_id: button.action_id, value: button.value }] },
    ],
  };
}

const swapTag = (cfg) => cfg.ghl.hotSwapTag || 'hot-swapped';

// Hourly: take the hot-swap tag off contacts whose swapped call is over, so a later genuine
// booking gets the normal pre-call sequence. Waits 2 hours past the start (calls are 45 min).
export async function clearSwapTags(cfg, ghl, now = Date.now()) {
  const rows = await store.tagsToClear(cfg.client, new Date(now - 2 * HOUR).toISOString());
  let cleared = 0;
  for (const r of rows) {
    try { await ghl.removeTags(r.contact_id, [swapTag(cfg)]); await store.markTagCleared(r.id); cleared++; }
    catch (e) { console.error(`hot-swap tag removal failed for request ${r.id}`, e.message); }
  }
  return cleared;
}

// Hands the appointment over and returns its new link (see newLinkNote for '' and null).
async function moveAppointment(ghl, eventId, userId) {
  const address = async () => { try { return (await ghl.getAppointment(eventId)).address || ''; } catch { return null; } };
  const isUrl = (a) => /^https?:\/\//i.test(a || '');
  const before = await address();
  const res = await ghl.setAppointmentOwner(eventId, userId);
  let after = res?.address || res?.appointment?.address;
  if (!after || after === before) after = await address();
  if (after === null) return null;
  if (!isUrl(after)) return isUrl(before) || before === null ? null : '';
  return before !== null && after !== before ? after : null;
}

export async function creditClaimer(cfg, ghl, team, req, me) {
  const done = [];
  const problems = [];
  let later = ''; // why the appointment has to wait for the after-call check (settleSwapOwners)
  const from = team.byId.get(req.from_ghl_user_id)?.name || 'the original closer';
  let moved = false;
  let tagged = false;
  let link = null;
  try {
    const cal = req.calendar_id ? await ghl.calendar(req.calendar_id) : null;
    const onTeam = (cal?.teamMembers || []).some((m) => m.userId === me.ghlUserId);
    // Tag first: GHL treats the reassignment as a new booking, and the pre-call workflows
    // skip contacts with this tag. The tag is removed after the call (clearSwapTags).
    if (onTeam && req.contact_id) {
      try { await ghl.addTags(req.contact_id, [swapTag(cfg)]); tagged = true; }
      catch (e) { problems.push(`"${swapTag(cfg)}" tag (${e.message.slice(0, 80)}); the lead may get pre-call messages again`); }
    }
    if (onTeam) { link = await moveAppointment(ghl, req.appointment_id, me.ghlUserId); moved = true; done.push('appointment (now on your calendar)'); }
    else later = `${me.name} isn't on the ${cal?.name || 'calendar'} team in GHL`;
  } catch (e) { later = e.message.slice(0, 80); }
  if (!req.contact_id) return { done, problems: [...problems, 'no contact on the appointment'], later, tagged, moved, link };
  try {
    const [deal] = await ghl.openOpportunities(req.contact_id, cfg.ghl.dealPipelineIds || []);
    if (deal) { await ghl.setOpportunityOwner(deal.id, me.ghlUserId); done.push('deal owner'); }
    else problems.push('no open deal found');
  } catch (e) { problems.push(`deal owner (${e.message.slice(0, 80)})`); }
  try { await ghl.setContactOwner(req.contact_id, me.ghlUserId); done.push('contact owner'); }
  catch (e) { problems.push(`contact owner (${e.message.slice(0, 80)})`); }
  try {
    const when = `${formatTime(Date.parse(req.appt_start), cfg.timezone)} ET on ${formatDay(dateKey(Date.parse(req.appt_start), cfg.timezone))}`;
    await ghl.addNote(req.contact_id,
      `Hot swap: ${from} couldn't take the ${when} call${req.reason ? ` (${req.reason})` : ''}. ${me.name} took it. ` +
      `Deal and contact owner moved to ${me.name}. ${moved ? `The appointment moved to ${me.name}'s calendar.` : `The appointment stays under ${from} until the call is over, then moves to ${me.name}.`}`, me.ghlUserId);
    done.push('note added');
  } catch (e) { problems.push(`note (${e.message.slice(0, 80)})`); }
  return { done, problems, later, tagged, moved, link };
}

// ---------- after the call: the claimer must end up as the owner ----------

const OWNER_CHECK_TRIES = 3;

// A calendar the claimer can own this appointment on: null when its current one already works,
// otherwise the first shared sales calendar with the claimer on its team. Only the shared ones
// (ghl.transferCalendarIds) count: post-call notes and payment credit come from those, not from
// closers' own calendars. Someone on none of them keeps it where they can own it.
async function calendarForOwner(cfg, ghl, appt, userId) {
  const onTeam = async (id) => ((await ghl.calendar(id))?.teamMembers || []).some((m) => m.userId === userId);
  const shared = cfg.ghl.transferCalendarIds || [];
  if (shared.includes(appt.calendarId) && await onTeam(appt.calendarId)) return null;
  for (const id of shared) if (id !== appt.calendarId && await onTeam(id)) return id;
  if (await onTeam(appt.calendarId)) return null;
  throw new Error("they aren't on the team of any shared sales calendar in GHL");
}

// One claimed swap. Returns 'wait' (rescheduled, call still ahead), 'done' or 'skipped'.
async function settleOwner(cfg, ghl, team, req, { now, db }) {
  const claimer = req.claimed_by_ghl;
  const appt = await ghl.findEvent(req.appointment_id);
  if (!appt || appt.deleted || ['cancelled', 'invalid'].includes(appt.appointmentStatus)) return 'skipped';
  // Moving a call that hasn't happened yet can change its Zoom link, so a rescheduled one waits.
  if (Date.parse(appt.startTime) > now - 2 * HOUR) return 'wait';
  // Changed by hand after the claim (a third closer, or given back after it had moved). That's a
  // decision, not a leftover, so ask instead of overwriting it.
  const leftover = appt.assignedUserId === req.from_ghl_user_id && !req.claim_moved;
  if (appt.assignedUserId !== claimer && !leftover) {
    const holder = team.byId.get(appt.assignedUserId)?.name || (await ghl.user(appt.assignedUserId))?.name || 'someone else';
    throw Object.assign(new Error(`${holder} owns it now`), { changedBy: holder });
  }

  const calendarId = await calendarForOwner(cfg, ghl, appt, claimer);
  if (appt.assignedUserId !== claimer || calendarId) {
    // Same protection as at claim time: GHL treats the move as a new booking.
    if (req.contact_id) {
      await ghl.addTags(req.contact_id, [swapTag(cfg)]);
      await db.markTagged(req.id);
      await db.markOwnerMoved(req.id);
    }
    await ghl.transferPastAppointment(appt.id || req.appointment_id, { userId: claimer, calendarId, address: appt.address });
    const after = await ghl.getAppointment(req.appointment_id);
    if (after.assignedUserId !== claimer || (calendarId && after.calendarId !== calendarId)) throw new Error('GHL accepted the change but the owner is still wrong');
    if (req.contact_id) {
      const name = team.byId.get(claimer)?.name || (await ghl.user(claimer))?.name || 'the closer who took it';
      const cal = calendarId ? ` on ${(await ghl.calendar(calendarId))?.name || 'a shared calendar'}` : '';
      await ghl.addNote(req.contact_id, `Hot swap: the call is over, so the appointment moved to ${name}${cal}. They took the call.`, claimer)
        .catch((e) => console.error(`hot-swap note failed for request ${req.id}`, e.message));
    }
  }

  // Deal and contact moved at claim time. Put them back only if they reverted to the original
  // closer; anyone else (the post-sale team) got them on purpose.
  if (req.contact_id && req.from_ghl_user_id) {
    try {
      const deal = await ghl.latestOpportunity(req.contact_id, cfg.ghl.dealPipelineIds || []);
      if (deal?.assignedTo === req.from_ghl_user_id) await ghl.setOpportunityOwner(deal.id, claimer);
      if (await ghl.contactOwner(req.contact_id) === req.from_ghl_user_id) await ghl.setContactOwner(req.contact_id, claimer);
    } catch (e) { throw Object.assign(e, { what: 'deal or contact' }); }
  }
  return 'done';
}

// Hourly: once a swapped call is over (2 hours past its start), make sure its claimer owns the
// appointment, whatever happened at claim time. Failures are retried each hour, then posted once
// in the swap's thread. Swaps claimed before this existed have no owner_state and are left alone.
export async function settleSwapOwners(cfg, { ghl, slack, team, now = Date.now(), db = store }) {
  const rows = await db.ownerChecksDue(cfg.client, new Date(now - 2 * HOUR).toISOString());
  const result = { done: 0, skipped: 0, waiting: 0, failed: 0 };
  for (const req of rows) {
    try {
      const state = await settleOwner(cfg, ghl, team, req, { now, db });
      if (state === 'wait') { result.waiting++; continue; }
      await db.setOwnerState(req.id, state);
      result[state]++;
    } catch (e) {
      result.failed++;
      console.error(`hot-swap owner check failed for request ${req.id}`, e.message);
      const tries = await db.ownerCheckFailed(req.id, e.message.slice(0, 300));
      if (!e.changedBy && tries < OWNER_CHECK_TRIES) continue;
      const who = mention(req.claimed_by_slack, team.byId.get(req.claimed_by_ghl)?.name || 'the claimer');
      const boss = mention(team.manager.slackUserId, team.manager.name);
      const text = e.changedBy
        ? `⚠️ ${boss}, who took *${req.contact_name}*'s call? ${who} claimed the hot swap, but the appointment in GHL is now under ${e.changedBy}. I left it alone. If ${who} took the call, make them the owner in GHL so they get the credit.`
        : `⚠️ ${boss}, please make ${who} the owner of *${req.contact_name}*'s ${e.what || 'appointment'} in GHL. They took the call, but I tried ${tries} times and couldn't do it. Until it's changed, the credit may go to the original closer.`;
      try {
        await slack.post(req.channel || cfg.slack.channelId, text, undefined, req.ts ? { thread_ts: req.ts } : {});
        await db.setOwnerState(req.id, 'failed', e.message.slice(0, 300));
      } catch (err) { console.error(`hot-swap owner alert failed for request ${req.id}`, err.message); }
    }
  }
  return result;
}
