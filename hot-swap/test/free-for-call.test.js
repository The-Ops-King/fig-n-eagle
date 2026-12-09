// "Free then" line on hot-swap alerts: same free test as the roster, at the call's start time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freeForCall, freeLine } from '../lib/service.js';
import { hourStart } from '../lib/time.js';

const ET = 'America/New_York';
const cfg = { client: 'test', timezone: ET, ghl: { onCall: { calendarId: 'oncall' } }, coverage: { minFreeMinutes: 45 } };
const day = '2026-12-09';
const at = (h, m = 0) => hourStart(day, h, ET) + m * 60_000;
const ev = (h1, m1, h2, m2) => ({ startTime: new Date(at(h1, m1)).toISOString(), endTime: new Date(at(h2, m2)).toISOString() });
const sched = (from, to) => [{ timezone: ET, calendarIds: ['oncall'], rules: [{ type: 'wday', day: 'wednesday', intervals: [{ from, to }] }] }];

const people = [
  { id: 'kasia', ghlUserId: 'kasia', name: 'Kasia', slackUserId: 'UK', sched: sched('09:00', '20:00'), events: [] },
  { id: 'vince', ghlUserId: 'vince', name: 'Vince', slackUserId: 'UV', sched: sched('09:00', '20:00'), events: [ev(17, 0, 17, 45)] },
  // Busy only from 5:30: free at the top of the hour isn't enough for a 5:00 call.
  { id: 'rosa', ghlUserId: 'rosa', name: 'Rosaline', slackUserId: 'UR', sched: sched('09:00', '20:00'), events: [ev(17, 30, 18, 0)] },
  // Not working then.
  { id: 'hap', ghlUserId: 'hap', name: 'Happiness', slackUserId: 'UH', sched: sched('09:00', '16:00'), events: [] },
  // GHL read fails: left out, not counted free.
  { id: 'err', ghlUserId: 'err', name: 'Broken', slackUserId: 'UE', sched: sched('09:00', '20:00'), events: [] },
];
const byId = (id) => people.find((p) => p.id === id);
const ghl = {
  userSchedules: async (id) => { if (id === 'err') throw new Error('boom'); return byId(id).sched; },
  userEvents: async (id) => byId(id).events,
  blockedSlots: async () => [],
};
const team = { manager: { slackUserId: 'UD', name: 'David' } };

test('names only people free from the call start for 45 min', async () => {
  const free = await freeForCall(cfg, ghl, people, at(17), at(16, 57));
  assert.deepEqual(free.map((p) => p.id), ['kasia']);
});

test('call already started: checks from now', async () => {
  // At 5:20 Vince has 25 min left on his call, so still not free; Kasia is.
  const free = await freeForCall(cfg, ghl, people, at(17), at(17, 20));
  assert.deepEqual(free.map((p) => p.id), ['kasia']);
});

test('free line text', () => {
  assert.equal(freeLine(team, [people[0]]), 'Free then: <@UK>');
  assert.match(freeLine(team, []), /^Nobody is free then\. <@UD>, this call needs cover\.$/);
});
