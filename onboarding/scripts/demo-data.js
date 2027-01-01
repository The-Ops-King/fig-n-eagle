// Fake clients, deals, closer calendars and Whop payments for the local preview (scripts/preview.js).
import { normalizePayment } from '../lib/whop.js';
import { processPayment, submitForm } from '../lib/service.js';
import { testConfig, fakeGhl, memoryStore, paymentEvent } from '../test/fakes.js';

export async function demoDeps({ now = Date.now() } = {}) {
  const base = testConfig();
  const cfg = testConfig({
    ghl: { ...base.ghl, closerCalendars: { groupIds: ['g_closers'], names: [] } },
    programs: [
      { key: 'live', name: 'Mentor Family LIVE', tag: 'program-live', holdDeposits: true, signedTag: 'agreement-signed-live', spouse: { tag: 'spouse: mentor family live', alreadyTags: ['spouse: mentor family live'], from: '2026-12-01T00:00:00Z' }, match: ['mentor family live'], whopProductIds: [] },
      { key: 'capability', name: 'Capability Series', tag: 'program-capability', signedTag: 'agreement-signed-capability', spouse: { tag: 'spouse: capability series', alreadyTags: ['spouse: capability series'], from: '2026-12-01T00:00:00Z' }, match: ['capability'], requiresCloser: true, whopProductIds: [] },
    ],
    paymentTypes: ['PIF', 'Klarna', 'Split-It', 'Clarity', '2- Pay', '3-Pay', '4-Pay $997', '$997 Deposit'],
    intervals: ['week', '2 weeks', 'month', '2 months'],
    payment: { financing: ['Klarna', 'Split-It', 'Clarity'], planCounts: [2, 3, 4], planInterval: 'month', deposit: { amount: 997, otherAmounts: [300], paymentType: '$997 Deposit' }, paymentTypeByCount: { 1: 'PIF', 2: '2- Pay', 3: '3-Pay' } },
  });
  const ghl = fakeGhl({ users: [
    { id: 'vince', name: 'Vince Snyder', email: 'vince@fe.test' }, { id: 'kasia', name: 'Kasia', email: 'kasia@fe.test' },
    { id: 'rosaline', name: 'Rosaline', email: 'rosaline@fe.test' }, { id: 'christos', name: 'Christos', email: 'christos@fe.test' },
    { id: 'design', name: 'Design Team', email: 'design@fe.test' }] });
  ghl.s.calendars = ['vince', 'kasia', 'rosaline'].map((u) => ({ id: 'cal', name: `Family Clarity Call ${u}`, groupId: 'g_closers', teamMembers: [{ userId: u }] }));
  ghl.s.contacts[0].customFields = [{ id: 'p_first', fieldValueString: 'John' }, { id: 'p_last', fieldValueString: 'Doe' },
    { id: 'p_email', fieldValueString: 'john.doe@example.com' }, { id: 'p_phone', fieldValueString: '+1 555 0142' }];
  ghl.s.deals[0].assignedTo = 'christos'; // the handoff already moved it; the closer still comes from the call
  ghl.s.deals[0].monetaryValue = 7000;
  ghl.s.contacts.push({ id: 'c2', firstName: 'Mark', lastName: 'Ruiz', email: 'mark@ruiz.com', phone: '+1 555 0100' });
  ghl.s.deals.push({ id: 'd2', name: 'Mark Ruiz', contactId: 'c2', pipelineId: 'sales', status: 'open', assignedTo: 'kasia', monetaryValue: 7000, customFields: [] });
  ghl.s.contacts.push({ id: 'c3', firstName: 'Priya', lastName: 'Shah', email: 'priya@shah.com' });
  ghl.s.deals.push({ id: 'd3', name: 'Priya Shah', contactId: 'c3', pipelineId: 'sales', status: 'open', assignedTo: 'rosaline', customFields: [] });
  ghl.s.appointments = [
    { contactId: 'c1', assignedUserId: 'vince', startTime: '2026-12-12T18:00:00Z', appointmentStatus: 'showed', calendarId: 'cal' },
    { contactId: 'c1', assignedUserId: 'christos', startTime: '2026-12-14T18:00:00Z', appointmentStatus: 'confirmed', calendarId: 'cal' },
    { contactId: 'c2', assignedUserId: 'kasia', startTime: '2026-12-11T18:00:00Z', appointmentStatus: 'showed', calendarId: 'cal' },
    { contactId: 'c3', assignedUserId: 'rosaline', startTime: '2026-12-13T18:00:00Z', appointmentStatus: 'showed', calendarId: 'cal' },
  ];
  // Three deposits: one with no form yet (Priya), one recorded and waiting, one whose balance came in.
  for (const [id, first, last, closer] of [['c5', 'Dana', 'Cole', 'vince'], ['c6', 'Rae', 'Lund', 'kasia']]) {
    ghl.s.contacts.push({ id, firstName: first, lastName: last, email: `${first.toLowerCase()}@example.com` });
    ghl.s.deals.push({ id: `d${id}`, name: `${first} ${last}`, contactId: id, pipelineId: 'sales', status: 'open', assignedTo: closer, monetaryValue: 997, customFields: [] });
    ghl.s.appointments.push({ contactId: id, assignedUserId: closer, startTime: '2026-12-13T18:00:00Z', appointmentStatus: 'showed', calendarId: 'cal' });
  }
  const deps = { cfg, ghl, store: memoryStore(), secret: 'preview', now: () => now };
  const events = [
    paymentEvent({ id: 'pay_1', paid_at: '2026-12-15T14:00:00Z', line_items: [{ product_id: 'prod_live', product_title: 'Mentor Family LIVE' }] }),
    paymentEvent({ id: 'pay_2', paid_at: '2026-12-15T11:30:00Z', customer_email: 'priya@shah.com', user: { name: 'Priya Shah' }, total: { amount: '997.00', currency: 'usd' }, line_items: [{ product_id: 'prod_d', product_title: 'Mentor Family LIVE - Deposit' }] }),
    paymentEvent({ id: 'pay_3', paid_at: '2026-12-14T20:10:00Z', customer_email: 'mark@ruiz.com', user: { name: 'Mark Ruiz' }, total: { amount: '2333.33', currency: 'usd' }, line_items: [{ product_id: 'prod_3', product_title: 'Mentor Family LIVE 3 Pay' }] }),
    paymentEvent({ id: 'pay_4', paid_at: '2026-12-14T16:45:00Z', customer_email: 'sam@unknown.com', user: { name: 'Sam Okafor' }, total: { amount: '7000.00', currency: 'usd' } }),
  ];
  const live = (id, name, amount, paid_at) => paymentEvent({ id, paid_at, customer_email: `${name.split(' ')[0].toLowerCase()}@example.com`, user: { name }, total: { amount, currency: 'usd' }, line_items: [{ product_title: 'Mentor Family LIVE' }] });
  const receive = async (ev) => {
    await deps.store.insertPayment(normalizePayment(ev), JSON.stringify(ev));
    await processPayment(deps, ev.data.id);
  };
  for (const ev of events) await receive(ev);
  for (const [n, name, closer] of [['5', 'Dana Cole', 'vince'], ['6', 'Rae Lund', 'kasia']]) {
    await receive(live(`pay_${n}`, name, '997.00', '2026-12-13T19:00:00Z'));
    await submitForm(deps, `pay_${n}`, { contactId: `c${n}`, dealId: `dc${n}`, closerId: closer, programKey: 'live', optionKey: 'deposit', total: '4997' });
  }
  await receive(live('pay_7', 'Rae Lund', '4000.00', '2026-12-14T19:00:00Z'));
  return deps;
}
