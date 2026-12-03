import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { verifySlackSignature } from '../lib/slack.js';

const secret = 'shh';
const sign = (ts, body) => 'v0=' + createHmac('sha256', secret).update(`v0:${ts}:${body}`).digest('hex');

test('accepts a valid signature', () => {
  const ts = '1700000000';
  assert.ok(verifySlackSignature({ rawBody: 'a=1', timestamp: ts, signature: sign(ts, 'a=1'), secret, now: 1700000000_000 }));
});

test('rejects tampered body, wrong secret, and old timestamps', () => {
  const ts = '1700000000';
  assert.ok(!verifySlackSignature({ rawBody: 'a=2', timestamp: ts, signature: sign(ts, 'a=1'), secret, now: 1700000000_000 }));
  assert.ok(!verifySlackSignature({ rawBody: 'a=1', timestamp: ts, signature: sign(ts, 'a=1'), secret: 'nope', now: 1700000000_000 }));
  assert.ok(!verifySlackSignature({ rawBody: 'a=1', timestamp: ts, signature: sign(ts, 'a=1'), secret, now: 1700000000_000 + 10 * 60_000 }));
});

test('read methods are form-encoded, write methods JSON', async () => {
  const { slackClient } = await import('../lib/slack.js');
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, init }); return { status: 200, json: async () => ({ ok: true, user: { profile: { email: 'A@x.com' } }, channel: { id: 'D1' } }) }; };
  const c = slackClient({ token: 't', fetchImpl });
  assert.equal(await c.emailByUserId('U1'), 'a@x.com');
  assert.equal(calls[0].init.headers['Content-Type'], 'application/x-www-form-urlencoded');
  assert.equal(calls[0].init.body, 'user=U1');
  await c.post('C1', 'hi');
  assert.match(calls[1].init.headers['Content-Type'], /application\/json/);
});
