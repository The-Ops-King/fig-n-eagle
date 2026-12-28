import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizePayment } from '../lib/whop.js';
import { ghlEvent, checkoutProgram, ingestContact, sweepGhlPayments, pingContact, PING_WAITS_MS, PING_BUDGET_MS } from '../lib/ghlpay.js';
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

// A fake clock: sleep moves time on instead of waiting.
function fakeClock() {
  let t = 0;
  return { clock: () => t, sleep: async (ms) => { t += ms; }, advance: (ms) => { t += ms; } };
}

test('a ping schedule fits inside the 60 s function limit', () => {
  assert.ok(Math.max(...PING_WAITS_MS) <= PING_BUDGET_MS);
  assert.ok(PING_BUDGET_MS <= 45_000, 'leaves at least 15 s to handle the payment');
});

test('a ping picks up a payment that shows up in GHL a little late', async () => {
  const { deps, ghl, store } = setup([]);
  const c = fakeClock();
  let looks = 0;
  const real = ghl.transactions.bind(ghl);
  ghl.transactions = async (q) => { looks++; if (looks === 2) ghl.s.transactions = [tx('t1')]; return real(q); };
  assert.equal(await pingContact(deps, 'c1', { clock: c.clock, sleep: c.sleep }), 1);
  assert.equal((await store.get('ghl_t1')).status, 'open');
});

test('a ping with nothing new stops within the time limit', async () => {
  const { deps, ghl } = setup([tx('f1', { status: 'failed' })]);
  const c = fakeClock();
  let looks = 0;
  const real = ghl.transactions.bind(ghl);
  ghl.transactions = async (q) => { looks++; c.advance(2_000); return real(q); };
  assert.equal(await pingContact(deps, 'c1', { clock: c.clock, sleep: c.sleep }), 0);
  assert.equal(looks, PING_WAITS_MS.length);
  assert.ok(c.clock() < 60_000);
});

test('a ping skips a look that would run past the budget (slow GHL)', async () => {
  const { deps, ghl } = setup([]);
  const c = fakeClock();
  let looks = 0;
  const real = ghl.transactions.bind(ghl);
  ghl.transactions = async (q) => { looks++; c.advance(20_000); return real(q); };
  assert.equal(await pingContact(deps, 'c1', { clock: c.clock, sleep: c.sleep }), 0);
  assert.equal(looks, 2); // 0-20 s and 20-40 s; a third would end at 60 s
  assert.ok(c.clock() <= PING_BUDGET_MS);
});

test('a closer payment that shows up after the ping gave up is picked up by the hourly sweep', async () => {
  const { deps, ghl, store } = setup([]);
  const c = fakeClock();
  assert.equal(await pingContact(deps, 'c1', { clock: c.clock, sleep: c.sleep }), 0);
  ghl.s.transactions = [tx('late')];
  assert.equal(await sweepGhlPayments(deps), 1);
  assert.equal((await store.get('ghl_late')).status, 'open');
});
