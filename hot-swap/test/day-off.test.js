// Dec 27: turning a planned day off left its on-call appointments in GHL, blocking bookings.
// Runs buildRoster(apply) and setCoverage against an in-memory database (Neon's HTTP API faked).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { neonConfig } from '@neondatabase/serverless';
import { buildRoster, setCoverage, upcomingCoverage } from '../lib/service.js';
import { dateKey, hourStart, nextDateKey } from '../lib/time.js';

process.env.DATABASE_URL = 'postgresql://u:p@fake.neon.tech/db';
const ET = 'America/New_York';
let slots; let rules; let deleted; let created;

neonConfig.fetchFunction = async (_url, { body }) => {
  const { query, params = [] } = JSON.parse(body);
  let rows = [];
  if (/FROM roster_slots WHERE client = \$1 AND day = \$2 AND status/.test(query)) rows = slots.filter((s) => s.day === params[1] && s.status === 'active');
  else if (/UPDATE roster_slots SET status = 'released'/.test(query)) {
    rows = slots.filter((s) => String(s.id) === String(params[0]) && s.status === 'active');
    for (const s of rows) s.status = 'released';
  } else if (/INSERT INTO roster_slots/.test(query)) {
    const [, day, hour, ghl_user_id, block_event_id, source] = params;
    rows = [{ id: slots.length + 1, day, hour: Number(hour), ghl_user_id, block_event_id, source, status: 'active' }];
    slots.push(rows[0]);
  } else if (/INSERT INTO coverage_rules/.test(query)) rules.push({ kind: params[1], key: params[2], mode: params[3], first_hour: params[4], last_hour: params[5] });
  else if (/FROM coverage_rules/.test(query)) rows = rules;
  const names = Object.keys(rows[0] || {});
  const out = { command: 'X', rowCount: rows.length, fields: names.map((name) => ({ name, dataTypeID: typeof rows[0][name] === 'number' ? 23 : 25 })), rows: rows.map((r) => names.map((n) => (r[n] == null ? null : String(r[n])))) };
  return new Response(JSON.stringify(out), { status: 200 });
};

const person = { id: 'sandy', ghlUserId: 'sandy', name: 'Sandy' };
const team = { people: [person], byId: new Map([['sandy', person]]), manager: {} };
const ghl = {
  userSchedules: async () => [], userEvents: async () => [], blockedSlots: async () => [],
  findEvent: async (id) => ({ id, calendarId: 'oncall', title: '(Sandy) On-Call' }),
  setAppointmentTitle: async () => {},
  deleteEvent: async (id) => { deleted.push(id); },
  createOnCall: async () => { created.push(1); return `new${created.length}`; },
};
const slack = { post: async () => ({ channel: 'C', ts: '1' }), update: async () => {}, remove: async () => {} };
const cfgWith = (coverage) => ({
  client: 'test', timezone: ET, blockTitle: 'On-Call', ghl: { onCall: { calendarId: 'oncall' } }, slack: { channelId: 'C' },
  coverage: { days: [0, 1, 2, 3, 4, 5, 6], firstHour: 14, lastHour: 17, maxHoursPerDay: 1, maxHoursPerDayLimit: 2, planDays: 7, ...coverage },
});
const slot = (id, day, hour, source = 'auto') => ({ id, day, hour, ghl_user_id: 'sandy', block_event_id: `ev${id}`, source, status: 'active' });

beforeEach(() => { slots = []; rules = []; deleted = []; created = []; });

test('nightly run: a day off is cleared (volunteered hours too) and not refilled', async () => {
  slots = [slot(1, '2027-01-01', 14), slot(2, '2027-01-01', 15, 'volunteer')];
  const r = await buildRoster(cfgWith({ daysOff: ['2027-01-01'] }), { ghl, team, day: '2027-01-01', days: ['2027-01-01'], apply: true, now: hourStart('2026-12-31', 18, ET) });
  assert.deepEqual(r.errors, []);
  assert.deepEqual(deleted, ['ev1', 'ev2']);
  assert.equal(created.length, 0);
  assert.ok(slots.every((s) => s.status === 'released'));
});

test('nightly run: hours already planned past the limit are cut to two', async () => {
  slots = [14, 15, 16].map((h, i) => slot(i + 1, '2027-01-04', h));
  const r = await buildRoster(cfgWith({}), { ghl, team, day: '2027-01-04', days: ['2027-01-04'], apply: true, now: hourStart('2027-01-03', 18, ET) });
  assert.deepEqual(r.errors, []);
  assert.equal(slots.filter((s) => s.status === 'active').length, 2);
  assert.equal(r.gaps.length, 2);
});

test('/hotswap dates off: a day later in the planned week is cleared right away', async () => {
  let day = dateKey(Date.now(), ET);
  for (let i = 0; i < 5; i++) day = nextDateKey(day);
  slots = [slot(1, day, 14), slot(2, day, 15)];
  const r = await setCoverage(cfgWith({}), { ghl, slack, team }, { day, scope: 'date', mode: 'off', by: 'U' });
  assert.deepEqual(deleted, ['ev1', 'ev2']);
  assert.match(r.message, /no coverage\. Updated the roster\.$/);
});

test('nightly run: a holiday is cleared and not refilled, with no rule or date set', async () => {
  slots = [slot(1, '2027-11-25', 14)];
  const r = await buildRoster(cfgWith({ holidays: ['thanksgiving'] }), { ghl, team, day: '2027-11-25', days: ['2027-11-25'], apply: true, now: hourStart('2027-11-24', 18, ET) });
  assert.deepEqual(r.errors, []);
  assert.deepEqual(deleted, ['ev1']);
  assert.equal(created.length, 0);
});

test('/hotswap dates names the holiday, and "normal" on one says it stays off', async () => {
  const cfg = cfgWith({ holidays: ['christmas-day'] });
  const up = await upcomingCoverage(cfg, 2, hourStart('2027-12-24', 9, ET));
  assert.deepEqual(up.map((u) => u.label), ['Normal (2 PM–6 PM)', 'Off (Christmas Day)']);
  const r = await setCoverage(cfg, { ghl, slack, team }, { day: '2035-12-25', scope: 'date', mode: 'normal', by: 'U' });
  assert.match(r.message, /It's Christmas Day, so there's still no on-call/);
});
