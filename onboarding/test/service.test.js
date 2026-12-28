import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizePayment } from '../lib/whop.js';
import { processPayment, submitForm, formState, homeState, searchClients, runCron, refreshClosers, clientDetails, closerScope, FormError } from '../lib/service.js';
import { testConfig, fakeGhl, memoryStore, paymentEvent } from './fakes.js';

const NOW = Date.parse('2026-12-15T14:05:00Z'); // Tue 9:05 AM ET
function setup({ ghl = fakeGhl(), cfg = testConfig(), now = NOW } = {}) {
  const store = memoryStore();
  let t = now;
  const deps = { cfg, ghl, store, secret: 'sec', now: () => t };
  const receive = async (event = paymentEvent()) => {
    const body = JSON.stringify(event);
    await store.insertPayment(normalizePayment(event), body);
    return processPayment(deps, event.data.id);
  };
  return { deps, store, ghl, receive, setNow: (x) => { t = x; } };
}

// Closer calendars as GHL lists them: one in the closer group, one matched by name, one that isn't a closer calendar.
const CALENDARS = [
  { id: 'cal_a', name: 'Family Clarity Call Vince', groupId: 'g_closers', teamMembers: [{ userId: 'vince' }] },
  { id: 'cal_b', name: 'Family Strategy Call (Kasia)', groupId: null, teamMembers: [{ userId: 'kasia' }] },
  { id: 'cal_other', name: 'Mentor Family Welcome Call', groupId: null, teamMembers: [{ userId: 'christos' }, { userId: 'vince' }] },
];
const CLOSER_CFG = testConfig({ ghl: { ...testConfig().ghl, closerCalendars: { groupIds: ['g_closers'], names: ['family strategy call'] }, postSaleCalendars: [{ id: 'cal_other' }] } });

const goodBody = (over = {}) => ({
  contactId: 'c1', dealId: 'd1', closerId: 'vince', programKey: 'live', optionKey: 'split:2', total: '7000', partnerFirstName: 'John', partnerLastName: 'Doe', partnerEmail: 'John@Example.com', ...over,
});

test('first payment of a program becomes an open form matched to client, deal and closer', async () => {
  const { receive, store, ghl } = setup();
  const r = await receive();
  assert.equal(r.open, true);
  assert.equal(r.reason, null);
  const row = await store.get('pay_1');
  assert.equal(row.status, 'open');
  assert.equal(row.deal_id, 'd1');
  assert.equal(row.closer_user_id, 'vince');
  assert.equal(ghl.calls.length, 0); // nothing written to GHL until the form is submitted
});

test('renewals and other products are ignored', async () => {
  const a = setup();
  await a.receive(paymentEvent({ billing_reason: 'subscription_cycle' }));
  assert.equal((await a.store.get('pay_1')).status, 'ignored');
  const b = setup();
  await b.receive(paymentEvent({ product_id: 'prod_cheap' }));
  assert.equal((await b.store.get('pay_1')).status, 'ignored');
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
  const { receive, store } = setup({ ghl });
  await receive();
  assert.equal((await store.get('pay_1')).closer_user_id, 'vince');

  // A closer's call on a calendar used after the sale never counts.
  const ghl2 = fakeGhl({ appointments: [appt('vince', '2026-12-10T15:00:00Z', 'showed', 'cal_other')], calendars: CALENDARS });
  ghl2.s.deals[0].assignedTo = 'christos';
  const two = setup({ ghl: ghl2, cfg: CLOSER_CFG });
  await two.receive();
  const row2 = await two.store.get('pay_1');
  assert.equal(row2.closer_user_id, null);
  assert.match(row2.reason, /No closer found/);

  // No appointments: the deal owner, if they are a closer.
  const three = setup();
  await three.receive();
  assert.equal((await three.store.get('pay_1')).closer_user_id, 'vince');
});

