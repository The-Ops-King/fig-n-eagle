import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizePayment } from '../lib/whop.js';
import { ghlEvent, checkoutProgram, ingestContact, sweepGhlPayments } from '../lib/ghlpay.js';
import { processPayment } from '../lib/service.js';
import { testConfig, fakeGhl, memoryStore, paymentEvent } from './fakes.js';

const NOW = Date.parse('2026-12-21T18:00:00Z');
const cfg = testConfig({ ghl: { ...testConfig().ghl, checkouts: [{ path: '/cap-checkout-c', program: 'cap' }, { path: '/mentorfamilydeposit', program: 'live' }] } });
const tx = (id, over = {}) => ({ _id: id, status: 'succeeded', liveMode: true, amount: 997, currency: 'usd', contactId: 'c1', contactEmail: 'jane@example.com',
  contactName: 'Jane Doe', createdAt: '2026-12-21T17:00:00Z', entitySourceName: 'Mentor Family LIVE Page', entitySourceMeta: { pageUrl: '/mentorfamilydeposit' }, ...over });

function setup(transactions) {
  const ghl = fakeGhl({ transactions });
  const store = memoryStore();
  return { ghl, store, deps: { cfg, ghl, store, secret: 's', now: () => NOW } };
}

test('checkout page decides the program; self-serve pages are not a program', () => {
  assert.equal(checkoutProgram(cfg, '/cap-checkout-c')?.key, 'cap');
  assert.equal(checkoutProgram(cfg, 'https://learn.figandeagle.com/cap-checkout-c?x=1')?.key, 'cap');
  assert.equal(checkoutProgram(cfg, '/checkout-page-2599'), null);
  assert.equal(checkoutProgram(cfg, null), null);
});

test('a GHL MF LIVE deposit becomes an open form for the contact GHL names', async () => {
  const { deps, store } = setup([tx('t1')]);
  assert.equal(await ingestContact(deps, 'c1'), 1);
  const row = await store.get('ghl_t1');
  assert.equal(row.status, 'open');
  assert.equal(row.program_key, 'live');
  assert.equal(row.contact_id, 'c1');
  assert.equal(row.amount_cents, 99700);
  assert.equal(await ingestContact(deps, 'c1'), 0); // already stored
});

test('closer Capability checkout gets a form even with no closer call; self-serve Capability never does', async () => {
  const closer = setup([tx('t1', { entitySourceName: 'Capability Course Offer - Catalyst', entitySourceMeta: { pageUrl: '/cap-checkout-c' } })]);
  await ingestContact(closer.deps, 'c1');
  assert.equal((await closer.store.get('ghl_t1')).status, 'open');
  const self = setup([tx('t2', { entitySourceName: 'Capability Course Offer ', entitySourceMeta: { pageUrl: '/checkout-page-2599' } })]);
  await ingestContact(self.deps, 'c1');
  const row = await self.store.get('ghl_t2');
  assert.equal(row.status, 'ignored');
  assert.match(row.reason, /not a closer checkout/);
});

test('later charges of a GHL subscription are renewals; old payments are not picked up', async () => {
  const first = tx('a', { amount: 297, subscriptionId: 'sub1', createdAt: '2026-11-21T17:00:00Z' });
  const second = tx('b', { amount: 297, subscriptionId: 'sub1' });
  assert.equal(ghlEvent(cfg, second, [first, second]).data.billing_reason, 'subscription_cycle');
  assert.equal(ghlEvent(cfg, first, [first, second]).data.billing_reason, 'one_time');
  const { deps, store } = setup([first, second]);
  assert.equal(await ingestContact(deps, 'c1'), 1);
  assert.equal((await store.get('ghl_b')).status, 'ignored');
  assert.equal(await store.get('ghl_a'), null);
});

test('deposit in GHL then balance in Whop share one form', async () => {
  const { deps, store } = setup([tx('t1')]);
  await ingestContact(deps, 'c1');
  const e = paymentEvent();
  await store.insertPayment(normalizePayment(e), JSON.stringify(e));
  await processPayment(deps, e.data.id);
  const whop = await store.get(e.data.id);
  assert.equal(whop.status, 'duplicate');
  assert.match(whop.reason, /already has a Mentor Family LIVE form \(payment ghl_t1\)/);
});

test('the hourly sweep picks up closer-checkout payments a ping missed', async () => {
  const { deps, store } = setup([tx('t1'), tx('t9', { contactId: 'c9', entitySourceMeta: { pageUrl: '/checkout-page-2599' } })]);
  assert.equal(await sweepGhlPayments(deps), 1);
  assert.equal((await store.get('ghl_t1')).status, 'open');
  assert.equal(await store.get('ghl_t9'), null);
});
