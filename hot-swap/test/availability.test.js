import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freeHours, pickSchedules, workingIntervals, subtractBusy, mergeIntervals } from '../lib/availability.js';
import { zonedToUtc, nextDateKey, weekdayOf, parseDateKey, hourStart } from '../lib/time.js';

const M = 60_000, H = 60 * M;
const t = (h, m = 0) => h * H + m * M;
const tz = { zonedToUtc, nextDateKey, weekdayOf, parseDateKey };
const ET = 'America/New_York';
const et = (h, m = 0) => hourStart('2026-12-04', h, ET) + m * M; // Fri Dec 4

test('free from the top of the hour for 45 minutes', () => {
  assert.deepEqual(freeHours([[t(9), t(11)]], [t(9), t(10)]), [t(9), t(10)]);
  assert.deepEqual(freeHours([[t(9), t(10, 30)]], [t(9), t(10)]), [t(9)]); // 10:00-10:30 too short
  assert.deepEqual(freeHours([[t(9, 15), t(11)]], [t(9)]), []); // not free at 9:00
  assert.deepEqual(freeHours([], [t(9)]), []);
});

test('hour already under way: checks from now (rounded up) to the end of the hour', () => {
  assert.deepEqual(freeHours([[t(9, 15), t(10)]], [t(9)], 45, { now: t(9, 13), stepMinutes: 5 }), [t(9)]);
  assert.deepEqual(freeHours([[t(9, 30), t(10)]], [t(9)], 45, { now: t(9, 13), stepMinutes: 5 }), []);
});

test('subtractBusy cuts busy time out of working time', () => {
  assert.deepEqual(subtractBusy([[t(9), t(17)]], [[t(10), t(10, 45)], [t(12), t(13)]]),
    [[t(9), t(10)], [t(10, 45), t(12)], [t(13), t(17)]]);
  assert.deepEqual(subtractBusy([[t(9), t(10)]], [[t(8), t(11)]]), []);
  assert.deepEqual(mergeIntervals([[t(9), t(10)], [t(9, 30), t(11)], [t(12), t(13)]]), [[t(9), t(11)], [t(12), t(13)]]);
});

test('weekly hours are expanded in the schedule timezone', () => {
  // Vince: Fri 09:00-16:00 Vancouver. BC is on UTC-7 all year from 2026, so 11 AM - 6 PM ET
  const s = [{ timezone: 'America/Vancouver', rules: [{ type: 'wday', day: 'friday', intervals: [{ from: '09:00', to: '16:00' }] }] }];
  assert.deepEqual(workingIntervals(s, ['2026-12-03', '2026-12-04', '2026-12-05'], tz), [[et(11), et(18)]]);
});

test('a date rule replaces that weekday; an empty one means a day off; 00:00 ends at midnight', () => {
  const rules = [
    { type: 'wday', day: 'friday', intervals: [{ from: '09:00', to: '17:00' }] },
    { type: 'wday', day: 'thursday', intervals: [{ from: '18:00', to: '00:00' }] },
    { type: 'date', date: '2026-12-04', intervals: [{ from: '13:00', to: '15:00' }] },
  ];
  const s = [{ timezone: ET, rules }];
  assert.deepEqual(workingIntervals(s, ['2026-12-04'], tz), [[et(13), et(15)]]);
  assert.deepEqual(workingIntervals(s, ['2026-12-03'], tz), [[hourStart('2026-12-03', 18, ET), et(0)]]);
  const off = [{ timezone: ET, rules: [...rules.slice(0, 2), { type: 'date', date: '2026-12-04', intervals: [] }] }];
  assert.deepEqual(workingIntervals(off, ['2026-12-04'], tz), []);
});

test('pickSchedules prefers the schedule attached to the on-call calendar', () => {
  const a = { id: 'a', calendarIds: ['X'] }, b = { id: 'b', calendarIds: ['ONCALL'] };
  assert.deepEqual(pickSchedules([a, b], 'ONCALL'), [b]);
  assert.deepEqual(pickSchedules([a], 'ONCALL'), [a]);
  assert.equal(pickSchedules([], 'ONCALL'), null);
});

test('Kasia, Fri Dec 4: free 12:45-2 PM ET counts for the 1 PM hour', () => {
  const s = [{ timezone: ET, rules: [{ type: 'wday', day: 'friday', intervals: [{ from: '11:00', to: '20:00' }] }] }];
  const busy = [[et(11), et(11, 45)], [et(12), et(12, 45)], [et(14), et(14, 45)], [et(18), et(18, 45)], [et(19), et(19, 45)]];
  const free = subtractBusy(workingIntervals(s, ['2026-12-04'], tz), busy);
  const hours = [11, 12, 13, 14, 15, 16, 17, 18, 19, 20];
  assert.deepEqual(freeHours(free, hours.map((h) => et(h))).map((ms) => hours.find((h) => et(h) === ms)), [13, 15, 16, 17]);
});
