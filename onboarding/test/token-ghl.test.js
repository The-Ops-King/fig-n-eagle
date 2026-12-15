import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeToken, readToken } from '../lib/token.js';
import { contactIdFromUrl, fieldValue } from '../lib/ghl.js';

const HOUR = 3_600_000;

test('form tokens round-trip, and fail when forged or expired', () => {
  const now = Date.parse('2026-12-15T12:00:00Z');
  const t = makeToken('pay_123', { secret: 's', now });
  assert.equal(readToken(t, { secret: 's', now }), 'pay_123');
  assert.equal(readToken(t, { secret: 'other', now }), null);
  assert.equal(readToken(t.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A')), { secret: 's', now }), null);
  assert.equal(readToken(t, { secret: 's', now: now + 31 * 24 * HOUR }), null);
  assert.equal(readToken('junk', { secret: 's', now }), null);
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
