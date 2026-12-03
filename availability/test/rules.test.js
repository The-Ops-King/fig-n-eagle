import test from 'node:test';
import assert from 'node:assert/strict';
import { step } from '../lib/rules.js';

const H = 3_600_000;
const rules = { minCalls: 6, clearCalls: 8, cooldownHours: 12, tightenCooldownHours: 24, lowReminderHours: 24, checkMinutes: 60, fastCheckMinutes: 10, fastAfterChangeMinutes: 60, longWindowDays: 6, longWindowHours: 48, minWindowDays: 1, confirmChecks: 2, errorChecks: 3 };
const t0 = Date.UTC(2026, 11, 2, 15);
const ok = (window = 3) => ({ status: 'ok', window, calls: 8, callsShorter: 4 });
const low = (window = 3) => ({ status: 'low', window, calls: 3, callsShorter: 2 });

test('first check posts only a status that is not ok', () => {
  assert.equal(step(null, ok(), t0, rules).events.length, 0);
  const { row, events } = step(null, low(), t0, rules);
  assert.deepEqual(events, [{ type: 'status', from: null, to: 'low' }]);
  assert.equal(row.status, 'low');
});
test('a change posts only after it holds for 2 checks in a row', () => {
  let { row } = step(null, ok(), t0, rules);
  let r = step(row, low(), t0 + H, rules);
  assert.equal(r.events.length, 0);
  assert.equal(r.row.status, 'ok');
  r = step(r.row, low(), t0 + 2 * H, rules);
  assert.deepEqual(r.events, [{ type: 'status', from: 'ok', to: 'low' }]);
  r = step(r.row, ok(4), t0 + 14 * H, rules);
  r = step(r.row, ok(4), t0 + 15 * H, rules);
  assert.deepEqual(r.events, [{ type: 'status', from: 'low', to: 'ok' }]);
});
test('back in range is silent when the window did not change (midnight refill, cancellations)', () => {
  let r = step(null, low(3), t0, rules);
  r = step(r.row, ok(3), t0 + H, rules);
  r = step(r.row, ok(3), t0 + 2 * H, rules);
  assert.equal(r.events.length, 0);
  assert.equal(r.row.status, 'ok');
  r = step(r.row, low(3), t0 + 20 * H, rules);
  r = step(r.row, low(3), t0 + 21 * H, rules);
  assert.deepEqual(r.events, [{ type: 'status', from: 'ok', to: 'low' }]);
});
test('a one-hour blip does not post', () => {
  let { row } = step(null, ok(), t0, rules);
  row = step(row, low(), t0 + H, rules).row;
  const r = step(row, ok(), t0 + 2 * H, rules);
  assert.equal(r.events.length, 0);
  assert.equal(r.row.pending_status, null);
});
test('long window alerts once after 48 hours at 6 or 7 days, 6 to 7 does not reset it', () => {
  let { row } = step(null, ok(7), t0, rules);
  row = step(row, ok(6), t0 + 24 * H, rules).row;
  let r = step(row, ok(7), t0 + 47 * H, rules);
  assert.equal(r.events.length, 0);
  r = step(r.row, ok(7), t0 + 48 * H, rules);
  assert.equal(r.events[0].type, 'long');
  assert.equal(r.events[0].since, t0);
  r = step(r.row, ok(7), t0 + 60 * H, rules);
  assert.equal(r.events.length, 0);
});
test('dropping below 6 days resets the long-window clock', () => {
  let { row } = step(null, ok(7), t0, rules);
  row = step(row, ok(5), t0 + 40 * H, rules).row;
  assert.equal(row.long_since, null);
  row = step(row, ok(7), t0 + 41 * H, rules).row;
  const r = step(row, ok(7), t0 + 88 * H, rules);
  assert.equal(r.events.length, 0);
  assert.equal(step(r.row, ok(7), t0 + 89 * H, rules).events[0].type, 'long');
});
test('errors alert once after 3 checks, keep the last status, and report when they clear', () => {
  let { row } = step(null, low(), t0, rules);
  for (let i = 1; i <= 2; i++) assert.equal(step(row, { error: 'x' }, t0, rules).events.length, 0, `check ${i}`) || (row = step(row, { error: 'x' }, t0, rules).row);
  const r = step(row, { error: 'GHL 401' }, t0, rules);
  assert.equal(r.events[0].type, 'error');
  assert.equal(r.row.status, 'low');
  assert.equal(step(r.row, { error: 'GHL 401' }, t0, rules).events.length, 0);
  assert.deepEqual(step(r.row, low(), t0, rules).events, [{ type: 'error_cleared' }]);
});

const shrink = (window = 7) => ({ status: 'shrink', window, calls: 40, callsShorter: 30 });

