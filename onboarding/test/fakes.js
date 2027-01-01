// In-memory stand-ins for GHL and the database.
import { validate } from '../lib/config.js';
import { GhlError } from '../lib/ghl.js';

export function testConfig(over = {}) {
  const cfg = {
    client: 'test', displayName: 'Test', timezone: 'America/New_York',
    ghl: {
      locationId: 'loc', tokenEnv: 'X', appBaseUrl: 'https://app.gohighlevel.com', salesPipelineId: 'sales',
      stages: { wonPendingContract: 'wpc', won: 'won' }, notClosers: ['christos'],
      fields: { paymentType: 'f_ptype', cashCollected: 'f_cash', paymentTerms: 'f_terms' },
      contactFields: { partnerFirstName: 'p_first', partnerLastName: 'p_last', partnerEmail: 'p_email', partnerPhone: 'p_phone' },
    },
    whop: { webhookSecretEnv: 'W', firstPaymentReasons: ['subscription_create', 'one_time'] },
    programs: [{ key: 'live', name: 'Mentor Family LIVE', tag: 'program-live', match: ['mentor family live'], whopProductIds: ['prod_live'] },
      { key: 'cap', name: 'Capability Series', tag: 'program-capability', match: ['capability'], requiresCloser: true, whopProductIds: [] }],
    paymentTypes: ['PIF', '2- Pay', '3-Pay', 'Klarna', '$997 Deposit'], intervals: ['week', '2 weeks', 'month'],
    payment: { financing: ['Klarna'], planCounts: [2, 3, 4], planInterval: 'month', deposit: { amount: 997, paymentType: '$997 Deposit' }, paymentTypeByCount: { 1: 'PIF', 2: '2- Pay', 3: '3-Pay' } },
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
    calendars: [],
    ...seed,
  };
  const calls = [];
  return {
    s, calls,
    async users() { return s.users; },
    async calendars() { return s.calendars; },
    async contactAppointments(id) { return s.appointments.filter((a) => a.contactId === id); },
    async contactByEmail(email) { return s.contacts.find((c) => c.email === email) || null; },
    async contactByPhone(number) { return s.contacts.find((c) => c.phone === number) || null; },
    // Like GHL with duplicates off: refuses an email or phone that is on another contact, extra ones included.
    async createContact(fields) {
      calls.push(['createContact', null, fields]);
      const taken = (c) => (fields.email && [c.email, ...(c.additionalEmails || []).map((x) => x.email)].includes(fields.email))
        || (fields.phone && [c.phone, ...(c.additionalPhones || []).map((x) => x.phone)].includes(fields.phone));
      if (s.contacts.some(taken)) throw new GhlError(400, { message: 'This location does not allow duplicated contacts.' }, '/contacts/');
      const contact = { id: `new_${s.contacts.length}`, tags: [], ...fields };
      s.contacts.push(contact);
      return contact;
    },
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
    async transactions({ contactId = null } = {}) { return (s.transactions || []).filter((t) => !contactId || t.contactId === contactId); },
    async addTags(id, tags) {
      calls.push(['addTags', id, tags]);
      const c = s.contacts.find((x) => x.id === id);
      if (c) c.tags = [...new Set([...(c.tags || []), ...tags])];
    },
    async removeTags(id, tags) {
      calls.push(['removeTags', id, tags]);
      const c = s.contacts.find((x) => x.id === id);
      if (c?.tags) c.tags = c.tags.filter((t) => !tags.includes(t));
    },
    async addNote(contactId, body) { calls.push(['addNote', contactId, body]); },
    contactUrl: (id) => `https://app/contacts/detail/${id}`,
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
    async paymentForMembership(membershipId, userId) {
      const body = (r) => (typeof r.raw === 'string' ? JSON.parse(r.raw) : r.raw)?.data || {};
      const all = [...rows.values()].filter((r) => !r.id.startsWith('ghl_')).sort((a, b) => String(b.paid_at || '').localeCompare(String(a.paid_at || '')));
      return all.find((r) => membershipId && (body(r).membership?.id === membershipId || body(r).membership_id === membershipId))
        || all.find((r) => userId && (body(r).user?.id === userId || body(r).user_id === userId)) || null;
    },
    async update(id, patch) { Object.assign(rows.get(id), patch); },
    async attachBalance(id, balance) {
      const r = rows.get(id);
      if (!['deposit', 'open', 'error'].includes(r.status)) return false;
      Object.assign(r, { balance, status: 'open' });
      return true;
    },
    async reopenDeposits(ids, keys, cents) {
      const hit = ids.map((i) => rows.get(i)).filter((r) => r?.status === 'submitted' && keys.includes(r.program_key) && !r.spouse_contact_id && r.submission?.totalCents === cents);
      for (const r of hit) Object.assign(r, { status: 'deposit', agreement_requested_at: null, agreement_error: null, spouse_status: null, spouse_reason: null });
      return hit.length;
    },
    async unattachedBalances(keys, cents) {
      const all = [...rows.values()];
      return all.filter((f) => keys.includes(f.program_key) && !f.balance && (f.status === 'deposit' || (['open', 'error'].includes(f.status) && cents.includes(f.amount_cents))))
        .map((f) => ({ form_id: f.id, payment_id: all.filter((b) => b.id !== f.id && b.contact_id === f.contact_id && b.program_key === f.program_key && ['duplicate', 'ignored'].includes(b.status)
          && !cents.includes(b.amount_cents) && b.paid_at > f.paid_at).sort((a, b) => a.paid_at.localeCompare(b.paid_at))[0]?.id })).filter((x) => x.payment_id);
    },
    async laterPayments(f) { return [...rows.values()].filter((b) => b.id !== f.id && b.contact_id === f.contact_id && b.program_key === f.program_key && ['duplicate', 'ignored'].includes(b.status) && b.paid_at > f.paid_at).sort((a, b) => a.paid_at.localeCompare(b.paid_at)); },
    async formForContact(contactId, programKey, exceptId) { return [...rows.values()].find((r) => r.contact_id === contactId && r.program_key === programKey && r.id !== exceptId && ['open', 'deposit', 'submitted', 'error'].includes(r.status)) || null; },
    async formForDeal(dealId, exceptId) { return [...rows.values()].find((r) => r.deal_id === dealId && r.id !== exceptId && ['open', 'deposit', 'submitted'].includes(r.status)) || null; },
    async recent(since) { return [...rows.values()].filter((r) => ['received', 'error', 'open', 'deposit', 'submitted'].includes(r.status) && ((r.paid_at || r.received_at) >= since || r.status === 'deposit' || (r.status === 'open' && r.balance))); },
    alertRows: new Map(),
    threads: new Map(),
    async insertAlertEvent(id, type, raw) {
      if (this.alertRows.has(id)) return false;
      this.alertRows.set(id, { id, type, raw, status: 'received', attempts: 0 });
      return true;
    },
    async alertEvent(id) { return this.alertRows.get(id) ? { ...this.alertRows.get(id) } : null; },
    async updateAlertEvent(id, { status, error = null, attempts = null }) {
      const r = this.alertRows.get(id);
      Object.assign(r, { status, error }, attempts == null ? {} : { attempts });
    },
    async retryableAlerts(max) { return [...this.alertRows.values()].filter((r) => ['received', 'error'].includes(r.status) && r.attempts < max); },
    async alertThread(key) { return this.threads.get(key) ? { ...this.threads.get(key) } : null; },
    async claimAlertThread(key, channel) {
      if (this.threads.has(key)) return false;
      this.threads.set(key, { thread_key: key, channel, ts: null });
      return true;
    },
    async setAlertThreadTs(key, ts) { this.threads.get(key).ts = ts; },
    async releaseAlertThread(key) { if (!this.threads.get(key)?.ts) this.threads.delete(key); },
    alertPosts: new Map(),
    async alertPost(eventId, channel) { const r = this.alertPosts.get(`${eventId}|${channel}`); return r ? { ...r } : null; },
    async markAlertPost(eventId, channel, ts) { const k = `${eventId}|${channel}`; if (!this.alertPosts.has(k)) this.alertPosts.set(k, { event_id: eventId, channel, ts }); },
    daily: new Set(),
    async agreementsToRetry() { return [...rows.values()].filter((r) => r.status === 'submitted' && !r.agreement_requested_at); },
    async spousesToInvite(contactId = null) { return [...rows.values()].filter((r) => (!contactId || r.contact_id === contactId) && r.status === 'submitted' && ['waiting', 'held'].includes(r.spouse_status)).map((r) => ({ id: r.id })); },
    async claimSpouse(id) {
      const r = rows.get(id);
      if (!['waiting', 'held'].includes(r.spouse_status) || r.spouse_claimed_until) return null;
      r.spouse_claimed_until = 'claimed';
      return { ...r };
    },
    async saveSpouse(id, submission, spouseStatus) {
      const r = rows.get(id);
      if (r.spouse_claimed_until || !['waiting', 'held', undefined, null].includes(r.spouse_status)) return false;
      Object.assign(r, { submission, spouse_status: spouseStatus, spouse_reason: null });
      return true;
    },
    async openForms(since) { return [...rows.values()].filter((r) => ['error', 'open'].includes(r.status) && (r.balance || Date.parse(r.paid_at || r.received_at) >= Date.parse(since))); },
    async closeBefore(before, reason) {
      let n = 0;
      for (const r of rows.values()) {
        if (['received', 'error', 'open'].includes(r.status) && !r.balance && Date.parse(r.paid_at || r.received_at) < Date.parse(before)) { Object.assign(r, { status: 'closed', reason }); n++; }
      }
      return n;
    },
    async claimDaily(kind, day) { const k = `${kind}:${day}`; if (this.daily.has(k)) return false; this.daily.add(k); return true; },
    async releaseDaily(kind, day) { this.daily.delete(`${kind}:${day}`); },
    async retryable(max) { return [...rows.values()].filter((r) => ['received', 'error'].includes(r.status) && r.attempts < max); },
  };
}

export function paymentEvent(over = {}) {
  return { id: 'msg_1', type: 'payment.succeeded', data: {
    id: 'pay_1', billing_reason: 'one_time', product_id: 'prod_live', total: { amount: '3500.00', currency: 'usd' },
    customer_email: 'jane@example.com', user: { name: 'Jane Doe' }, paid_at: '2026-12-15T14:00:00Z', ...over,
  } };
}