// The Brian Bailey case (Dec 23): a setter's call on the setter calendar, whose name looks like a closer
// calendar, then the closer's real call on a personal calendar.
const SETTER_CFG = testConfig({ ghl: { ...testConfig().ghl, postSaleCalendars: [{ id: 'cal_welcome' }],
  closerCalendars: { groupIds: ['g_closers'], names: ['family clarity call'], except: [{ id: 'cal_c' }] } } });
function setterGhl(appointments, owner = 'christos') {
  const ghl = fakeGhl({
    users: [...fakeGhl().s.users, { id: 'adam', name: 'Adam' }],
    calendars: [
      { id: 'cal_a', name: 'Family Clarity Call (A)', teamMembers: [{ userId: 'vince' }, { userId: 'kasia' }] },
      { id: 'cal_c', name: 'Family Clarity Call (C)', teamMembers: [{ userId: 'adam' }] },
      { id: 'cal_personal', name: "Kasia's Personal Calendar", teamMembers: [{ userId: 'kasia' }] },
      { id: 'cal_welcome', name: 'Welcome Call', teamMembers: [{ userId: 'vince' }] },
    ],
    appointments: appointments.map(([assignedUserId, calendarId, startTime, appointmentStatus = 'confirmed']) => ({ contactId: 'c1', assignedUserId, calendarId, startTime, appointmentStatus })),
  });
  ghl.s.deals[0].assignedTo = owner;
  return ghl;
}
const SETTER_CALL = ['adam', 'cal_c', '2026-12-13T15:00:00Z'];

test('a setter calendar makes nobody a closer; a closer call on a personal calendar counts', async () => {
  const { receive, store, deps } = setup({ cfg: SETTER_CFG, ghl: setterGhl([SETTER_CALL, ['kasia', 'cal_personal', '2026-12-14T15:00:00Z']]) });
  await receive();
  assert.equal((await store.get('pay_1')).closer_user_id, 'kasia');
  assert.deepEqual((await closerScope(deps)).closers.map((u) => u.id), ['vince', 'kasia']);
  const f = await formState(deps, 'pay_1');
  assert.equal(f.closerId, 'kasia');
  assert.deepEqual(f.options.closers.map((c) => c.id), ['kasia', 'vince']);
  assert.equal((await clientDetails(deps, 'c1')).closerId, 'kasia');
});

test('setter calls, no-shows, cancelled, deleted and after-sale calls give no closer', async () => {
  const ghl = setterGhl([SETTER_CALL, ['kasia', 'cal_a', '2026-12-14T15:00:00Z', 'noshow'], ['kasia', 'cal_personal', '2026-12-14T16:00:00Z', 'cancelled'],
    ['vince', 'cal_welcome', '2026-12-14T17:00:00Z'], ['vince', 'cal_a', '2026-12-14T18:00:00Z']], 'adam');
  ghl.s.appointments.at(-1).deleted = true;
  const { receive, store } = setup({ cfg: SETTER_CFG, ghl });
  await receive();
  const row = await store.get('pay_1');
  assert.equal(row.status, 'open');
  assert.equal(row.closer_user_id, null);
  assert.match(row.reason, /No closer found/);
});

