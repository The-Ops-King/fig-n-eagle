import { test } from 'node:test';
import assert from 'node:assert/strict';
import { requestRouting } from '../lib/service.js';

const cfg = {};
const start = Date.parse('2026-12-09T21:00:00Z'); // 4 PM ET

// Dec 9: Vince asked at 4:01 PM ET for his 4:00 call; Kasia was on call. It went to everyone.
test('call already started: on-call closer first, everyone after 1 min', () => {
  assert.deepEqual(requestRouting(cfg, start, 1, start + 60_000), { urgent: false, soon: true, waitMin: 1 });
});

test('call well ahead: on-call first, everyone after 3 min', () => {
  assert.deepEqual(requestRouting(cfg, start, 1, start - 30 * 60_000), { urgent: false, soon: false, waitMin: 3 });
});

test('nobody on call: everyone right away', () => {
  assert.equal(requestRouting(cfg, start, 0, start - 30 * 60_000).urgent, true);
});

test('wait times come from config', () => {
  const c = { claim: { escalateAfterMinutes: 5, urgentEscalateAfterMinutes: 2 } };
  assert.equal(requestRouting(c, start, 1, start - 4 * 60_000).waitMin, 2);
  assert.equal(requestRouting(c, start, 1, start - 6 * 60_000).waitMin, 5);
});
