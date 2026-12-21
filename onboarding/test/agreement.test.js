import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizePayment } from '../lib/whop.js';
import { processPayment, submitForm, runCron } from '../lib/service.js';
import { testConfig, fakeGhl, memoryStore, paymentEvent } from './fakes.js';

const URL = 'https://services.leadconnectorhq.com/hooks/x/webhook-trigger/y';
const base = testConfig();
const cfg = testConfig({ ghl: { ...base.ghl, contactFields: { ...base.ghl.contactFields, paymentTerms: 'c_terms', contractValue: 'c_value' } } });
const body = { contactId: 'c1', dealId: 'd1', closerId: 'vince', programKey: 'live', optionKey: 'split:2', total: '7000' };

function setup({ fail = 0, url = URL, config = cfg } = {}) {
  const store = memoryStore();
  const ghl = fakeGhl();
  const calls = [];
  const fetch = async (u, init) => {
    calls.push({ url: u, body: JSON.parse(init.body), ghlCallsBefore: ghl.calls.map((c) => c[0]) });
    return { ok: fail-- <= 0, status: fail >= 0 ? 500 : 200 };
  };
  const deps = { cfg: config, ghl, store, secret: 's', now: () => Date.parse('2026-12-15T14:05:00Z'), fetch, agreementWebhookUrl: url };
  const receive = async () => {
    const e = paymentEvent();
    await store.insertPayment(normalizePayment(e), JSON.stringify(e));
    await processPayment(deps, e.data.id);
  };
  return { deps, store, ghl, calls, receive };
}

test('submit writes terms and contract value to the contact, then calls the agreement webhook', async () => {
  const { deps, store, ghl, calls, receive } = setup();
  await receive();
  const res = await submitForm(deps, 'pay_1', body);
  assert.equal(res.agreement, 'sent');
  const upd = ghl.calls.find((c) => c[0] === 'updateContact');
  assert.equal(upd[2].customFields.c_value, 7000);
  assert.match(upd[2].customFields.c_terms, /^Total investment of \$7,000/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, URL);
  assert.deepEqual({ ...calls[0].body, payment_terms: undefined }, { contact_id: 'c1', deal_id: 'd1', payment_id: 'pay_1', email: 'jane@example.com',
    program: 'live', program_tag: 'program-live', contract_value: 7000, payment_terms: undefined });
  // Everything the agreement reads is in GHL before the workflow starts.
  for (const step of ['updateContact', 'updateOpportunity', 'addTags']) assert.ok(calls[0].ghlCallsBefore.includes(step), step);
  assert.ok((await store.get('pay_1')).agreement_requested_at);
});

test('a failed webhook call keeps the submission and the cron retries it once', async () => {
  const { deps, store, calls, receive } = setup({ fail: 1 });
  await receive();
  const res = await submitForm(deps, 'pay_1', body);
  assert.equal(res.ok, true);
  assert.equal(res.agreement, 'error');
  const row = await store.get('pay_1');
  assert.equal(row.status, 'submitted');
  assert.match(row.agreement_error, /HTTP 500/);
  assert.equal((await runCron(deps)).agreements, 1);
  assert.equal((await runCron(deps)).agreements, 0);
  assert.equal(calls.length, 2);
});

test('nothing is called until the webhook URL and both contact fields are set', async () => {
  for (const s of [setup({ url: null }), setup({ config: testConfig() })]) {
    await s.receive();
    assert.equal((await submitForm(s.deps, 'pay_1', body)).agreement, 'off');
    assert.equal(s.calls.length, 0);
  }
});
