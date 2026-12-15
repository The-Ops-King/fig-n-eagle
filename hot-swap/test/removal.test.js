// Dec 14: removing Riley posted ~5 "Riley can't make X PM" messages with no day.
// Removal now refills the hours and posts one summary with a date on every line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { removalSummary } from '../lib/service.js';

const team = { byId: new Map([['k', { name: 'Kasia K', slackUserId: 'UKASIA' }], ['h', { name: 'Happiness', slackUserId: 'UHAPPY' }]]) };
const filled = [
  { day: '2026-12-16', hour: 15, ids: [] },
  { day: '2026-12-15', hour: 14, ids: ['k'] },
  { day: '2026-12-17', hour: 16, ids: ['h'] },
];

test('summary: one dated line per hour, sorted, tags who took it, flags what nobody took', () => {
  const s = removalSummary(team, 'Riley Smith', filled);
  const lines = s.split('\n');
  assert.match(lines[0], /^\*Riley is out of the hot-swap pool\.\*/);
  assert.equal(lines[1], '• Tue, Dec 15, 2 PM ET: <@UKASIA>');
  assert.equal(lines[2], '• Wed, Dec 16, 3 PM ET: ⚠️ *NOT COVERED* (nobody is free)');
  assert.equal(lines[3], '• Thu, Dec 17, 4 PM ET: <@UHAPPY>');
  assert.match(s, /That hour needs someone/);
});

test("manager's copy uses names, no tags", () => {
  const s = removalSummary(team, 'Riley Smith', filled.slice(1), { tag: false });
  assert.match(s, /Dec 15, 2 PM ET: Kasia K/);
  assert.doesNotMatch(s, /<@/);
  assert.doesNotMatch(s, /needs someone/);
});
