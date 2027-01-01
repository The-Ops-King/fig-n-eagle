// Orchestration. Every function takes `deps` = { cfg, ghl, store, now, secret }
// so tests can run it against fakes.
import { normalizePayment, isFirstPayment, programFor } from './whop.js';
import { fieldValue, contactIdFromUrl, contactName } from './ghl.js';
import { paymentOptions, buildPlan, termsText, planLabel, paidAtFromDate, formStage, isDepositAmount, balanceDateError } from './terms.js';
import { paymentSettings } from './config.js';
import { randomBytes } from 'node:crypto';
import { makeToken } from './token.js';
import { retryAlerts } from './alerts.js';
import { missingFormsReport } from './missing.js';
import { requestAgreement, retryAgreements } from './agreement.js';
import { sweepGhlPayments } from './ghlpay.js';
import { inviteSpouses, spouseInvitesOn, spouseView, submissionOf, matchingTags } from './spouse.js';

export const MAX_ATTEMPTS = 5;
const HOUR = 3_600_000;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const now = (deps) => (deps.now ? deps.now() : Date.now());
const DAY = 24 * HOUR;

// Payments before the closer form went live (config launchedAt) never get a form: those sales were
// handled by hand. Everything still waiting from before then is closed at launch.
export const PRE_LAUNCH = 'Paid before the closer form went live';
const beforeLaunch = (cfg, iso) => Boolean(cfg.launchedAt && iso && Date.parse(iso) < Date.parse(cfg.launchedAt));

// When the deal was won: status Won, or moved to the Won stage by hand. A payment more than a day after
// that is a later payment on a sale already closed (a balance, an installment paid as a new checkout),
// not a new sale. The day of slack covers a deal marked Won on the call just before the client paid.
export function wonAt(cfg, deal) {
  if (!deal) return null;
  if (deal.status === 'won') return deal.lastStatusChangeAt || null;
  if (deal.pipelineStageId === cfg.ghl.stages.won) return deal.lastStageChangeAt || null;
  return null;
}
const wonBefore = (cfg, deal, paidAt) => {
  const at = wonAt(cfg, deal);
  return Boolean(at && paidAt && Date.parse(at) < Date.parse(paidAt) - DAY);
};
// GHL keeps one Catalyst deal per contact, so a won deal can belong to another program: a client
// won on one program who buys the other is a new sale. The program tag the form put on the contact
// says which program the deal was won on; with no program tag (sold before the form) it is unknown
// and the payment counts as a later one.
const otherProgramOnly = (cfg, contact, program) => {
  const tags = new Set((contact?.tags || []).map((t) => String(t).toLowerCase()));
  return !tags.has(program.tag.toLowerCase()) && cfg.programs.some((p) => p.key !== program.key && tags.has(p.tag.toLowerCase()));
};
const shortDate = (iso) => new Date(iso).toISOString().slice(0, 10);
const parseRaw = (row) => (typeof row.raw === 'string' ? JSON.parse(row.raw) : row.raw);
// Deposits on a program with holdDeposits: the form records the deposit (status 'deposit') and sends no
// agreement. When the balance is paid the same form opens again with that payment in row.balance, and
// submitting it sends the agreement with the whole price.
const balanceOf = (row) => (typeof row.balance === 'string' ? JSON.parse(row.balance) : row.balance) || null;
// Everything paid after the deposit, as one balance. Another charge of the deposit's own amount is a
// double charge, not part of it.
async function balanceFor(store, form, newest) {
  const stored = (await store.laterPayments(form)).filter((r) => r.id !== newest?.id).map((r) => normalizePayment(parseRaw(r)));
  const payments = stored.concat(newest || []).filter((p) => p.amountCents > 0 && p.amountCents !== Number(form.amount_cents))
    .sort((a, b) => Date.parse(a.paidAt) - Date.parse(b.paidAt))
    .map((p) => ({ amountCents: p.amountCents, paidAt: p.paidAt, source: p.metadata.source === 'ghl' ? 'GHL' : 'Whop', ref: p.metadata.source === 'ghl' ? p.metadata.ghl_transaction_id : p.id }));
  return { amountCents: payments.reduce((s, p) => s + p.amountCents, 0), paidAt: payments.at(-1)?.paidAt, payments };
}
const hasDeposit = (row) => Boolean(row && (row.status === 'deposit' || balanceOf(row)));
// A form that can take this payment as its balance: its deposit is recorded, or it is still waiting on
// the closer and was paid with a deposit amount. Another payment of a deposit amount is not a balance.
const takesBalance = (cfg, form, program, payment) => {
  const settings = paymentSettings(cfg);
  if (!form || !program.holdDeposits || form.program_key !== program.key || form.status === 'submitted') return false;
  if (balanceOf(form)) return payment.amountCents !== Number(form.amount_cents); // the rest of it
  return Boolean(!isDepositAmount(settings, payment.amountCents)
    && (form.status === 'deposit' || (['open', 'error'].includes(form.status) && isDepositAmount(settings, Number(form.amount_cents)))));
};
// One signed team link opens the payment list; ?p= opens one payment's form (p=new: no payment on file).
export const TEAM = 'team';
export const teamToken = (deps) => makeToken(TEAM, { secret: deps.secret, now: now(deps), days: 365 });

// ---------------------------------------------------------------- people

