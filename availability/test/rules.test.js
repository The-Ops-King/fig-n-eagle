import test from 'node:test';
import assert from 'node:assert/strict';
import { step } from '../lib/rules.js';

const H = 3_600_000;
const rules = { minCalls: 6, longWindowDays: 6, longWindowHours: 48, minWindowDays: 1, confirmChecks: 2, errorChecks: 3 };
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
  r = step(r.row, ok(), t0 + 3 * H, rules);
  r = step(r.row, ok(), t0 + 4 * H, rules);
  assert.deepEqual(r.events, [{ type: 'status', from: 'low', to: 'ok' }]);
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
