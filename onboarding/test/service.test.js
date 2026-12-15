import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizePayment } from '../lib/whop.js';
import { processPayment, submitForm, formState, searchClients, runCron, FormError } from '../lib/service.js';
import { readToken } from '../lib/token.js';
import { testConfig, fakeGhl, fakeSlack, memoryStore, paymentEvent } from './fakes.js';

const NOW = Date.parse('2026-12-15T14:05:00Z'); // Tue 9:05 AM ET
function setup({ ghl = fakeGhl(), slack = fakeSlack(), cfg = testConfig(), now = NOW } = {}) {
  const store = memoryStore();
  let t = now;
  const deps = { cfg, ghl, slack, store, baseUrl: 'https://app.test', secret: 'sec', now: () => t };
  const receive = async (event = paymentEvent()) => {
    const body = JSON.stringify(event);
    await store.insertPayment(normalizePayment(event), body);
    return processPayment(deps, event.data.id);
  };
  return { deps, store, ghl, slack, receive, setNow: (x) => { t = x; } };
}

const goodBody = (over = {}) => ({
  contactId: 'c1', dealId: 'd1', closerId: 'vince', programKey: 'live', paymentType: '2- Pay', total: '7000',
  rows: [{ count: 2, amount: '3500', interval: 'month' }], partnerFirstName: 'John', partnerLastName: 'Doe', partnerEmail: 'John@Example.com', ...over,
});

test('first payment of a program DMs the deal owner a signed form link', async () => {
  const { receive, slack, store } = setup();
  const r = await receive();
  assert.equal(r.sent, true);
  assert.equal(slack.sent.length, 1);
  assert.equal(slack.sent[0].to, 'U_VINCE');
  const url = slack.sent[0].blocks[1].elements[0].url;
  assert.equal(readToken(new URL(url).searchParams.get('t'), { secret: 'sec', now: NOW }), 'pay_1');
  const row = await store.get('pay_1');
  assert.equal(row.status, 'sent');
  assert.equal(row.deal_id, 'd1');
  assert.equal(row.closer_user_id, 'vince');
});

test('renewals and other products are ignored without messages', async () => {
  const a = setup();
  await a.receive(paymentEvent({ billing_reason: 'subscription_cycle' }));
  assert.equal((await a.store.get('pay_1')).status, 'ignored');
  const b = setup();
  await b.receive(paymentEvent({ product_id: 'prod_cheap' }));
  assert.equal((await b.store.get('pay_1')).status, 'ignored');
  assert.equal(a.slack.sent.length + b.slack.sent.length, 0);
});

test('closer = owner of the last closer appointment before the payment; deal owner only as fallback', async () => {
  const appt = (assignedUserId, startTime, appointmentStatus = 'showed', calendarId = 'cal_a') => ({ contactId: 'c1', assignedUserId, startTime, appointmentStatus, calendarId });
  // Handoff already moved the deal to Christos; Vince took the last real call.
  const ghl = fakeGhl({ appointments: [
    appt('kasia', '2026-12-01T15:00:00Z'),
    appt('vince', '2026-12-10T15:00:00Z'),
    appt('kasia', '2026-12-12T15:00:00Z', 'cancelled'),
    appt('christos', '2026-12-14T15:00:00Z'),
    appt('kasia', '2026-12-30T15:00:00Z'),
  ] });
  ghl.s.deals[0].assignedTo = 'christos';
  const { receive, slack } = setup({ ghl });
  await receive();
  assert.equal(slack.sent[0].to, 'U_VINCE');

  // Only closer calendars count when they are configured.
  const ghl2 = fakeGhl({ appointments: [appt('vince', '2026-12-10T15:00:00Z', 'showed', 'cal_other')] });
  ghl2.s.deals[0].assignedTo = 'christos';
  const two = setup({ ghl: ghl2, cfg: testConfig({ ghl: { ...testConfig().ghl, closerCalendarIds: ['cal_a'] } }) });
  await two.receive();
  assert.equal(two.slack.sent[0].to, 'C_EXC');
  assert.match(two.slack.sent[0].text, /No closer found/);

  // No appointments: the deal owner, if they are a closer.
  const three = setup();
  await three.receive();
  assert.equal(three.slack.sent[0].to, 'U_VINCE');
});

test('no contact match goes to the exceptions channel with a working link', async () => {
  const { receive, slack, store } = setup();
  await receive(paymentEvent({ customer_email: 'someone@else.com' }));
  assert.equal(slack.sent[0].to, 'C_EXC');
  assert.match(slack.sent[0].text, /No GHL contact with the email someone@else.com/);
  assert.equal((await store.get('pay_1')).status, 'sent');
});

test('two live deals is ambiguous: channel, not a guess', async () => {
  const ghl = fakeGhl();
  ghl.s.deals.push({ id: 'd2', name: 'Jane 2', contactId: 'c1', pipelineId: 'sales', status: 'won', assignedTo: 'kasia', customFields: [] });
  const { receive, slack, store } = setup({ ghl });
  await receive();
  assert.equal(slack.sent[0].to, 'C_EXC');
  assert.equal((await store.get('pay_1')).deal_id, null);
});

test('a second first-payment on the same deal does not send a second form', async () => {
  const { receive, slack, store } = setup();
  await receive();
  await receive(paymentEvent({ id: 'pay_2' }));
  assert.equal(slack.sent.length, 1);
  assert.equal((await store.get('pay_2')).status, 'duplicate');
});

