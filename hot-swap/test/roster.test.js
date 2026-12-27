import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planRoster, planWeek, pickReplacement } from '../lib/roster.js';

const person = (id, free, load = 0) => ({ id, name: id, free: new Set(free), load });

test('fills headcount and reports gaps', () => {
  const r = planRoster({
    hours: [8, 9, 10],
    people: [person('a', [8, 9]), person('b', [9])],
    headcount: (h) => (h === 9 ? 2 : 1),
  });
  assert.deepEqual(r.assignments.get(8), ['a']);
  assert.deepEqual(r.assignments.get(9).sort(), ['a', 'b']);
  assert.deepEqual(r.assignments.get(10), []);
  assert.deepEqual(r.gaps, [{ hour: 10, missing: 1 }]);
});

test('respects max consecutive hours', () => {
  const r = planRoster({
    hours: [8, 9, 10, 11],
    people: [person('a', [8, 9, 10, 11]), person('b', [8, 9, 10, 11], 5)],
    headcount: () => 1,
    maxConsecutive: 2,
  });
  const seq = [8, 9, 10, 11].map((h) => r.assignments.get(h)[0]);
  assert.deepEqual(seq, ['a', 'a', 'b', 'b']);
});

test('spreads load: lighter day wins a tie', () => {
  const r = planRoster({ hours: [8], people: [person('busy', [8], 6), person('light', [8], 1)], headcount: () => 1 });
  assert.deepEqual(r.assignments.get(8), ['light']);
});

test('locked assignments are kept and count toward headcount', () => {
  const r = planRoster({
    hours: [8],
    people: [person('a', [8]), person('b', [])],
    headcount: () => 2,
    locked: new Map([[8, ['b']]]),
  });
  assert.deepEqual(r.assignments.get(8), ['b', 'a']);
  assert.deepEqual(r.gaps, []);
});

test('never assigns someone who is not free', () => {
  const r = planRoster({ hours: [8], people: [person('a', [9])], headcount: () => 1 });
  assert.deepEqual(r.assignments.get(8), []);
});

test('pickReplacement excludes the person dropping out', () => {
  const p = pickReplacement({ hour: 8, people: [person('a', [8]), person('b', [8], 3)], exclude: ['a'] });
  assert.equal(p.id, 'b');
  assert.equal(pickReplacement({ hour: 8, people: [person('a', [9])] }), null);
});

test('coverage beats the consecutive-hours limit when nobody else is free', () => {
  const r = planRoster({
    hours: [8, 9, 10, 11],
    people: [person('a', [8, 9, 10, 11]), person('b', [8])],
    headcount: () => 1,
    maxConsecutive: 2,
  });
  const seq = [8, 9, 10, 11].map((h) => r.assignments.get(h)[0]);
  assert.equal(seq.every(Boolean), true);
  assert.deepEqual(r.gaps, []);
});

test('extraSlots keeps volunteers over auto picks, then the earliest', async () => {
  const { extraSlots } = await import('../lib/service.js');
  const slots = [{ id: 5, source: 'auto' }, { id: 7, source: 'volunteer' }, { id: 3, source: 'auto' }];
  assert.deepEqual(extraSlots(slots, 1).map((s) => s.id), [3, 5]);
  assert.deepEqual(extraSlots(slots, 2).map((s) => s.id), [5]);
  assert.deepEqual(extraSlots(slots.slice(0, 1), 1), []);
});

const seqOf = (r, hours) => hours.map((h) => r.assignments.get(h).join('+'));
const tally = (r) => {
  const c = {};
  for (const ids of r.assignments.values()) for (const id of ids) c[id] = (c[id] || 0) + 1;
  return c;
};

test('round robin: everyone free all day gets an even share, in blocks', () => {
  const hours = [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19];
  const all = hours;
  const r = planRoster({ hours, people: [person('a', all), person('b', all), person('c', all)], headcount: () => 1, maxConsecutive: 3 });
  assert.deepEqual(r.gaps, []);
  assert.deepEqual(Object.values(tally(r)).sort(), [4, 4, 4]);
  for (const ids of r.assignments.values()) assert.equal(ids.length, 1);
  // no one on more than 3 hours in a row
  const seq = seqOf(r, hours);
  for (let i = 3; i < seq.length; i++) assert.ok(!(seq[i] === seq[i - 1] && seq[i] === seq[i - 2] && seq[i] === seq[i - 3]));
});