// Appointment states where no call happened.
const DEAD_APPOINTMENT = new Set(['cancelled', 'invalid', 'noshow']);
const happened = (a) => !a.deleted && !DEAD_APPOINTMENT.has(lower(a.appointmentStatus).replace(/[^a-z]/g, ''));
// A call booked this soon after the payment still counts (GHL times can lack an offset).
const APPOINTMENT_GRACE_MS = 12 * 3600e3;

const lower = (x) => String(x || '').toLowerCase();
const idSet = (list) => new Set((list || []).map((c) => c.id));

// Who the closers are, read from GHL each time: the team members of the closer calendars
// (ghl.closerCalendars: calendars in these groups, or whose name contains one of these names, minus
// the setter calendars in `except`), so adding someone to a closer calendar in GHL is all it takes.
// ghl.notClosers never count. When no calendar matches (or GHL won't list them), every user but
// notClosers counts.
export async function closerScope(deps) {
  const { cfg, ghl } = deps;
  const cc = cfg.ghl.closerCalendars || {};
  const groupIds = cc.groupIds || [];
  const names = (cc.names || []).map(lower);
  const except = idSet(cc.except);
  const [users, all] = await Promise.all([
    ghl.users(),
    groupIds.length || names.length ? ghl.calendars().catch((e) => { console.error('calendars failed', e); return []; }) : [],
  ]);
  const calendars = all.filter((c) => c.isActive !== false && !except.has(c.id)
    && (groupIds.includes(c.groupId) || names.some((n) => lower(c.name).includes(n))));
  const members = new Set(calendars.flatMap((c) => (c.teamMembers || []).map((t) => t.userId)));
  const notCloser = new Set(cfg.ghl.notClosers || []);
  return {
    users,
    closers: users.filter((u) => !notCloser.has(u.id) && (!calendars.length || members.has(u.id))),
    calendarIds: calendars.length ? new Set(calendars.map((c) => c.id)) : null,
  };
}

// The owner of the client's last closer call before the payment, or null. A closer's call counts on any
// calendar, their personal one included, except the ones used after the sale (ghl.postSaleCalendars).
// A call on a closer calendar also counts for someone who has since left it, or who covered it.
// Throws when GHL won't give the appointments.
async function closerFromCalls(deps, { contactId, before = null, scope }) {
  const { cfg, ghl } = deps;
  if (!contactId) return null;
  const notCloser = new Set(cfg.ghl.notClosers || []);
  const postSale = idSet(cfg.ghl.postSaleCalendars);
  const setterCalendars = idSet(cfg.ghl.closerCalendars?.except);
  const known = new Set(scope.users.map((u) => u.id));
  const closers = new Set(scope.closers.map((u) => u.id));
  const closerCall = (a) => (scope.calendarIds
    ? scope.calendarIds.has(a.calendarId) || closers.has(a.assignedUserId)
    : !setterCalendars.has(a.calendarId)); // no calendar list: nobody can be told apart from a setter there
  const cutoff = (before ? Date.parse(before) : now(deps)) + APPOINTMENT_GRACE_MS;
  const last = (await ghl.contactAppointments(contactId))
    .filter((a) => happened(a) && known.has(a.assignedUserId) && !notCloser.has(a.assignedUserId))
    .filter((a) => !postSale.has(a.calendarId) && closerCall(a))
    .map((a) => ({ a, t: Date.parse(a.startTime) }))
    .filter(({ t }) => Number.isFinite(t) && t <= cutoff)
    .sort((x, y) => y.t - x.t)[0];
  return last?.a.assignedUserId || null;
}

// Who closed the sale, the same way Catalyst credits it: the owner of the last closer call
// (closerFromCalls). The deal owner is only a fallback, and only when they are a closer, because the
// onboarding handoff reassigns it. null when neither gives a closer.
export async function pickCloser(deps, { contactId, deal = null, before = null, ownerFallback = true, scope = null } = {}) {
  const sc = scope || await closerScope(deps);
  const id = contactId || deal?.contactId;
  const fromCall = await closerFromCalls(deps, { contactId: id, before, scope: sc }).catch((e) => { console.error('appointments failed', e); return null; });
  if (fromCall) return fromCall;
  return ownerFallback && sc.closers.some((u) => u.id === deal?.assignedTo) ? deal.assignedTo : null;
}

const NO_CLOSER = 'No closer found (no closer appointment, and the deal owner is not a closer)';

// The closer for a form still waiting, from GHL as it is now: calls get booked, moved and marked
// no-show after the payment. With no closer call, the stored closer stays while they are a closer (the
// handoff may have moved the deal since). GHL trouble changes nothing.
async function currentCloser(deps, row, { before, scope }) {
  const stored = row.closer_user_id || null;
  if (!scope.calendarIds && deps.cfg.ghl.closerCalendars) return stored;
  try {
    const fromCall = await closerFromCalls(deps, { contactId: row.contact_id, before, scope });
    return fromCall || (scope.closers.some((u) => u.id === stored) ? stored : null);
  } catch (e) {
    console.error('appointments failed', row.id, e);
    return stored;
  }
}

