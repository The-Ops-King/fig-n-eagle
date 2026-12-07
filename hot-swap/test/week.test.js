// End to end through buildRoster (preview, no DB) with GHL faked: schedules, calls and
// blocks shaped like the real API responses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildRoster, planDays } from '../lib/service.js';
import { hourStart } from '../lib/time.js';

const ET = 'America/New_York';
const cfg = {
  client: 'test',
  timezone: ET,
  ghl: { onCall: { calendarId: 'oncall' } },
  coverage: { days: [0, 1, 2, 3, 4, 5, 6], firstHour: 14, lastHour: 17, headcount: { default: 1 }, maxConsecutiveHours: 3, maxHoursPerDay: 1, planDays: 3 },
};
const sched = (timezone, from, to) => [{
  timezone, calendarIds: ['oncall'],
  rules: ['monday', 'tuesday', 'wednesday'].map((day) => ({ type: 'wday', day, intervals: [{ from, to }] })),
}];
const iso = (day, h, m = 0) => new Date(hourStart(day, h, ET) + m * 60_000).toISOString();
const busy = (day, h, mins = 45) => ({ startTime: iso(day, h), endTime: iso(day, h, mins) });
const people = [
  { id: 'kasia', ghlUserId: 'kasia', name: 'Kasia', sched: sched('America/New_York', '11:00', '20:00') },
  { id: 'vince', ghlUserId: 'vince', name: 'Vince', sched: sched('America/Vancouver', '09:00', '16:00') },
  { id: 'happiness', ghlUserId: 'happiness', name: 'Happiness', sched: sched('America/Phoenix', '08:00', '21:00') },
  { id: 'rosaline', ghlUserId: 'rosaline', name: 'Rosaline', sched: sched('America/Los_Angeles', '05:00', '14:00') },
];
// Mon Dec 7 as it stood at the Sunday 6 PM plan; Tue and Wed open.
const calls = {
  kasia: [],
  vince: [busy('2026-12-07', 14), busy('2026-12-07', 16), busy('2026-12-07', 17)],
  happiness: [busy('2026-12-07', 14), busy('2026-12-07', 15), busy('2026-12-07', 16)],
  rosaline: [busy('2026-12-07', 15)],
};
const blocks = {
  kasia: [], happiness: [busy('2026-12-07', 17, 60)],
  vince: [busy('2026-12-07', 15, 60)],
  rosaline: [{ startTime: iso('2026-12-07', 13), endTime: iso('2026-12-07', 15, 15) }, busy('2026-12-07', 16, 60), busy('2026-12-07', 17, 60)],
};
const ghl = {
  userSchedules: async (id) => people.find((p) => p.id === id).sched,
  userEvents: async (id) => calls[id],
  blockedSlots: async (id) => blocks[id],
};
const team = { people, byId: new Map(people.map((p) => [p.id, p])) };
const now = hourStart('2026-12-06', 18, ET);

test('planDays: the configured window starting at the day', () => {
  assert.deepEqual(planDays(cfg, '2026-12-07'), ['2026-12-07', '2026-12-08', '2026-12-09']);
  assert.equal(planDays({ coverage: {} }, '2026-12-07').length, 7);
});

test('week ahead: Monday still covered by the only free closer; other days one hour each', async () => {
  const r = await buildRoster(cfg, { ghl, team, day: '2026-12-07', apply: false, now });
  assert.deepEqual(r.errors, []);
  for (const [day, d] of r.week) {
    assert.deepEqual(d.gaps, [], day);
    for (const ids of d.assignments.values()) assert.equal(ids.length, 1, day);
  }
  const mon = [...r.week.get('2026-12-07').assignments.values()].flat();
  assert.deepEqual(mon, ['kasia', 'kasia', 'kasia', 'kasia']);
  for (const day of ['2026-12-08', '2026-12-09']) {
    const ids = [...r.week.get(day).assignments.values()].flat();
    assert.equal(new Set(ids).size, 4, `${day}: ${ids}`); // four people, one hour each
  }
  // Monday's result is what the plan post shows.
  assert.deepEqual([...r.assignments.values()].flat(), mon);
});