test('failures are stored as errors and the cron retries them', async () => {
  const ghl = fakeGhl();
  let fail = true;
  const real = ghl.contactByEmail;
  ghl.contactByEmail = async (e) => { if (fail) throw new Error('GHL down'); return real(e); };
  const { receive, store, deps, slack } = setup({ ghl });
  await receive();
  assert.equal((await store.get('pay_1')).status, 'error');
  fail = false;
  await runCron(deps);
  assert.equal((await store.get('pay_1')).status, 'sent');
  assert.equal(slack.sent.length, 1);
});

test('submit writes the deal and moves it to Won Pending Contract without touching the owner', async () => {
  const { receive, deps, ghl, store } = setup();
  await receive();
  const res = await submitForm(deps, 'pay_1', goodBody());
  assert.equal(res.ok, true);
  const [, id, body] = ghl.calls.find((c) => c[0] === 'updateOpportunity' && c[2].pipelineStageId);
  assert.equal(id, 'd1');
  assert.equal(body.pipelineStageId, 'wpc');
  assert.equal(body.monetaryValue, 7000);
  assert.equal(body.customFields.f_terms, 'Total investment of $7,000, paid as 2 payments of $3,500 (every month). First payment of $3,500 received on December 15, 2026.');
  assert.equal(body.assignedTo, undefined);
  const contactUpd = ghl.calls.find((c) => c[0] === 'updateContact');
  assert.deepEqual(contactUpd[2].customFields, { p_first: 'John', p_last: 'Doe', p_email: 'john@example.com' });
  assert.equal(body.customFields.f_cash, 3500);
  assert.equal((await store.get('pay_1')).status, 'submitted');
  await assert.rejects(submitForm(deps, 'pay_1', goodBody()), (e) => e instanceof FormError && e.status === 409);

});

test('submit rejects bad input with every reason at once', async () => {
  const { receive, deps, ghl } = setup();
  await receive();
  await assert.rejects(submitForm(deps, 'pay_1', goodBody({ total: '7500', partnerEmail: 'nope', paymentType: 'Bitcoin' })), (e) => {
    assert.ok(e.errors.some((x) => /payment type/.test(x)));
    assert.ok(e.errors.some((x) => /second parent's email/.test(x)));
    assert.ok(e.errors.some((x) => /add up to \$7,000/.test(x)));
    return true;
  });
  assert.equal(ghl.calls.filter((c) => c[2]?.pipelineStageId).length, 0);
  // A deal that belongs to someone else is refused.
  ghl.s.deals.push({ id: 'dx', contactId: 'other', pipelineId: 'sales', status: 'open', customFields: [] });
  await assert.rejects(submitForm(deps, 'pay_1', goodBody({ dealId: 'dx' })), /isn't this client's deal/);
});

test('no second parent is allowed when ticked', async () => {
  const { receive, deps, ghl } = setup();
  await receive();
  await submitForm(deps, 'pay_1', goodBody({ noPartner: true, partnerFirstName: '', partnerEmail: '' }));
  assert.equal(ghl.calls.find((c) => c[0] === 'updateContact'), undefined);
});

test('form state prefills client, deal, closer and program', async () => {
  const { receive, deps } = setup();
  await receive();
  const s = await formState(deps, 'pay_1');
  assert.equal(s.contact.name, 'Jane Doe');
  assert.equal(s.dealId, 'd1');
  assert.equal(s.closerId, 'vince');
  assert.equal(s.programKey, 'live');
  assert.deepEqual(s.options.closers.map((c) => c.id), ['kasia', 'vince']);
  assert.equal(s.partner.firstName, null);
  deps.ghl.s.contacts[0].customFields = [{ id: 'p_first', fieldValueString: 'John' }, { id: 'p_email', fieldValueString: 'john@x.com' }];
  const s2 = await formState(deps, 'pay_1');
  assert.deepEqual([s2.partner.firstName, s2.partner.email], ['John', 'john@x.com']);
});

test('client search by GHL link, email or name', async () => {
  const { deps } = setup();
  assert.equal((await searchClients(deps, 'https://app.gohighlevel.com/v2/location/loc/contacts/detail/c1abcdefghij'))[0], undefined);
  deps.ghl.s.contacts.push({ id: 'ABCDEFGHIJKL', firstName: 'Ann', email: 'ann@x.com' });
  assert.equal((await searchClients(deps, 'https://app.gohighlevel.com/v2/location/loc/contacts/detail/ABCDEFGHIJKL'))[0].name, 'Ann');
  assert.equal((await searchClients(deps, 'jane@example.com'))[0].id, 'c1');
  assert.equal((await searchClients(deps, 'jane'))[0].id, 'c1');
  assert.deepEqual(await searchClients(deps, 'j'), []);
});

test('one nudge after 3 working hours, then one escalation to David, then silence', async () => {
  const { receive, deps, slack, setNow } = setup();
  await receive(); // Tue 9:05 AM ET
  slack.sent.length = 0;
  setNow(Date.parse('2026-12-15T16:00:00Z')); // 11 AM: 2h in
  await runCron(deps);
  assert.equal(slack.sent.length, 0);
  setNow(Date.parse('2026-12-15T17:10:00Z')); // 12:10 PM: 3h in
  await runCron(deps);
  assert.equal(slack.sent.length, 1);
  assert.equal(slack.sent[0].to, 'U_VINCE');
  setNow(Date.parse('2026-12-16T22:00:00Z')); // Wed 5 PM: not yet end of next business day
  await runCron(deps);
  assert.equal(slack.sent.length, 1);
  setNow(Date.parse('2026-12-16T23:05:00Z')); // Wed 6:05 PM
  await runCron(deps);
  assert.equal(slack.sent.length, 2);
  assert.equal(slack.sent[1].to, 'U_DAVID');
  setNow(Date.parse('2026-12-20T23:05:00Z'));
  await runCron(deps);
  assert.equal(slack.sent.length, 2);
});
