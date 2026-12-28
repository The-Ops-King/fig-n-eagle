import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { verifyWhopSignature, normalizePayment, isFirstPayment, programFor } from '../lib/whop.js';
import { loadConfig, paymentSettings } from '../lib/config.js';
import { paymentOptions, guessOptionKey, startingRows } from '../lib/terms.js';

const secret = 'ws_test_secret';
const signed = (id, ts, body) => 'v1,' + createHmac('sha256', Buffer.from(secret, 'utf8')).update(`${id}.${ts}.${body}`).digest('base64');

test('valid Standard Webhooks signature passes, tampering fails', () => {
  const now = 1_797_000_000_000;
  const ts = String(now / 1000);
  const body = '{"type":"payment.succeeded"}';
  const sig = signed('msg_1', ts, body);
  assert.equal(verifyWhopSignature({ rawBody: body, id: 'msg_1', timestamp: ts, signature: sig, secret, now }), true);
  assert.equal(verifyWhopSignature({ rawBody: body + ' ', id: 'msg_1', timestamp: ts, signature: sig, secret, now }), false);
  assert.equal(verifyWhopSignature({ rawBody: body, id: 'msg_2', timestamp: ts, signature: sig, secret, now }), false);
  // Several signatures (key rotation): any one matching is enough.
  assert.equal(verifyWhopSignature({ rawBody: body, id: 'msg_1', timestamp: ts, signature: `v1,AAAA ${sig}`, secret, now }), true);
});

test('old timestamps are rejected (replay)', () => {
  const now = 1_797_000_000_000;
  const ts = String(now / 1000 - 600);
  const body = '{}';
  assert.equal(verifyWhopSignature({ rawBody: body, id: 'm', timestamp: ts, signature: signed('m', ts, body), secret, now }), false);
});

test('normalizes the 2026 payment shape', () => {
  const p = normalizePayment({ id: 'msg_x', type: 'payment.succeeded', data: {
    id: 'pay_1', billing_reason: 'one_time', product_id: 'prod_live',
    total: { amount: '3500.00', currency: 'usd' }, customer_email: ' Jane@Example.com ',
    user: { id: 'user_1', name: 'Jane Doe' }, membership_id: 'mem_1', paid_at: '2026-12-15T14:00:00Z',
    line_items: [{ product_id: 'prod_live', product_title: 'Mentor Family LIVE' }], metadata: { spouse_name: 'John' },
  } });
  assert.deepEqual(
    { id: p.id, reason: p.billingReason, products: p.productIds, cents: p.amountCents, email: p.email, name: p.name, title: p.productTitle, paidAt: p.paidAt },
    { id: 'pay_1', reason: 'one_time', products: ['prod_live'], cents: 350000, email: 'jane@example.com', name: 'Jane Doe', title: 'Mentor Family LIVE', paidAt: '2026-12-15T14:00:00.000Z' });
  assert.equal(p.metadata.spouse_name, 'John');
});

test('normalizes older numeric amounts and unix timestamps', () => {
  const p = normalizePayment({ data: { id: 'pay_2', final_amount: 997, created_at: 1797300000 } });
  assert.equal(p.amountCents, 99700);
  assert.equal(p.paidAt, new Date(1797300000 * 1000).toISOString());
});

test('first-payment and program filters', () => {
  const cfg = { programs: [{ key: 'live', whopProductIds: ['prod_live'] }, { key: 'cap', whopProductIds: ['prod_cap'] }] };
  assert.equal(isFirstPayment({ billingReason: 'subscription_cycle' }, ['subscription_create', 'one_time']), false);
  assert.equal(isFirstPayment({ billingReason: 'one_time' }, ['subscription_create', 'one_time']), true);
  assert.equal(programFor(cfg, { productIds: ['prod_cap'] }).key, 'cap');
  assert.equal(programFor(cfg, { productIds: ['prod_other'] }), null);
});

test('program by Whop product name: case and spacing ignored, configured ids win', () => {
  const cfg = { programs: [{ key: 'live', whopProductIds: [], match: ['mentor family live', 'mf live'] }, { key: 'cap', whopProductIds: ['prod_cap'], match: ['capability'] }] };
  const named = (...titles) => ({ productIds: ['prod_x'], productTitles: titles });
  assert.equal(programFor(cfg, named('Mentor  Family LIVE (3 Pay)')).key, 'live');
  assert.equal(programFor(cfg, named('MF Live Upgrade')).key, 'live');
  assert.equal(programFor(cfg, named('Capability Series')).key, 'cap');
  assert.equal(programFor(cfg, named('4 Forces Launch Kit')), null);
  assert.equal(programFor(cfg, { productIds: ['prod_cap'], productTitles: ['Mentor Family LIVE'] }).key, 'cap');
  const p = normalizePayment({ data: { id: 'pay_3', line_items: [{ product_id: 'prod_x', product_title: 'Mentor Family LIVE', label: 'Mentor Family LIVE - Deposit' }] } });
  assert.deepEqual(p.productTitles, ['Mentor Family LIVE', 'Mentor Family LIVE - Deposit']);
});

test('F&E config: the $300 "Deposit for MFL" link is a Mentor Family LIVE payment, custom plan with $300 up front', () => {
  const cfg = loadConfig('fig-n-eagle');
  const p = normalizePayment({ data: { id: 'pay_4', billing_reason: 'one_time', total: 300, product: { id: 'prod_tDnnhO4ssH2wZ', title: 'Deposit for MFL' } } });
  assert.equal(programFor(cfg, p).key, 'live');
  assert.equal(programFor(cfg, { ...p, productIds: ['prod_other'] }), null);
  const options = paymentOptions(paymentSettings(cfg));
  assert.equal(guessOptionKey(options, { totalCents: null, paidCents: p.amountCents }), null); // nothing suggested until the closer enters the total
  const key = guessOptionKey(options, { totalCents: 600000, paidCents: p.amountCents });
  assert.equal(key, 'custom');
  assert.deepEqual(startingRows(options.find((o) => o.key === key), 600000, p.amountCents).map((r) => r.amountCents), [30000, 570000]);
});