test('round robin never leaves an hour empty to be fair', () => {
  const hours = [8, 9, 10, 11, 12];
  const r = planRoster({ hours, people: [person('wide', hours), person('narrow', [10])], headcount: () => 1 });
  assert.deepEqual(r.gaps, []);
  assert.deepEqual(tally(r), { wide: 4, narrow: 1 });
  assert.deepEqual(r.assignments.get(10), ['narrow']);
});

test('the person someone else cannot replace gets their scarce hours, the flexible one the rest', () => {
  // greedy would hand "a" 8-9-10 and leave "b" (free only 8-10) with nothing to balance it
  const hours = [8, 9, 10, 11, 12, 13];
  const r = planRoster({ hours, people: [person('a', hours), person('b', [8, 9, 10])], headcount: () => 1 });
  assert.deepEqual(tally(r), { a: 3, b: 3 });
});

test('spare hour goes to whoever had fewer on-call hours recently', () => {
  const hours = [8, 9, 10];
  const p = (id, recent) => ({ ...person(id, hours), recent });
  const r = planRoster({ hours, people: [p('a', 10), p('b', 2)], headcount: () => 1 });
  assert.deepEqual(tally(r), { a: 1, b: 2 });
});

test('existing bookings are kept when they are already fair', () => {
  const hours = [8, 9, 10, 11];
  const current = new Map([[8, ['b']], [9, ['b']], [10, ['a']], [11, ['a']]]);
  const r = planRoster({ hours, people: [person('a', hours), person('b', hours)], headcount: () => 1, current });
  assert.deepEqual(seqOf(r, hours), ['b', 'b', 'a', 'a']);
});

test('unfair existing bookings are rebalanced, keeping as many as possible', () => {
  const hours = [8, 9, 10, 11];
  const current = new Map(hours.map((h) => [h, ['a']]));
  const r = planRoster({ hours, people: [person('a', hours), person('b', hours)], headcount: () => 1, current });
  assert.deepEqual(tally(r), { a: 2, b: 2 });
});

// ---------- week ahead ----------

const weekPerson = (id, freeByDay, { open, recent = 0 } = {}) => ({
  id, name: id, open, recent,
  byDay: new Map(Object.entries(freeByDay).map(([k, hrs]) => [k, { free: new Set(hrs), load: 0 }])),
});
const dayOf = (key, hours, extra = {}) => ({ key, hours, headcount: () => 1, ...extra });
const count = (plan) => {
  const c = {};
  for (const { assignments } of plan.values()) for (const ids of assignments.values()) for (const id of ids) c[id] = (c[id] || 0) + 1;
  return c;
};
const perDay = (plan, key) => {
  const c = {};
  for (const ids of plan.get(key).assignments.values()) for (const id of ids) c[id] = (c[id] || 0) + 1;
  return c;
};

test('week: with enough people free, nobody gets more than one hour a day', () => {
  const hrs = [14, 15, 16, 17];
  const days = ['mon', 'tue', 'wed'].map((k) => dayOf(k, hrs));
  const all = { mon: hrs, tue: hrs, wed: hrs };
  const plan = planWeek({ days, people: ['a', 'b', 'c', 'd'].map((id) => weekPerson(id, all)), maxPerDay: 1 });
  for (const k of ['mon', 'tue', 'wed']) {
    assert.deepEqual(plan.get(k).gaps, []);
    assert.ok(Object.values(perDay(plan, k)).every((n) => n === 1), k);
  }
});

test('week: the hour is still covered when only one person is free (cap gives way)', () => {
  // Monday Dec 7: only Kasia was free 2-6 PM.
  const hrs = [14, 15, 16, 17];
  const plan = planWeek({
    days: [dayOf('mon', hrs)],
    people: [weekPerson('kasia', { mon: hrs }), weekPerson('vince', { mon: [] }), weekPerson('rosaline', { mon: [] })],
    maxPerDay: 1,
  });
  assert.deepEqual(plan.get('mon').gaps, []);
  assert.deepEqual(count(plan), { kasia: 4 });
});

