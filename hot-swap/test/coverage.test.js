import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig, dayCoverage } from '../lib/config.js';
import { HOLIDAYS, holidayOn } from '../lib/holidays.js';
import { weekdayOf } from '../lib/time.js';

const cfg = loadConfig('fig-n-eagle');
const all = [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20];

test('default: config hours', () => {
  assert.deepEqual(dayCoverage(cfg, '2026-11-25', [], 3).hours, all);
});

test('weekday rule applies to that weekday', () => {
  const rules = [{ kind: 'weekday', key: '6', mode: 'hours', first_hour: 10, last_hour: 15 }];
  assert.deepEqual(dayCoverage(cfg, '2026-11-28', rules, 6).hours, [10, 11, 12, 13, 14, 15]);
  assert.deepEqual(dayCoverage(cfg, '2026-11-27', rules, 5).hours, all);
});

test('date rule beats weekday rule; off means no hours', () => {
  const rules = [
    { kind: 'weekday', key: '4', mode: 'hours', first_hour: 9, last_hour: 12 },
    { kind: 'date', key: '2026-11-26', mode: 'off' },
  ];
  assert.deepEqual(dayCoverage(cfg, '2026-11-26', rules, 4), { hours: [], source: 'date', rule: rules[1] });
  assert.deepEqual(dayCoverage(cfg, '2026-12-03', rules, 4).hours, [9, 10, 11, 12]);
});

test('config daysOff: no hours, beats a weekday rule; a date rule can reopen it', () => {
  const cfg = { coverage: { days: [5], firstHour: 8, lastHour: 20, daysOff: ['2027-01-01'] } };
  const weekly = { kind: 'weekday', key: '5', mode: 'hours', first_hour: 14, last_hour: 17 };
  assert.deepEqual(dayCoverage(cfg, '2027-01-01', [weekly], 5).hours, []);
  assert.deepEqual(dayCoverage(cfg, '2027-01-08', [weekly], 5).hours, [14, 15, 16, 17]);
  const open = { kind: 'date', key: '2027-01-01', mode: 'hours', first_hour: 10, last_hour: 11 };
  assert.deepEqual(dayCoverage(cfg, '2027-01-01', [weekly, open], 5).hours, [10, 11]);
});

test('holidays land on the right dates each year', () => {
  const on = (y) => Object.values(HOLIDAYS).map((h) => h.on(y));
  assert.deepEqual(on(2026), ['2026-01-01', '2026-05-25', '2026-07-04', '2026-09-07', '2026-11-26', '2026-12-25']);
  assert.deepEqual(on(2027), ['2027-01-01', '2027-05-31', '2027-07-04', '2027-09-06', '2027-11-25', '2027-12-25']);
  assert.deepEqual(on(2028), ['2028-01-01', '2028-05-29', '2028-07-04', '2028-09-04', '2028-11-23', '2028-12-25']);
});

test('F&E: every holiday is off with no rule set, beats a weekday rule, and a date rule opens it', () => {
  for (const [id, h] of Object.entries(HOLIDAYS)) {
    const day = h.on(2027);
    const weekly = { kind: 'weekday', key: String(weekdayOf(day)), mode: 'hours', first_hour: 14, last_hour: 17 };
    assert.deepEqual(dayCoverage(cfg, day, [weekly], weekdayOf(day)), { hours: [], source: 'date', holiday: h.name }, id);
    const open = { kind: 'date', key: day, mode: 'hours', first_hour: 10, last_hour: 11 };
    assert.deepEqual(dayCoverage(cfg, day, [weekly, open], weekdayOf(day)).hours, [10, 11], id);
  }
  assert.deepEqual(dayCoverage(cfg, '2027-01-04', [], 1).hours, all);
  assert.equal(holidayOn('2027-12-25', ['thanksgiving']), null);
});