test('waiting forms get the closer picked again; submitted ones and GHL trouble change nothing', async () => {
  const ghl = setterGhl([SETTER_CALL, ['kasia', 'cal_personal', '2026-12-14T15:00:00Z']]);
  const { receive, store, deps } = setup({ cfg: SETTER_CFG, ghl });
  await receive();
  const wrong = { closer_user_id: 'adam' };

  await store.update('pay_1', wrong);
  assert.equal((await formState(deps, 'pay_1')).closerId, 'kasia'); // right on the form before the hourly run
  const real = { appts: ghl.contactAppointments, cals: ghl.calendars };
  ghl.contactAppointments = async () => { throw new Error('GHL down'); };
  assert.equal(await refreshClosers(deps), 0);
  ghl.contactAppointments = real.appts;
  ghl.calendars = async () => { throw new Error('GHL down'); };
  assert.equal(await refreshClosers(deps), 0);
  ghl.calendars = real.cals;
  assert.equal((await runCron(deps)).closers, 1);
  assert.equal((await store.get('pay_1')).closer_user_id, 'kasia');
  assert.equal(await refreshClosers(deps), 0);

  // No closer call left: a stored setter goes, a stored closer (from the deal owner, since moved) stays.
  ghl.s.appointments = [];
  assert.equal(await refreshClosers(deps), 0);
  await store.update('pay_1', wrong);
  assert.equal(await refreshClosers(deps), 1);
  let row = await store.get('pay_1');
  assert.equal(row.closer_user_id, null);
  assert.match(row.reason, /No closer found/);
  ghl.s.appointments = [{ contactId: 'c1', assignedUserId: 'vince', calendarId: 'cal_a', startTime: '2026-12-14T15:00:00Z', appointmentStatus: 'showed' }];
  assert.equal(await refreshClosers(deps), 1);
  row = await store.get('pay_1');
  assert.equal(row.closer_user_id, 'vince');
  assert.equal(row.reason, null);

  await store.update('pay_1', { status: 'submitted', submission: '{}', ...wrong });
  assert.equal(await refreshClosers(deps), 0);
  assert.equal((await formState(deps, 'pay_1')).closerId, 'adam');
});

test('no contact match stays open in the list with the reason', async () => {
  const { receive, store } = setup();
  await receive(paymentEvent({ customer_email: 'someone@else.com' }));
  const row = await store.get('pay_1');
  assert.equal(row.status, 'open');
  assert.match(row.reason, /No GHL contact with the email someone@else.com/);
});

test('two live deals is ambiguous: no guess', async () => {
  const ghl = fakeGhl();
  ghl.s.deals.push({ id: 'd2', name: 'Jane 2', contactId: 'c1', pipelineId: 'sales', status: 'won', assignedTo: 'kasia', customFields: [] });
  const { receive, store } = setup({ ghl });
  await receive();
  assert.equal((await store.get('pay_1')).deal_id, null);
});

test('a second first-payment on the same deal does not open a second form', async () => {
  const { receive, store } = setup();
  await receive();
  await receive(paymentEvent({ id: 'pay_2' }));
  assert.equal((await store.get('pay_2')).status, 'duplicate');
});

test('failures are stored as errors and the cron retries them', async () => {
  const ghl = fakeGhl();
  let fail = true;
  const real = ghl.contactByEmail;
  ghl.contactByEmail = async (e) => { if (fail) throw new Error('GHL down'); return real(e); };
  const { receive, store, deps } = setup({ ghl });
  await receive();
  assert.equal((await store.get('pay_1')).status, 'error');
  fail = false;
  await runCron(deps);
  assert.equal((await store.get('pay_1')).status, 'open');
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
  assert.equal(body.customFields.f_terms, 'Total investment of $7,000, paid as a payment plan: 2 payments of $3,500 every month, the first paid on December 15, 2026.');
  assert.equal(body.customFields.f_ptype, '2- Pay');
  assert.deepEqual(Object.keys(body.customFields).sort(), ['f_cash', 'f_ptype', 'f_terms']);
  // The program tag goes on before the stage change that starts the agreement workflow.
  const names = ghl.calls.map((c) => c[0]);
  assert.deepEqual(ghl.calls.find((c) => c[0] === 'removeTags')[2], ['program-capability']);
  assert.deepEqual(ghl.calls.find((c) => c[0] === 'addTags')[2], ['program-live']);
  assert.ok(names.indexOf('addTags') < names.indexOf('updateOpportunity'));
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
  await assert.rejects(submitForm(deps, 'pay_1', goodBody({ optionKey: 'custom', rows: [{ amount: '3500' }, { count: 2, amount: '', interval: 'fortnight' }], partnerEmail: 'nope', closerId: '' })), (e) => {
    assert.ok(e.errors.some((x) => /Row 2: amount/.test(x)));
    assert.ok(e.errors.some((x) => /Row 2: pick how often/.test(x)));
    assert.ok(e.errors.some((x) => /second parent's email doesn't look right/.test(x)));
    assert.ok(e.errors.some((x) => /Pick the closer/.test(x)));
    return true;
  });
  assert.equal(ghl.calls.filter((c) => c[2]?.pipelineStageId).length, 0);
  // A deal that belongs to someone else is refused.
  ghl.s.deals.push({ id: 'dx', contactId: 'other', pipelineId: 'sales', status: 'open', customFields: [] });
  await assert.rejects(submitForm(deps, 'pay_1', goodBody({ dealId: 'dx' })), /isn't this client's deal/);
});