test('week: when the cap must give way, the extra hours go to whoever has fewest that week', () => {
  // Mon: only a and b free, 3 hours -> one of them goes over. b already carries Tue alone,
  // so a takes the extra Monday hour.
  const plan = planWeek({
    days: [dayOf('mon', [14, 15, 16]), dayOf('tue', [14, 15])],
    people: [weekPerson('a', { mon: [14, 15, 16], tue: [] }), weekPerson('b', { mon: [14, 15, 16], tue: [14, 15] })],
    maxPerDay: 1,
  });
  assert.deepEqual(perDay(plan, 'mon'), { a: 2, b: 1 });
  assert.deepEqual(count(plan), { a: 2, b: 3 });
});

test('week: hours are shared in proportion to open hours (part-timer gets fewer)', () => {
  const hrs = [14, 15, 16, 17];
  const keys = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  const all = Object.fromEntries(keys.map((k) => [k, hrs]));
  const plan = planWeek({
    days: keys.map((k) => dayOf(k, hrs)),
    people: [weekPerson('full1', all, { open: 40 }), weekPerson('full2', all, { open: 40 }), weekPerson('part', all, { open: 20 })],
    maxPerDay: Infinity,
  });
  const c = count(plan);
  assert.equal(c.full1 + c.full2 + c.part, 24);
  assert.ok(c.part === 4 || c.part === 5, String(c.part)); // 24 * 20/100 = 4.8
  assert.ok(Math.abs(c.full1 - c.full2) <= 1);
});

test('week: hours already locked on a day count toward that day cap', () => {
  const hrs = [14, 15];
  const plan = planWeek({
    days: [dayOf('mon', hrs, { locked: new Map([[14, ['a']]]) })],
    people: [weekPerson('a', { mon: hrs }), weekPerson('b', { mon: hrs })],
    maxPerDay: 1,
  });
  assert.deepEqual(plan.get('mon').assignments.get(15), ['b']);
});

test('week: existing auto picks stay when they are already fair', () => {
  const hrs = [14, 15];
  const current = new Map([[14, ['b']], [15, ['a']]]);
  const plan = planWeek({
    days: [dayOf('mon', hrs, { current })],
    people: [weekPerson('a', { mon: hrs }), weekPerson('b', { mon: hrs })],
    maxPerDay: 1,
  });
  assert.deepEqual(plan.get('mon').assignments.get(14), ['b']);
  assert.deepEqual(plan.get('mon').assignments.get(15), ['a']);
});

test('week: hard limit leaves the hour open instead of giving someone a third', () => {
  const hrs = [14, 15, 16, 17];
  const plan = planWeek({
    days: [dayOf('mon', hrs)],
    people: [weekPerson('kasia', { mon: hrs }), weekPerson('vince', { mon: [] })],
    maxPerDay: 1,
    maxPerDayHard: 2,
  });
  assert.deepEqual(count(plan), { kasia: 2 });
  assert.equal(plan.get('mon').gaps.length, 2);
});

test('week: a second hour is used only when needed, and before leaving a gap', () => {
  const hrs = [14, 15, 16];
  const run = (ids) => planWeek({ days: [dayOf('mon', hrs)], people: ids.map((id) => weekPerson(id, { mon: hrs })), maxPerDay: 1, maxPerDayHard: 2 });
  assert.deepEqual(count(run(['a', 'b', 'c'])), { a: 1, b: 1, c: 1 });
  const two = run(['a', 'b']);
  assert.deepEqual(two.get('mon').gaps, []);
  assert.deepEqual(Object.values(count(two)).sort(), [1, 2]);
});

test('week: volunteered hours count toward the hard limit', () => {
  const hrs = [14, 15, 16];
  const plan = planWeek({
    days: [dayOf('mon', hrs, { locked: new Map([[14, ['a']], [15, ['a']]]) })],
    people: [weekPerson('a', { mon: hrs })],
    maxPerDay: 1,
    maxPerDayHard: 2,
  });
  assert.deepEqual(plan.get('mon').gaps, [{ hour: 16, missing: 1 }]);
});
