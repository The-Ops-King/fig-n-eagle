// In-memory stand-ins for GHL, Slack and the database.
import { validate } from '../lib/config.js';

export function testConfig(over = {}) {
  const cfg = {
    client: 'test', displayName: 'Test', timezone: 'America/New_York',
    businessHours: { days: [1, 2, 3, 4, 5], start: 9, end: 18 }, nudge: { afterWorkingHours: 3 },
    ghl: {
      locationId: 'loc', tokenEnv: 'X', appBaseUrl: 'https://app.gohighlevel.com', salesPipelineId: 'sales',
      stages: { wonPendingContract: 'wpc', won: 'won' }, notClosers: ['christos'],
      fields: { paymentType: 'f_ptype', cashCollected: 'f_cash', program: 'f_prog', paymentTerms: 'f_terms',
        paymentPlan: 'f_plan', totalInvestment: 'f_total', formLink: 'f_link' },
      contactFields: { partnerFirstName: 'p_first', partnerLastName: 'p_last', partnerEmail: 'p_email', partnerPhone: 'p_phone' },
    },
    whop: { webhookSecretEnv: 'W', firstPaymentReasons: ['subscription_create', 'one_time'] },
    programs: [{ key: 'live', name: 'Mentor Family LIVE', whopProductIds: ['prod_live'], presets: [{ rows: [{ count: 1, amount: 7000 }] }, { rows: [{ count: 2, amount: 3500, interval: 'month' }] }] }],
    paymentTypes: ['PIF', '2- Pay', '3-Pay', 'Klarna', '$997 Deposit'], intervals: ['week', '2 weeks', 'month'],
    payment: { financing: ['Klarna'], deposit: { amount: 997, paymentType: '$997 Deposit' }, paymentTypeByCount: { 1: 'PIF', 2: '2- Pay', 3: '3-Pay' } },
    slack: { exceptionsChannelId: 'C_EXC', manager: { name: 'David', slackUserId: 'U_DAVID' }, slackUserIds: {} },
    ...over,
  };
  validate(cfg);
  return cfg;
}

export function fakeGhl(seed = {}) {
  const s = {
    users: [{ id: 'vince', name: 'Vince', email: 'vince@fe.com' }, { id: 'kasia', name: 'Kasia', email: 'kasia@fe.com' }, { id: 'christos', name: 'Christos', email: 'c@fe.com' }],
    contacts: [{ id: 'c1', firstName: 'Jane', lastName: 'Doe', email: 'jane@example.com' }],
    deals: [{ id: 'd1', name: 'Jane Doe', contactId: 'c1', pipelineId: 'sales', status: 'open', assignedTo: 'vince', customFields: [] }],
    appointments: [],
    ...seed,
  };
  const calls = [];
  return {
    s, calls,
    async users() { return s.users; },
    async contactAppointments(id) { return s.appointments.filter((a) => a.contactId === id); },
    async contactByEmail(email) { return s.contacts.find((c) => c.email === email) || null; },
    async contact(id) { return s.contacts.find((c) => c.id === id) || null; },
    async searchContacts(q) { return s.contacts.filter((c) => `${c.firstName} ${c.lastName} ${c.email}`.toLowerCase().includes(q.toLowerCase())); },
    async salesDeals(contactId) { return s.deals.filter((d) => d.contactId === contactId && d.pipelineId === 'sales' && ['open', 'won'].includes(d.status)); },
    async opportunity(id) { return s.deals.find((d) => d.id === id) || null; },
    async updateOpportunity(id, body) {
      calls.push(['updateOpportunity', id, body]);
      const d = s.deals.find((x) => x.id === id);
      for (const [fid, value] of Object.entries(body.customFields || {})) {
        d.customFields = d.customFields.filter((f) => f.id !== fid).concat({ id: fid, fieldValueString: value });
      }
      if (body.pipelineStageId) d.pipelineStageId = body.pipelineStageId;
      return {};
    },
    async updateContact(id, body) { calls.push(['updateContact', id, body]); },
    async addNote(contactId, body) { calls.push(['addNote', contactId, body]); },
    contactUrl: (id) => `https://app/contacts/detail/${id}`,
  };
}

export function fakeSlack(emails = { 'vince@fe.com': 'U_VINCE' }) {
  const sent = [];
  return {
    sent,
    async dm(user, text, blocks) { sent.push({ to: user, text, blocks }); },
    async post(channel, text, blocks) { sent.push({ to: channel, text, blocks }); },
    async userIdByEmail(email) { return emails[email] || null; },
  };
}

export function memoryStore() {
  const rows = new Map();
  return {
    rows,
    async insertPayment(p, raw) {
      if (rows.has(p.id)) return false;
      rows.set(p.id, { id: p.id, raw, status: 'received', attempts: 0, email: p.email, name: p.name, amount_cents: p.amountCents, paid_at: p.paidAt, received_at: new Date().toISOString() });
      return true;
    },
    async get(id) { return rows.get(id) ? { ...rows.get(id) } : null; },
    async update(id, patch) { Object.assign(rows.get(id), patch); },
    async formForDeal(dealId, exceptId) { return [...rows.values()].find((r) => r.deal_id === dealId && r.id !== exceptId && ['sent', 'submitted'].includes(r.status)) || null; },
    async recent(since) { return [...rows.values()].filter((r) => ['received', 'error', 'sent', 'submitted'].includes(r.status) && (r.paid_at || r.received_at) >= since); },
    async openForms() { return [...rows.values()].filter((r) => r.status === 'sent'); },
    async retryable(max) { return [...rows.values()].filter((r) => ['received', 'error'].includes(r.status) && r.attempts < max); },
  };
}

export function paymentEvent(over = {}) {
  return { id: 'msg_1', type: 'payment.succeeded', data: {
    id: 'pay_1', billing_reason: 'one_time', product_id: 'prod_live', total: { amount: '3500.00', currency: 'usd' },
    customer_email: 'jane@example.com', user: { name: 'Jane Doe' }, paid_at: '2026-12-15T14:00:00Z', ...over,
  } };
}