// Hourly, before the missing-forms post: keeps the stored closer of every waiting form current, so the
// list, the form and the post name the same person. Returns how many changed.
export async function refreshClosers(deps) {
  const { cfg, store } = deps;
  const rows = (await store.openForms(cfg.launchedAt || new Date(0).toISOString())).filter((r) => r.status === 'open' && r.contact_id && !r.submission); // on a recorded deposit the closer already confirmed who closed
  if (!rows.length) return 0;
  const scope = await closerScope(deps);
  let changed = 0;
  for (const row of rows) {
    const closerId = await currentCloser(deps, row, { before: row.paid_at, scope });
    if (closerId === (row.closer_user_id || null)) continue;
    const reason = closerId ? (row.reason === NO_CLOSER ? null : row.reason) : NO_CLOSER;
    await store.update(row.id, { closer_user_id: closerId, reason: reason ?? null });
    console.log(`closer changed on ${row.id}: ${row.closer_user_id || 'none'} -> ${closerId || 'none'}`);
    changed++;
  }
  return changed;
}

const userName = (users, id) => {
  const u = users.find((x) => x.id === id);
  return u ? (u.name || [u.firstName, u.lastName].filter(Boolean).join(' ') || u.email) : null;
};

// The program a payment is for: the one recorded on the row, else by the Whop product id.
const programOf = (cfg, row, payment) => cfg.programs.find((p) => p.key === row.program_key) || programFor(cfg, payment);

// ---------------------------------------------------------------- workflow 1: payment received

// Handles one stored payment: a first payment on a high-ticket program becomes an open form in the
// payment list, matched to the client, deal and closer where possible. Nobody is messaged; closers
// open the list from the team link. Safe to call again: it only acts on rows still 'received' or 'error'.
export async function processPayment(deps, paymentId) {
  const { cfg, ghl, store } = deps;
  const row = await store.get(paymentId);
  if (!row || !['received', 'error'].includes(row.status)) return { skipped: true };
  const attempts = (row.attempts || 0) + 1;
  await store.update(paymentId, { attempts });
  try {
    const payment = normalizePayment(parseRaw(row));
    if (beforeLaunch(cfg, payment.paidAt || row.received_at)) {
      await store.update(paymentId, { status: 'closed', reason: PRE_LAUNCH });
      return { closed: true };
    }
    if (!isFirstPayment(payment, cfg.whop.firstPaymentReasons)) {
      await store.update(paymentId, { status: 'ignored', reason: `Not a first payment (billing_reason ${payment.billingReason || 'missing'})` });
      return { ignored: true };
    }
    const program = programFor(cfg, payment);
    if (!program) {
      const product = [payment.productTitles.join(' / '), payment.productIds.join(', ')].filter(Boolean).join(', ') || 'no product name or id';
      await store.update(paymentId, { status: 'ignored', reason: `Not a program product (${product})` });
      return { ignored: true };
    }

    // GHL checkout payments name their contact; Whop ones are matched by email.
    const ghlContactId = payment.metadata.ghl_contact_id;
    const contact = ghlContactId ? await ghl.contact(ghlContactId) : await ghl.contactByEmail(payment.email);
    const deals = contact ? await ghl.salesDeals(contact.id) : [];
    const deal = deals.length === 1 ? deals[0] : null;
    let reason = null;
    if (!contact && ghlContactId) reason = `GHL contact ${ghlContactId} not found`;
    else if (!payment.email && !contact) reason = 'Whop sent no email for this buyer';
    else if (!contact) reason = `No GHL contact with the email ${payment.email}`;
    else if (!deals.length) reason = 'The contact has no open or won deal in the Catalyst Pipeline';
    else if (deals.length > 1) reason = `The contact has ${deals.length} live deals in the Catalyst Pipeline`;

    // The balance of a deposit: the deposit's form opens again. Before the won check, because closers
    // often mark the deal won at the deposit.
    const form = contact && (await store.formForContact(contact.id, program.key, paymentId) || (deal && await store.formForDeal(deal.id, paymentId)));
    if (takesBalance(cfg, form, program, payment)) {
      if (await store.attachBalance(form.id, await balanceFor(store, form, payment))) {
        await store.update(paymentId, { status: 'duplicate', error: null, program_key: program.key, contact_id: contact.id, deal_id: deal?.id || null,
          reason: `The balance of the deposit on payment ${form.id}` });
        return { balance: true };
      }
    }

    // Whop and GHL can label a balance or installment paid as its own checkout a one-time payment, so
    // the deal decides: already won before this payment means the sale was closed before.
    if (deal && wonBefore(cfg, deal, payment.paidAt) && !otherProgramOnly(cfg, contact, program)) {
      await store.update(paymentId, { status: 'ignored', program_key: program.key, contact_id: contact.id, deal_id: deal.id,
        reason: `Later payment: the deal was already won on ${shortDate(wonAt(cfg, deal))}` });
      return { ignored: true };
    }

    // One form per client and program: a deposit in GHL and the balance in Whop (or the other way round) share it.
    if (contact) {
      const other = await store.formForContact(contact.id, program.key, paymentId);
      if (other) {
        await store.update(paymentId, { status: 'duplicate', program_key: program.key, contact_id: contact.id, deal_id: deal?.id || null,
          reason: `This client already has a ${program.name} form (payment ${other.id})` });
        return { duplicate: true };
      }
    }
    if (deal) {
      const other = await store.formForDeal(deal.id, paymentId);
      if (other) {
        await store.update(paymentId, { status: 'duplicate', program_key: program.key, contact_id: contact.id, deal_id: deal.id,
          reason: `A form was already sent for this deal (payment ${other.id})` });
        return { duplicate: true };
      }
    }

    // A GHL closer checkout page (ghl.checkouts) means a closer sold it, whatever the calendar says.
    const closerCheckout = payment.metadata.closer_checkout === 'true';
    const strict = program.requiresCloser && !closerCheckout;
    const closerId = contact ? await pickCloser(deps, { contactId: contact.id, deal, before: payment.paidAt, ownerFallback: !strict }) : null;
    // Programs that are also sold at checkout with no call (requiresCloser) only need a form when a closer sold them.
    if (strict && !closerId) {
      await store.update(paymentId, { status: 'ignored', program_key: program.key, contact_id: contact?.id || null,
        reason: contact ? 'Bought at checkout (no closer call before the payment)' : `Bought at checkout (no GHL contact with the email ${payment.email || '(none)'})` });
      return { ignored: true };
    }
    if (contact && !closerId) reason = NO_CLOSER;

    await store.update(paymentId, {
      status: 'open', error: null, reason, program_key: program.key,
      contact_id: contact?.id || null, deal_id: deal?.id || null, closer_user_id: closerId,
    });
    return { open: true, reason };
  } catch (e) {
    // Stays in the list as "needs a look"; the hourly cron retries it up to MAX_ATTEMPTS times.
    console.error('processPayment failed', paymentId, e);
    await store.update(paymentId, { status: 'error', error: String(e.message || e).slice(0, 1000) });
    return { error: e.message };
  }
}