test('back in range waits 12 hours after the last post, then posts if still true', () => {
  let r = step(null, low(), t0, rules);
  r = step(r.row, ok(4), t0 + H, rules);
  r = step(r.row, ok(4), t0 + 2 * H, rules);
  assert.equal(r.events.length, 0);
  assert.equal(r.row.status, 'low');
  assert.equal(r.row.pending_status, 'ok');
  r = step(r.row, ok(4), t0 + 11 * H, rules);
  assert.equal(r.events.length, 0);
  r = step(r.row, ok(4), t0 + 12 * H, rules);
  assert.deepEqual(r.events, [{ type: 'status', from: 'low', to: 'ok' }]);
});
test('room to tighten posts at most once a day', () => {
  let r = step(null, shrink(), t0, rules);
  assert.equal(r.events[0].to, 'shrink');
  r = step(r.row, ok(6), t0 + 13 * H, rules);
  r = step(r.row, ok(6), t0 + 14 * H, rules);
  assert.equal(r.events[0].to, 'ok');
  r = step(r.row, shrink(), t0 + 15 * H, rules);
  r = step(r.row, shrink(), t0 + 16 * H, rules);
  assert.equal(r.events.length, 0, 'within 24h of the last tighten post');
  r = step(r.row, shrink(), t0 + 25 * H, rules);
  assert.equal(r.events.length, 0, 'within 12h of the back-in-range post');
  r = step(r.row, shrink(), t0 + 26 * H, rules);
  assert.deepEqual(r.events, [{ type: 'status', from: 'ok', to: 'shrink' }]);
});
test('running low is never held back, even right after another post', () => {
  let r = step(null, shrink(3), t0, rules);
  r = step(r.row, low(3), t0 + H, rules);
  r = step(r.row, low(3), t0 + 2 * H, rules);
  assert.deepEqual(r.events, [{ type: 'status', from: 'shrink', to: 'low' }]);
  assert.equal(r.row.low_window, 3);
});
test('still low after the window grows posts again right away, same window does not', () => {
  let r = step(null, low(3), t0, rules);
  r = step(r.row, low(3), t0 + H, rules);
  assert.equal(r.events.length, 0);
  r = step(r.row, low(4), t0 + 2 * H, rules);
  assert.deepEqual(r.events, [{ type: 'status', from: 'low', to: 'low', reason: 'extended' }]);
  assert.equal(r.row.low_window, 4);
  assert.equal(r.row.fast_until.getTime(), t0 + 3 * H);
  r = step(r.row, low(4), t0 + 3 * H, rules);
  assert.equal(r.events.length, 0);
  r = step(r.row, low(5), t0 + 4 * H, rules);
  assert.equal(r.events.length, 1);
});
test('long window alert waits for the once-a-day tighten limit', () => {
  let r = step(null, shrink(7), t0, rules);
  r = step(r.row, shrink(7), t0 + 24 * H, rules);
  r = step(r.row, ok(6), t0 + 40 * H, rules);
  r = step(r.row, ok(6), t0 + 41 * H, rules); // window changed 7 -> 6, back in range posts at 41h
  r = step(r.row, ok(6), t0 + 48 * H, rules);
  assert.equal(r.events.length, 0, 'within 12h of the last post');
  assert.equal(r.row.long_alerted, false);
  r = step(r.row, ok(6), t0 + 53 * H, rules);
  assert.equal(r.events[0].type, 'long');
});

test('low on the same window reminds once a day, not every check', () => {
  let r = step(null, low(3), t0, rules);
  for (let m = 10; m < 24 * 60; m += 10) {
    r = step(r.row, low(3), t0 + m * 60_000, rules);
    assert.equal(r.events.length, 0, `minute ${m}`);
  }
  r = step(r.row, low(3), t0 + 24 * H, rules);
  assert.deepEqual(r.events, [{ type: 'status', from: 'low', to: 'low', reason: 'reminder' }]);
  r = step(r.row, low(3), t0 + 25 * H, rules);
  assert.equal(r.events.length, 0);
});
test('extended, fills up again 10 minutes later: posts again without waiting', () => {
  let r = step(null, low(3), t0, rules);
  r = step(r.row, ok(4), t0 + 10 * 60_000, rules);       // opened day 4, 8+ calls
  r = step(r.row, ok(4), t0 + 20 * 60_000, rules);       // back in range is held (12h), stays pending
  assert.equal(r.events.length, 0);
  r = step(r.row, low(4), t0 + 30 * 60_000, rules);      // day 4 filled
  assert.equal(r.row.status, 'low');
  r = step(r.row, low(5), t0 + 40 * 60_000, rules);      // opened day 5, still low
  assert.deepEqual(r.events, [{ type: 'status', from: 'low', to: 'low', reason: 'extended' }]);
});
