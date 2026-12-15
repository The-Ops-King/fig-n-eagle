import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeToken, readToken } from '../lib/token.js';
import { workingMsBetween, endOfNextBusinessDay } from '../lib/time.js';
import { contactIdFromUrl, fieldValue } from '../lib/ghl.js';

const HOUR = 3_600_000;
const ET = 'America/New_York';
const BH = { days: [1, 2, 3, 4, 5], start: 9, end: 18 };

test('form tokens round-trip, and fail when forged or expired', () => {
  const now = Date.parse('2026-12-15T12:00:00Z');
  const t = makeToken('pay_123', { secret: 's', now });
  assert.equal(readToken(t, { secret: 's', now }), 'pay_123');
  assert.equal(readToken(t, { secret: 'other', now }), null);
  assert.equal(readToken(t.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A')), { secret: 's', now }), null);
  assert.equal(readToken(t, { secret: 's', now: now + 31 * 24 * HOUR }), null);
  assert.equal(readToken('junk', { secret: 's', now }), null);
});

test('working hours skip nights and weekends', () => {
  // Fri Dec 18 2026 4 PM ET -> Mon Dec 21 10 AM ET = 2h Friday + 1h Monday
  const fri4pm = Date.parse('2026-12-18T21:00:00Z');
  const mon10am = Date.parse('2026-12-21T15:00:00Z');
  assert.equal(workingMsBetween(fri4pm, mon10am, BH, ET), 3 * HOUR);
  // Sat to Sun: nothing
  assert.equal(workingMsBetween(Date.parse('2026-12-19T15:00:00Z'), Date.parse('2026-12-20T20:00:00Z'), BH, ET), 0);
});

test('end of next business day', () => {
  // Payment Friday evening -> next business day is Monday, ends 6 PM ET (23:00Z)
  assert.equal(new Date(endOfNextBusinessDay(Date.parse('2026-12-18T23:30:00Z'), BH, ET)).toISOString(), '2026-12-21T23:00:00.000Z');
  // Tuesday morning -> Wednesday 6 PM ET
  assert.equal(new Date(endOfNextBusinessDay(Date.parse('2026-12-15T14:00:00Z'), BH, ET)).toISOString(), '2026-12-16T23:00:00.000Z');
});

test('GHL contact links on any domain', () => {
  assert.equal(contactIdFromUrl('https://app.gohighlevel.com/v2/location/TFjAchoN7yuxbz4BUdqd/contacts/detail/AbC123xyz456DEF7890?tab=x'), 'AbC123xyz456DEF7890');
  assert.equal(contactIdFromUrl('https://crm.catalyst.surf/v2/location/L/contacts/detail/QWERTYUIOP12345'), 'QWERTYUIOP12345');
  assert.equal(contactIdFromUrl('jane@example.com'), null);
});

test('custom field values in any of GHL’s shapes', () => {
  const rec = { customFields: [{ id: 'a', fieldValueString: 'x' }, { id: 'b', fieldValue: 'y' }, { id: 'c', fieldValueNumber: 5 }, { id: 'd', fieldValueString: '' }] };
  assert.deepEqual(['a', 'b', 'c', 'd', 'z', null].map((id) => fieldValue(rec, id)), ['x', 'y', 5, null, null, null]);
});

test('slack client without a token only fails when it is called', async () => {
  const { slackClient } = await import('../lib/slack.js');
  const slack = slackClient({ token: '', fetchImpl: () => { throw new Error('no fetch'); } });
  await assert.rejects(slack.post('C1', 'hi'), /Missing env SLACK_BOT_TOKEN/);
});