// ---------------------------------------------------------------- workflow 2: the closer form

const contactView = (c, ghl) => c && ({
  id: c.id, name: contactName(c), email: c.email || null, phone: c.phone || null, url: ghl.contactUrl(c.id),
});

// The second parent as already saved on the contact (Partner First/Last Name, Email, Phone).
const PARTNER_KEYS = ['firstName', 'lastName', 'email', 'phone'];
const partnerField = (k) => `partner${k[0].toUpperCase()}${k.slice(1)}`; // config key in ghl.contactFields
const snake = (k) => k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
function partnerOf(cfg, contact) {
  const cf = cfg.ghl.contactFields || {};
  return Object.fromEntries(PARTNER_KEYS.map((k) => [k, contact ? fieldValue(contact, cf[partnerField(k)]) : null]));
}
// The partner saved on the contact, else what checkout sent in the Whop metadata (partner_first_name / spouse_first_name ...).
const partnerPrefill = (cfg, contact, meta = {}) => {
  const saved = partnerOf(cfg, contact);
  return Object.fromEntries(PARTNER_KEYS.map((k) => [k, saved[k] || meta[`partner_${snake(k)}`] || meta[`spouse_${snake(k)}`] || null]));
};

function dealView(deps, d, users) {
  const f = deps.cfg.ghl.fields;
  return {
    id: d.id, name: d.name, status: d.status, value: d.monetaryValue ?? null,
    owner: userName(users, d.assignedTo),
    prefill: {
      paymentType: fieldValue(d, f.paymentType),
      total: Number(d.monetaryValue) > 0 ? Number(d.monetaryValue) : null,
    },
  };
}

// A second parent who can't be invited as the form stands.
const spouseTodo = (s) => Boolean(s.canEdit && s.partner && (s.status === 'held' || !s.partner.email));

// The first page: recent first payments still waiting for a form, newest first, and the last few done.
export async function homeState(deps, { days = 30 } = {}) {
  const { cfg, ghl, store } = deps;
  const since = new Date(now(deps) - days * 24 * HOUR).toISOString();
  const [rows, users] = await Promise.all([store.recent(since), ghl.users().catch(() => [])]);
  const view = (r) => {
    const raw = parseRaw(r);
    const p = normalizePayment(raw);
    const balance = balanceOf(r);
    return {
      id: r.id, name: p.name, email: p.email, amountCents: balance?.amountCents ?? p.amountCents, paidAt: balance?.paidAt || p.paidAt, balance: Boolean(balance),
      program: programOf(cfg, r, p)?.name || p.productTitle || null,
      closer: userName(users, r.closer_user_id), status: r.status, submittedAt: r.submitted_at || null,
      manual: Boolean(raw.manual), spouseTodo: spouseTodo(spouseView(cfg, r, now(deps))),
    };
  };
  // The last 10, plus older ones whose second parent still needs something from the closer.
  const recentDone = (list) => list.filter((x, i) => i < 10 || x.spouseTodo);
  const byPaid = (a, b) => Date.parse(b.paidAt || 0) - Date.parse(a.paidAt || 0);
  return {
    // Pre-launch rows are hidden right away; the hourly cron then closes them for good.
    open: rows.filter((r) => ['received', 'error', 'open'].includes(r.status) && (balanceOf(r) || !beforeLaunch(cfg, r.paid_at || r.received_at))).map(view).sort(byPaid),
    deposits: rows.filter((r) => r.status === 'deposit').map(view).sort(byPaid),
    done: recentDone(rows.filter((r) => r.status === 'submitted').map(view).sort((a, b) => Date.parse(b.submittedAt) - Date.parse(a.submittedAt))),
  };
}

// The closer dropdown lists the closers from GHL, plus the matched closer if they're no longer on a closer calendar.
const formOptions = (deps, scope, closerId = null) => {
  const { cfg } = deps;
  const invites = (p) => spouseInvitesOn(p, now(deps));
  const list = scope.closers.some((u) => u.id === closerId) ? scope.closers : scope.closers.concat(scope.users.filter((u) => u.id === closerId));
  return {
    programs: cfg.programs.map((p) => ({ key: p.key, name: p.name, invitesSpouse: invites(p), holdDeposits: Boolean(p.holdDeposits) })),
    spouseInvites: cfg.programs.some(invites),
    payment: paymentSettings(cfg),
    intervals: cfg.intervals || [],
    closers: list.map((u) => ({ id: u.id, name: userName(scope.users, u.id) })).sort((a, b) => a.name.localeCompare(b.name)),
  };
};