test('second parent is optional', async () => {
  const { receive, deps, ghl } = setup();
  await receive();
  await submitForm(deps, 'pay_1', goodBody({ partnerFirstName: '', partnerLastName: '', partnerEmail: '' }));
  assert.equal(ghl.calls.find((c) => c[0] === 'updateContact'), undefined);
});

test('form state prefills client, deal, closer and program', async () => {
  const { receive, deps } = setup();
  await receive();
  const s = await formState(deps, 'pay_1');
  assert.equal(s.contact.name, 'Jane Doe');
  assert.equal(s.dealId, 'd1');
  assert.equal(s.closerId, 'vince');
  assert.equal(s.payment.product, 'Mentor Family LIVE'); // no title from Whop: named from the product id
  assert.equal((await formState(deps, 'pay_1')).programKey, 'live');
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

test('custom plan and financing write the right terms and payment type', async () => {
  const a = setup();
  await a.receive(paymentEvent({ total: { amount: '1000.00', currency: 'usd' } }));
  await submitForm(a.deps, 'pay_1', goodBody({ optionKey: 'custom', total: '6000', rows: [{ amount: '1000' }, { count: 2, amount: '2000', interval: 'month' }, { count: 1, amount: '1000', interval: 'month' }] }));
  const body = a.ghl.calls.find((c) => c[2]?.pipelineStageId)[2];
  assert.equal(body.customFields.f_terms, 'Total investment of $6,000, paid as a payment plan: $1,000 paid on December 15, 2026, then 2 payments of $2,000 every month, then 1 payment of $1,000 a month later.');
  assert.equal(body.customFields.f_ptype, undefined); // 4 payments: no matching GHL option, left as is
  assert.equal(body.monetaryValue, 6000);

  const b = setup();
  await b.receive();
  await submitForm(b.deps, 'pay_1', goodBody({ optionKey: 'financing:Klarna', total: '7000' }));
  const fb = b.ghl.calls.find((c) => c[2]?.pipelineStageId)[2];
  assert.equal(fb.customFields.f_terms, 'Total investment of $7,000, paid in full through Klarna financing.');
  assert.equal(fb.customFields.f_ptype, 'Klarna');
});

test('a form with no payment on file records one and submits', async () => {
  const { deps, ghl, store } = setup();
  await assert.rejects(submitForm(deps, 'new', goodBody({ paidDate: '' })), /date the payment was collected/);
  assert.equal(store.rows.size, 0);
  const res = await submitForm(deps, 'new', goodBody({ optionKey: 'full', total: '7000', paidDate: '2026-12-14' }));
  assert.match(res.paymentId, /^manual_/);
  const row = await store.get(res.paymentId);
  assert.equal(row.status, 'submitted');
  assert.equal(row.amount_cents, 700000);
  assert.equal(ghl.calls.find((c) => c[2]?.pipelineStageId)[2].customFields.f_terms, 'Total investment of $7,000, paid in full on December 14, 2026.');
  // The deal now has a submitted form; a second one is refused.
  await assert.rejects(submitForm(deps, 'new', goodBody({ optionKey: 'full', total: '7000', paidDate: '2026-12-14' })), /already submitted for this deal/);

  // A client whose Whop payment is still waiting is sent back to it.
  const two = setup();
  await two.receive();
  await assert.rejects(submitForm(two.deps, 'new', goodBody({ optionKey: 'full', total: '7000', paidDate: '2026-12-14' })), /payment waiting in the list/);
});

test('payment list shows open first payments newest first, and recent submissions', async () => {
  const { deps, receive } = setup();
  await receive(paymentEvent({ id: 'pay_old', paid_at: '2026-12-10T14:00:00Z', customer_email: 'x@y.com' }));
  await receive(paymentEvent({ id: 'pay_new', paid_at: '2026-12-15T14:00:00Z' }));
  await receive(paymentEvent({ id: 'pay_renew', billing_reason: 'subscription_cycle' }));
  await submitForm(deps, 'pay_new', goodBody());
  const h = await homeState(deps);
  assert.deepEqual(h.open.map((x) => x.id), ['pay_old']);
  assert.deepEqual(h.done.map((x) => x.id), ['pay_new']);
});

test('no payment on file: the program starts blank so the closer picks it', async () => {
  const { deps } = setup();
  const s = await (await import('../lib/service.js')).newFormState(deps);
  assert.equal(s.programKey, null);
  assert.equal(s.payment, null);
});

test('closers come from the GHL closer calendars; the matched closer is listed even if they left', async () => {
  const ghl = fakeGhl({ calendars: CALENDARS });
  ghl.s.users.push({ id: 'design', name: 'Design Team' }, { id: 'riley', name: 'Riley' });
  const { receive, deps } = setup({ ghl, cfg: CLOSER_CFG });
  await receive();
  const s = await formState(deps, 'pay_1');
  assert.deepEqual(s.options.closers.map((c) => c.id), ['kasia', 'vince']);
  // Riley closed (on a closer calendar at the time) but is no longer on one: still selectable.
  ghl.s.appointments.push({ contactId: 'c1', assignedUserId: 'riley', startTime: '2026-12-14T15:00:00Z', appointmentStatus: 'showed', calendarId: 'cal_a' });
  const { receive: r2, deps: d2 } = setup({ ghl, cfg: CLOSER_CFG });
  await r2();
  const s2 = await formState(d2, 'pay_1');
  assert.equal(s2.closerId, 'riley');
  assert.deepEqual(s2.options.closers.map((c) => c.id), ['kasia', 'riley', 'vince']);
  // No closer calendars configured or found: everyone but notClosers.
  const plain = setup();
  await plain.receive();
  assert.deepEqual((await formState(plain.deps, 'pay_1')).options.closers.map((c) => c.id), ['kasia', 'vince']);
});

test('the program comes from the Whop product name when no product id is configured', async () => {
  const { receive, store } = setup();
  await receive(paymentEvent({ product_id: 'prod_new', line_items: [{ product_id: 'prod_new', product_title: 'Mentor Family LIVE - 3 Pay' }] }));
  const row = await store.get('pay_1');
  assert.equal(row.status, 'open');
  assert.equal(row.program_key, 'live');
  const other = setup();
  await other.receive(paymentEvent({ product_id: 'prod_kit', line_items: [{ product_id: 'prod_kit', product_title: 'Launch Kit' }] }));
  assert.match((await other.store.get('pay_1')).reason, /Not a program product \(Launch Kit, prod_kit\)/);
});

test('a checkout-only program needs a closer call before the payment to get a form', async () => {
  const cap = (over) => paymentEvent({ product_id: 'prod_c', line_items: [{ product_id: 'prod_c', product_title: 'Capability Series' }], ...over });
  // Bought at checkout: no closer call, so no form, even though the deal owner is a closer.
  const a = setup();
  await a.receive(cap());
  const ra = await a.store.get('pay_1');
  assert.equal(ra.status, 'ignored');
  assert.match(ra.reason, /Bought at checkout/);
  // Sold on a call: listed.
  const b = setup({ ghl: fakeGhl({ appointments: [{ contactId: 'c1', assignedUserId: 'kasia', startTime: '2026-12-14T15:00:00Z', appointmentStatus: 'showed', calendarId: 'cal_b' }] }) });
  await b.receive(cap());
  const rb = await b.store.get('pay_1');
  assert.equal(rb.status, 'open');
  assert.equal(rb.closer_user_id, 'kasia');
});

test('a payment after the deal was already won is a later payment, not a new sale', async () => {
  // Won (status) in October, paid again in December: a balance or installment paid as a new checkout.
  const won = setup({ ghl: fakeGhl({ deals: [{ id: 'd1', contactId: 'c1', pipelineId: 'sales', status: 'won', lastStatusChangeAt: '2026-10-15T18:51:00Z', customFields: [] }] }) });
  assert.equal((await won.receive()).ignored, true);
  const row = await won.store.get('pay_1');
  assert.equal(row.status, 'ignored');
  assert.match(row.reason, /Later payment: the deal was already won on 2026-10-15/);

  // Moved to the Won stage by hand six days before (status left open): same thing.
  const stage = setup({ ghl: fakeGhl({ deals: [{ id: 'd1', contactId: 'c1', pipelineId: 'sales', status: 'open', pipelineStageId: 'won', lastStageChangeAt: '2026-12-09T18:42:00Z', customFields: [] }] }) });
  assert.equal((await stage.receive()).ignored, true);

  // Marked Won on the call a few hours before the client paid: still the first payment.
  const sameDay = setup({ ghl: fakeGhl({ deals: [{ id: 'd1', contactId: 'c1', pipelineId: 'sales', status: 'open', pipelineStageId: 'won', lastStageChangeAt: '2026-12-15T10:00:00Z', assignedTo: 'vince', customFields: [] }] }) });
  assert.equal((await sameDay.receive()).open, true);

  // Won on the other program (its tag is on the contact from that form): buying this one is a new sale.
  const cross = setup({ ghl: fakeGhl({
    contacts: [{ id: 'c1', firstName: 'Jane', lastName: 'Doe', email: 'jane@example.com', tags: ['program-capability'] }],
    deals: [{ id: 'd1', contactId: 'c1', pipelineId: 'sales', status: 'won', lastStatusChangeAt: '2026-10-15T18:51:00Z', assignedTo: 'vince', customFields: [] }] }) });
  assert.equal((await cross.receive()).open, true);
});

test('launch wipe: payments from before launchedAt never get a form and waiting ones are closed', async () => {
  const cfg = testConfig({ launchedAt: '2026-12-15T15:00:00Z' });
  const { deps, store, receive } = setup({ cfg });
  // Waiting from before launch (received while launchedAt wasn't set yet).
  store.rows.set('old', { id: 'old', status: 'open', paid_at: '2026-12-14T15:00:00Z', received_at: '2026-12-14T15:00:00Z', raw: JSON.stringify(paymentEvent({ id: 'old' })), attempts: 0 });
  // Hidden from the list right away, before the cron runs.
  assert.deepEqual((await homeState(deps)).open.map((r) => r.id), []);
  // A pre-launch payment that arrives now (GHL sweep, late Whop delivery) is closed, not opened.
  assert.equal((await receive(paymentEvent({ id: 'pay_1', paid_at: '2026-12-15T14:00:00Z' }))).closed, true);
  // The cron closes the waiting one for good, and the closed rows don't block a new form for the client.
  assert.equal((await runCron({ ...deps, slack: { async post() {} } })).closed, 1);
  assert.equal((await store.get('old')).status, 'closed');
  const fresh = await receive(paymentEvent({ id: 'pay_2', paid_at: '2026-12-15T16:00:00Z' }));
  assert.equal(fresh.open, true);
});
