import test from 'node:test';
import assert from 'node:assert/strict';
import { countCalls, windowDays, durationMs, callsByDay, evaluate } from '../lib/capacity.js';

const M = 60_000, H = 60 * M, D = 24 * H;
const rules = { minCalls: 6, clearCalls: 8, minWindowDays: 1, longWindowDays: 6 };
const now = Date.UTC(2026, 11, 2, 14);

test('countCalls: overlapping 15-minute start times in one free hour hold one 45-minute call', () => {
  assert.equal(countCalls([0, 15].map((m) => now + m * M), 45 * M), 1);
  assert.equal(countCalls([0, 15, 30, 45, 60, 75].map((m) => now + m * M), 45 * M), 2);
});
test('countCalls: back-to-back calls count separately, order does not matter', () => {
  assert.equal(countCalls([now + 2 * H, now, now + H], 45 * M), 3);
  assert.equal(countCalls([], 45 * M), 0);
});
test('windowDays / durationMs handle units and missing range', () => {
  assert.equal(windowDays({ allowBookingFor: 3, allowBookingForUnit: 'days' }), 3);
  assert.equal(windowDays({ allowBookingFor: 2, allowBookingForUnit: 'weeks' }), 14);
  assert.equal(windowDays({ allowBookingFor: null }), null);
  assert.equal(durationMs({ slotDuration: 45, slotDurationUnit: 'mins' }), 45 * M);
  assert.equal(durationMs({ slotDuration: 2, slotDurationUnit: 'hours' }), 2 * H);
});
test('callsByDay adds up closers and cuts at each day boundary', () => {
  const a = [now + H, now + D + H];
  const b = [now + H, now + 2 * D + H];
  assert.deepEqual(callsByDay([a, b], 45 * M, now, 3), [2, 3, 4]);
})
test('callsByDay counts calendar days in the business timezone, like GHL', () => {
  const eveningET = Date.UTC(2026, 11, 3, 1); // Wed 12/2 8 PM ET
  const slots = [Date.UTC(2026, 11, 3, 3), Date.UTC(2026, 11, 3, 14), Date.UTC(2026, 11, 5, 14), Date.UTC(2026, 11, 6, 14)];
  // 10 PM Wed = day 1, Thu 9 AM = day 2, Sat 9 AM = day 4 (outside 3 days)
  assert.deepEqual(callsByDay([slots], 45 * M, eveningET, 3, 'America/New_York'), [1, 2, 2]);
  assert.deepEqual(callsByDay([slots], 45 * M, eveningET, 3, 'UTC'), [2, 2, 3]);
});
test('evaluate: fewer than 6 calls is low and suggests one more day', () => {
  const r = evaluate({ memberSlots: [[now + H, now + 2 * H]], durMs: 45 * M, now, window: 3, rules });
  assert.equal(r.status, 'low');
  assert.equal(r.calls, 2);
  assert.equal(r.suggestDays, 4);
});
test('evaluate: 8+ calls already in a shorter window suggests the shortest window that still has 8', () => {
  const day1 = [0, 1, 2, 3, 4].map((h) => now + h * H);
  const day2 = [0, 1, 2, 3].map((h) => now + D + h * H);
  const r = evaluate({ memberSlots: [[...day1, ...day2]], durMs: 45 * M, now, window: 7, rules });
  assert.equal(r.status, 'shrink');
  assert.equal(r.suggestDays, 2);
});
test('evaluate: 6+ calls only when the last day is included is ok', () => {
  const slots = [0, 1, 2, 3, 4, 5].map((h) => now + 2 * D + h * H);
  const r = evaluate({ memberSlots: [slots], durMs: 45 * M, now, window: 3, rules });
  assert.equal(r.status, 'ok');
  assert.equal(r.calls, 6);
});
test('evaluate: slots past the window are ignored', () => {
  const r = evaluate({ memberSlots: [[now + 5 * D]], durMs: 45 * M, now, window: 3, rules });
  assert.equal(r.calls, 0);
});
test('evaluate: never suggests a window below minWindowDays', () => {
  const r3 = { ...rules, minWindowDays: 3 };
  const lots = Array.from({ length: 7 }, (_, d) => [0, 1, 2, 3, 4, 5, 6].map((h) => now + d * D + h * H)).flat();
  assert.equal(evaluate({ memberSlots: [lots], durMs: 45 * M, now, window: 3, rules: r3 }).status, 'ok');
  const r = evaluate({ memberSlots: [lots], durMs: 45 * M, now, window: 7, rules: r3 });
  assert.equal(r.status, 'shrink');
  assert.equal(r.suggestDays, 3);
});

test('evaluate: once low, 6 or 7 calls is still low; 8 clears it', () => {
  const slots = (n) => Array.from({ length: n }, (_, h) => now + 2 * D + h * H); // all on the last day
  const ev = (n, wasLow) => evaluate({ memberSlots: [slots(n)], durMs: 45 * M, now, window: 3, rules, wasLow }).status;
  assert.equal(ev(6, false), 'ok');
  assert.equal(ev(7, true), 'low');
  assert.equal(ev(8, true), 'ok');
});
test('evaluate: tightening needs 8 calls in the shorter window, not 6', () => {
  const day1 = (n) => Array.from({ length: n }, (_, h) => now + h * H);
  const ev = (n) => evaluate({ memberSlots: [day1(n)], durMs: 45 * M, now, window: 3, rules });
  assert.equal(ev(7).status, 'ok');
  assert.equal(ev(8).status, 'shrink');
  assert.equal(ev(8).suggestDays, 1);
});