// The form with no payment on file (the payment didn't come through Whop, or didn't match).
export async function newFormState(deps) {
  return {
    status: 'new', submitted: null, payment: null, programKey: null, contact: null, deals: [], dealId: null,
    closerId: null, partner: {}, options: formOptions(deps, await closerScope(deps)),
  };
}

// Everything the form page needs to render, for one payment.
export async function formState(deps, paymentId) {
  const { cfg, ghl, store } = deps;
  const row = await store.get(paymentId);
  if (!row) return null;
  const payment = normalizePayment(parseRaw(row));
  const [scope, contact, deals] = await Promise.all([
    closerScope(deps),
    row.contact_id ? ghl.contact(row.contact_id) : null,
    row.contact_id ? ghl.salesDeals(row.contact_id) : [],
  ]);
  const users = scope.users;
  const program = programOf(cfg, row, payment);
  const deal = deals.find((d) => d.id === row.deal_id) || (deals.length === 1 ? deals[0] : null);
  const deposit = row.status !== 'submitted' && hasDeposit(row);
  const waiting = row.status !== 'submitted' && !row.submission && contact; // on a recorded deposit the closer already confirmed who closed
  const closerId = (waiting ? await currentCloser(deps, row, { before: payment.paidAt, scope }) : row.closer_user_id)
    || ((waiting || deposit) && scope.closers.some((u) => u.id === deal?.assignedTo) ? deal.assignedTo : null);
  return {
    status: row.status,
    submitted: row.status === 'submitted' ? { at: row.submitted_at, ...submissionOf(row), spouse: spouseView(cfg, row, now(deps)) } : null,
    payment: {
      id: payment.id, name: payment.name, email: payment.email, phone: payment.phone,
      amountCents: payment.amountCents, paidAt: payment.paidAt,
      product: payment.productTitle || program?.name || null, // Whop doesn't always send the title
    },
    // The deposit is in: what was recorded for it, and the balance payment when it was found.
    deposit: deposit ? { amountCents: depositCentsOf(row, payment), paidAt: payment.paidAt, totalCents: submissionOf(row).totalCents ?? null, balance: balanceOf(row) } : null,
    programKey: program?.key || null,
    contact: contactView(contact, ghl),
    deals: deals.map((d) => dealView(deps, d, users)),
    dealId: deal?.id || null,
    closerId,
    partner: deposit && row.submission ? submissionOf(row).partner || {} : partnerPrefill(cfg, contact, payment.metadata), // what the closer left at the deposit
    options: formOptions(deps, scope, closerId),
  };
}

// What was paid as the deposit: the payment itself (a manual one was stored with the amount typed).
const depositCentsOf = (row, payment) => payment.amountCents ?? submissionOf(row).depositCents ?? null;

// Finding the client when the payment didn't match one (or there is no payment): a pasted GHL contact link, an email, or a name.
export async function searchClients(deps, query) {
  const { ghl } = deps;
  const q = String(query || '').trim();
  if (q.length < 2) return [];
  const id = contactIdFromUrl(q);
  if (id) {
    const c = await ghl.contact(id);
    return c ? [contactView(c, ghl)] : [];
  }
  const found = new Map();
  if (EMAIL.test(q)) {
    const c = await ghl.contactByEmail(q.toLowerCase());
    if (c) found.set(c.id, c);
  }
  for (const c of await ghl.searchContacts(q, 10)) if (!found.has(c.id)) found.set(c.id, c);
  return [...found.values()].slice(0, 10).map((c) => contactView(c, ghl));
}

// A client picked on the form: their live deals and the partner already saved on them.
export async function clientDetails(deps, contactId) {
  const [scope, deals, contact] = await Promise.all([closerScope(deps), deps.ghl.salesDeals(contactId), deps.ghl.contact(contactId)]);
  const closerId = await pickCloser(deps, { contactId, deal: deals[0] || null, scope });
  // A form this client already has waiting: the closer should fill in that one.
  const form = deals.length === 1 ? await deps.store.formForDeal(deals[0].id, '') : null;
  return {
    waitingForm: form && form.status !== 'submitted' ? { id: form.id, deposit: hasDeposit(form) } : null,
    deals: deals.map((d) => dealView(deps, d, scope.users)),
    closerId,
    closer: closerId && !scope.closers.some((u) => u.id === closerId) ? { id: closerId, name: userName(scope.users, closerId) } : null,
    partner: partnerOf(deps.cfg, contact),
  };
}

export class FormError extends Error {
  constructor(errors, status = 400) {
    super(errors.join(' '));
    this.errors = errors;
    this.status = status;
  }
}

