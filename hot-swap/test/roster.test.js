import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planRoster, pickReplacement } from '../lib/roster.js';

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
