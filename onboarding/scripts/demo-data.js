// Fake clients, deals and Whop payments for the local preview (scripts/preview.js). Sample plans only:
// the real presets per program come from David and go in config/<client>.json.
import { normalizePayment } from '../lib/whop.js';
import { processPayment } from '../lib/service.js';
import { testConfig, fakeGhl, fakeSlack, memoryStore, paymentEvent } from '../test/fakes.js';

export async function demoDeps({ baseUrl, now = Date.now() } = {}) {
  const cfg = testConfig({
    programs: [
      { key: 'live', name: 'Mentor Family LIVE', whopProductIds: ['prod_live'], presets: [
        { rows: [{ count: 1, amount: 7000 }] },
        { rows: [{ count: 2, amount: 3500, interval: 'month' }] },
        { rows: [{ count: 3, amount: 2300, interval: 'month' }] },
        { rows: [{ count: 4, amount: 1500, interval: 'month' }] },
      ] },
      { key: 'capability', name: 'Capability Series', whopProductIds: ['prod_cap'], presets: [{ rows: [{ count: 1, amount: 997 }] }] },
    ],
    paymentTypes: ['PIF', 'Klarna', 'Split-It', 'Clarity', '2- Pay', '3-Pay', '4-Pay $997', '$997 Deposit'],
    intervals: ['week', '2 weeks', 'month', '2 months'],
    payment: { financing: ['Klarna', 'Split-It', 'Clarity'], deposit: { amount: 997, paymentType: '$997 Deposit' }, paymentTypeByCount: { 1: 'PIF', 2: '2- Pay', 3: '3-Pay' } },
  });
  const ghl = fakeGhl({ users: [
    { id: 'vince', name: 'Vince Snyder', email: 'vince@fe.test' }, { id: 'kasia', name: 'Kasia', email: 'kasia@fe.test' },
    { id: 'rosaline', name: 'Rosaline', email: 'rosaline@fe.test' }, { id: 'christos', name: 'Christos', email: 'christos@fe.test' }] });
  ghl.s.contacts[0].customFields = [{ id: 'p_first', fieldValueString: 'John' }, { id: 'p_last', fieldValueString: 'Doe' },
    { id: 'p_email', fieldValueString: 'john.doe@example.com' }, { id: 'p_phone', fieldValueString: '+1 555 0142' }];
  ghl.s.deals[0].assignedTo = 'christos'; // the handoff already moved it; the closer still comes from the call
  ghl.s.contacts.push({ id: 'c2', firstName: 'Mark', lastName: 'Ruiz', email: 'mark@ruiz.com', phone: '+1 555 0100' });
  ghl.s.deals.push({ id: 'd2', name: 'Mark Ruiz', contactId: 'c2', pipelineId: 'sales', status: 'open', assignedTo: 'kasia', customFields: [] });
  ghl.s.contacts.push({ id: 'c3', firstName: 'Priya', lastName: 'Shah', email: 'priya@shah.com' });
  ghl.s.deals.push({ id: 'd3', name: 'Priya Shah', contactId: 'c3', pipelineId: 'sales', status: 'open', assignedTo: 'rosaline', customFields: [] });
  ghl.s.appointments = [
    { contactId: 'c1', assignedUserId: 'vince', startTime: '2026-12-12T18:00:00Z', appointmentStatus: 'showed', calendarId: 'cal' },
    { contactId: 'c1', assignedUserId: 'christos', startTime: '2026-12-14T18:00:00Z', appointmentStatus: 'confirmed', calendarId: 'cal' },
    { contactId: 'c2', assignedUserId: 'kasia', startTime: '2026-12-11T18:00:00Z', appointmentStatus: 'showed', calendarId: 'cal' },
    { contactId: 'c3', assignedUserId: 'rosaline', startTime: '2026-12-13T18:00:00Z', appointmentStatus: 'showed', calendarId: 'cal' },
  ];
  const deps = { cfg, ghl, slack: fakeSlack({ 'vince@fe.test': 'U1', 'kasia@fe.test': 'U2', 'rosaline@fe.test': 'U3' }), store: memoryStore(), baseUrl, secret: 'preview', now: () => now };
  const events = [
    paymentEvent({ id: 'pay_1', paid_at: '2026-12-15T14:00:00Z', line_items: [{ product_id: 'prod_live', product_title: 'Mentor Family LIVE' }] }),
    paymentEvent({ id: 'pay_2', paid_at: '2026-12-15T11:30:00Z', customer_email: 'priya@shah.com', user: { name: 'Priya Shah' }, total: { amount: '1000.00', currency: 'usd' } }),
    paymentEvent({ id: 'pay_3', paid_at: '2026-12-14T20:10:00Z', customer_email: 'mark@ruiz.com', user: { name: 'Mark Ruiz' }, total: { amount: '1500.00', currency: 'usd' } }),
    paymentEvent({ id: 'pay_4', paid_at: '2026-12-14T16:45:00Z', customer_email: 'sam@unknown.com', user: { name: 'Sam Okafor' }, total: { amount: '7000.00', currency: 'usd' } }),
  ];
  for (const ev of events) {
    await deps.store.insertPayment(normalizePayment(ev), JSON.stringify(ev));
    await processPayment(deps, ev.data.id);
  }
  return deps;
}