// A deposit on a program that holds them is only recorded: no agreement, no stage change. The same form is
// submitted again when the balance is paid.
//
// Validates the closer's answers, writes them to the deal (moved to "Won Pending Contract") and the
// contact, then calls the GHL workflow that sends the agreement (agreement.js).
// paymentId 'new' = no payment on file: the closer enters the date, and the plan's first payment is
// the amount collected; a payment row is created only once everything checks out.
export async function submitForm(deps, paymentId, body) {
  const { cfg, ghl, store } = deps;
  const f = cfg.ghl.fields;
  const manual = paymentId === 'new';
  const row = manual ? null : await store.get(paymentId);
  if (!manual) {
    if (!row) throw new FormError(['This form no longer exists.'], 404);
    if (row.status === 'submitted') throw new FormError(['This form was already submitted.'], 409);
    if (!['open', 'error', 'received', 'deposit'].includes(row.status)) throw new FormError([`This payment doesn't need a form (${row.reason || row.status}).`], 409);
  }
  if (!f.paymentTerms) throw new FormError(["The app isn't fully set up yet (the Payment Terms deal field id is missing)."], 500);

  const errors = [];
  const program = cfg.programs.find((p) => p.key === body.programKey);
  if (!program) errors.push('Pick the program.');
  const [users, deal] = await Promise.all([ghl.users(), body.dealId ? ghl.opportunity(body.dealId).catch(() => null) : null]);
  if (!body.contactId) errors.push('Pick the client.');
  if (!body.dealId) errors.push('Pick the deal.');

  let payment = manual ? null : normalizePayment(parseRaw(row));
  let paidAt = payment?.paidAt || null;
  if (manual) {
    paidAt = paidAtFromDate(body.paidDate);
    if (!paidAt) errors.push('Enter the date the payment was collected.');
  }
  const stage = formStage(program, hasDeposit(row));
  const balance = stage === 'balance' ? balanceOf(row) : null;
  const depositPaidAt = stage === 'balance' ? paidAt : null;
  // Switched to a program that doesn't hold deposits after the balance came in: both payments are this sale's.
  const both = !stage && row ? balanceOf(row) : null;
  const paidCents = stage === 'balance' ? balance?.amountCents ?? null : both ? depositCentsOf(row, payment) + both.amountCents : payment?.amountCents ?? null;
  if (both) paidAt = both.paidAt;
  if (stage === 'balance') {
    paidAt = balance?.paidAt || paidAtFromDate(body.paidDate);
    // A day of slack: the closer may be in a time zone ahead.
    const wrong = balance ? null : balanceDateError(body.paidDate, { depositPaidAt, today: new Date(now(deps) + DAY).toISOString().slice(0, 10), timeZone: cfg.timezone });
    if (wrong) errors.push(wrong);
  }

  const partner = readPartner(body);
  const hasPartner = Object.values(partner).some(Boolean);
  const invites = spouseInvitesOn(program, now(deps));
  const buyer = invites && body.contactId ? await ghl.contact(body.contactId) : null;
  errors.push(...partnerErrors(partner, { invites, buyer }));

  const settings = paymentSettings(cfg);
  if (stage === 'balance' && body.optionKey === 'deposit') throw new FormError([balanceOf(row) ? 'The balance for this deposit just came in. Reload this page, then submit it with the whole price.' : 'This deposit is already saved. Submit again only when the balance is paid.'], 409);
  const option = paymentOptions(settings, stage).find((o) => o.key === body.optionKey) || null;
  const plan = buildPlan({ option, input: { total: body.total, rows: body.rows, depositAmount: body.depositAmount },
    paidCents,
    intervals: cfg.intervals || [], paymentTypeByCount: settings.paymentTypeByCount, stage, settings, depositCents: stage === 'balance' ? depositCentsOf(row, payment) : null,
    savedTotalCents: stage === 'balance' ? submissionOf(row).totalCents ?? null : null });
  errors.push(...plan.errors);

  if (body.dealId) {
    if (!deal || deal.contactId !== body.contactId || deal.pipelineId !== cfg.ghl.salesPipelineId) errors.push("That deal isn't this client's deal in the Catalyst Pipeline.");
  }
  const closer = users.find((u) => u.id === body.closerId);
  if (!closer) errors.push('Pick the closer.');
  if (errors.length) throw new FormError(errors);

  if (manual || deal.id !== row.deal_id) {
    const other = await store.formForDeal(deal.id, paymentId);
    // The balance, paid under another name or email: it belongs on the deposit's form.
    if (!manual && takesBalance(cfg, other, program, payment)) {
      await store.update(paymentId, { status: 'duplicate', error: null, contact_id: other.contact_id, deal_id: deal.id, program_key: program.key, reason: `The balance of the deposit on payment ${other.id}` });
      await store.attachBalance(other.id, await balanceFor(store, other, payment));
      throw new FormError([`This is the balance for a deposit that's already in, so we added it there. No agreement has gone out yet. Go back to All payments, open ${other.name || other.email || 'the client'} and submit that form.`], 409);
    }
    if (['submitted', 'deposit'].includes(other?.status)) throw new FormError([other.status === 'deposit' ? 'The deposit for this deal is already recorded. Open it under "Deposits waiting for the balance".' : 'A form was already submitted for this deal.'], 409);
    // Filling in a form without a payment while this client's Whop payment waits in the list would leave that one open.
    if (manual && other) throw new FormError([`This client has a payment waiting in the list (${other.name || other.email || other.id}). Open that one instead.`], 409);
  }

  // No payment on file: record one, so the list, the audit trail and duplicate checks all see it.
  if (manual) {
    const contact = await ghl.contact(body.contactId);
    paymentId = `manual_${randomBytes(6).toString('hex')}`;
    const raw = { manual: true, data: {
      id: paymentId, billing_reason: 'manual', total: { amount: (plan.rows[0].amountCents / 100).toFixed(2), currency: 'usd' },
      customer_email: contact?.email || null, user: { name: contact ? contactName(contact) : null }, paid_at: paidAt,
    } };
    payment = normalizePayment(raw);
    await store.insertPayment(payment, JSON.stringify(raw));
  }

  const held = plan.kind === 'deposit'; // recorded only: nothing that could send or sign an agreement
  const terms = termsText(plan, { paidAt, depositPaidAt, balancePayments: balance?.payments, timeZone: cfg.timezone });
  const dollars = (c) => Math.round(c) / 100;
  const customFields = {};
  const put = (key, value) => { if (f[key] && value != null) customFields[f[key]] = value; };
  put('paymentType', plan.paymentType);
  if (!held) put('paymentTerms', terms);
  if (f.cashCollected && fieldValue(deal, f.cashCollected) == null && payment.amountCents) put('cashCollected', dollars(payment.amountCents));

  // The agreement workflow starts on the stage change and picks the agreement by the program tag,
  // so the tag goes on first. Other programs' tags come off so the client never carries two.
  if (!held) {
    const otherTags = cfg.programs.filter((p) => p.key !== program.key).map((p) => p.tag);
    // A signed tag left from an earlier purchase would invite the second parent before this agreement is signed.
    if (invites) otherTags.push(...matchingTags(buyer, [program.signedTag]));
    if (otherTags.length) await ghl.removeTags(body.contactId, otherTags);
    await ghl.addTags(body.contactId, [program.tag]);
  }

  await ghl.updateOpportunity(deal.id, {
    pipelineId: cfg.ghl.salesPipelineId,
    ...(held ? {} : { pipelineStageId: cfg.ghl.stages.wonPendingContract }),
    monetaryValue: dollars(plan.totalCents),
    customFields,
  });

  // The contact carries what the agreement reads (its workflow starts from a webhook, which can't
  // read deal fields): Payment Terms and Contract Value, overwriting any from an earlier purchase.
  // The second parent lives there too (Partner fields), where the onboarding invites read it.
  {
    const cf = cfg.ghl.contactFields || {};
    const contactFields = {};
    if (cf.paymentTerms && !held) contactFields[cf.paymentTerms] = terms;
    if (cf.contractValue && !held) contactFields[cf.contractValue] = dollars(plan.totalCents);
    if (hasPartner) for (const k of PARTNER_KEYS) { const id = cf[partnerField(k)]; if (id && partner[k]) contactFields[id] = partner[k]; }
    if (Object.keys(contactFields).length) await ghl.updateContact(body.contactId, { customFields: contactFields });
  }

  const closerName = userName(users, closer.id);
  const note = [
    held ? 'Deposit recorded on the closer form (onboarding app). No agreement sent: it goes out when the balance is paid and the form is submitted again.' : 'Closer form submitted (onboarding app).',
    `Program: ${program.name}. Payment option: ${option.label}${plan.paymentType ? ` (${plan.paymentType})` : ''}. Plan: ${planLabel(plan.rows)}.`,
    terms,
    !hasPartner ? 'No second parent entered.' : `Second parent: ${[partner.firstName, partner.lastName].filter(Boolean).join(' ')}, ${partner.email || 'no email yet'}${partner.phone ? `, ${partner.phone}` : ''}.`,
    `Closer: ${closerName}. ${manual ? 'No payment on file. Entered by the closer.' : payment.metadata.source === 'ghl' ? `GHL payment ${payment.metadata.ghl_transaction_id} (${payment.metadata.checkout}).` : `Whop payment ${payment.id}.`}`,
    stage !== 'balance' ? null : balance ? `Balance: ${balance.payments.map((p) => `${p.source} payment ${p.ref}`).join(', ')}.` : 'Balance: no payment found by the app. Date entered by the closer.',
  ].filter(Boolean).join('\n');
  await ghl.addNote(body.contactId, note).catch((e) => console.error('note failed', e));

  const submission = {
    contactId: body.contactId, dealId: deal.id, programKey: program.key, option: option.key, paymentType: plan.paymentType,
    kind: plan.kind, provider: plan.provider, rows: plan.rows, totalCents: plan.totalCents, terms,
    ...(plan.depositCents ? { depositCents: plan.depositCents } : {}),
    partner: hasPartner ? partner : null, closer: closerName, warnings: plan.warnings,
  };
  await store.update(paymentId, {
    status: held ? 'deposit' : 'submitted', submitted_at: new Date(now(deps)).toISOString(), submission,
    contact_id: body.contactId, deal_id: deal.id, program_key: program.key, closer_user_id: closer.id,
    spouse_status: !held && invites && hasPartner ? 'waiting' : null,
  });
  // The balance came in while the deposit was being saved: the form is open again, not waiting.
  if (held && balanceOf(await store.get(paymentId))) await store.update(paymentId, { status: 'open' });
  // Last, once everything the agreement needs is saved in GHL. A failure here is retried by the cron.
  const agreement = held ? 'held' : await requestAgreement(deps, paymentId);
  return { ok: true, paymentId, held, terms, warnings: plan.warnings, agreement, spouse: spouseView(cfg, await store.get(paymentId), now(deps)) };
}

// The second parent is optional; whatever is entered must be usable.
function readPartner(body) {
  const partner = Object.fromEntries(PARTNER_KEYS.map((k) => [k, String(body[partnerField(k)] || '').trim()]));
  partner.email = partner.email.toLowerCase();
  return partner;
}
function partnerErrors(partner, { invites, buyer }) {
  if (partner.email && !EMAIL.test(partner.email)) return ["Check the second parent's email. It should look like name@example.com."];
  if (!invites || !Object.values(partner).some(Boolean)) return [];
  const errors = [];
  if (!partner.firstName) errors.push("Add the second parent's first name. If there's no second parent, erase everything in that section.");
  // Also catches a buyer whose contact was overwritten with the second parent's details.
  if (partner.email && String(buyer?.email || '').toLowerCase() === partner.email) {
    errors.push("The second parent's email is the same as the buyer's. Type the second parent's own email. If it already is, the buyer's contact has the wrong email: tell Tyler or David.");
  }
  return errors;
}

// Adds, corrects or removes the second parent on a submitted form, until they are invited.
export async function saveSpouse(deps, paymentId, body) {
  const { cfg, ghl, store } = deps;
  const row = await store.get(paymentId);
  if (!row || row.status !== 'submitted') throw new FormError(['This form no longer exists.'], 404);
  if (!spouseView(cfg, row, now(deps)).canEdit) throw new FormError(["The second parent can't be changed here anymore. Ask Tyler or David."], 409);
  const partner = readPartner(body);
  const has = Object.values(partner).some(Boolean);
  const errors = partnerErrors(partner, { invites: true, buyer: await ghl.contact(row.contact_id) });
  if (errors.length) throw new FormError(errors);
  const saved = await store.saveSpouse(paymentId, { ...submissionOf(row), partner: has ? partner : null }, has ? 'waiting' : null);
  if (!saved) throw new FormError(['The second parent is being invited right now. Reload this page in a minute.'], 409);
  const cf = cfg.ghl.contactFields || {};
  const customFields = Object.fromEntries(PARTNER_KEYS.filter((k) => cf[partnerField(k)]).map((k) => [cf[partnerField(k)], partner[k]]));
  await ghl.updateContact(row.contact_id, { customFields });
  await ghl.addNote(row.contact_id, has
    ? `Second parent changed on the closer form: ${[partner.firstName, partner.lastName].filter(Boolean).join(' ')}, ${partner.email || 'no email yet'}${partner.phone ? `, ${partner.phone}` : ''}.`
    : 'Second parent removed on the closer form.').catch((e) => console.error('note failed', e));
  return { ok: true, spouse: spouseView(cfg, await store.get(paymentId), now(deps)) };
}

// ---------------------------------------------------------------- workflow 5: retries

// Deposits from before agreements were held: forms filed as paid in full for just the deposit go back to
// waiting for the balance (config reopenDeposits), and a balance stored as a duplicate meanwhile is
// attached to its deposit's form. Also covers a balance that raced its deposit.
async function catchUpDeposits(deps) {
  const { cfg, store } = deps;
  const held = cfg.programs.filter((p) => p.holdDeposits).map((p) => p.key);
  const { deposit } = paymentSettings(cfg);
  if (!held.length || !deposit) return 0;
  const reopened = cfg.reopenDeposits?.length ? await store.reopenDeposits(cfg.reopenDeposits, held, deposit.amountCents) : 0;
  let attached = 0;
  for (const { form_id: formId, payment_id: paymentId } of await store.unattachedBalances(held, [deposit.amountCents, ...deposit.otherCents])) {
    if (await store.attachBalance(formId, await balanceFor(store, await store.get(formId)))) {
      await store.update(paymentId, { status: 'duplicate', reason: `The balance of the deposit on payment ${formId}` });
      attached++;
    }
  }
  return { reopened, attached };
}

// Hourly: payments whose handling failed (GHL down, timeouts) are tried again, alerts that didn't post
// are retried, and the end-of-day missing-forms list goes out (missing.js).
export async function runCron(deps) {
  // The launch wipe: forms still waiting from before launchedAt are closed, so nothing asks for them again.
  const closed = deps.cfg.launchedAt ? await deps.store.closeBefore(deps.cfg.launchedAt, PRE_LAUNCH) : 0;
  const deposits = await catchUpDeposits(deps).catch((e) => { console.error('deposit catch-up failed', e); return `error: ${e.message}`; });
  // GHL checkout payments a webhook ping missed (ghlpay.js). A GHL outage shouldn't stop the rest.
  const ghlPayments = await sweepGhlPayments(deps).catch((e) => { console.error('GHL payment sweep failed', e); return `error: ${e.message}`; });
  let retried = 0;
  for (const row of await deps.store.retryable(MAX_ATTEMPTS)) {
    await processPayment(deps, row.id);
    retried++;
  }
  const alerts = deps.cfg.alerts ? await retryAlerts(deps) : 0;
  const agreements = await retryAgreements(deps);
  // Its own failure shouldn't stop the retries above; it tries again next hour.
  const closers = await refreshClosers(deps).catch((e) => { console.error('closer refresh failed', e); return `error: ${e.message}`; });
  const missingForms = await missingFormsReport(deps).catch((e) => { console.error('missing forms report failed', e); return `error: ${e.message}`; });
  // Last: it can make many GHL calls, and must not keep the others from running.
  const spouses = await inviteSpouses(deps).catch((e) => { console.error('spouse invites failed', e); return `error: ${e.message}`; });
  return { closed, deposits, ghlPayments, retried, alerts, agreements, spouses, closers, missingForms };
}
