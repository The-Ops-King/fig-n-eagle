// Orchestration. Every function takes `deps` = { cfg, ghl, slack, store, baseUrl, now, secret }
// so tests can run it against fakes.
import { normalizePayment, isFirstPayment, programFor } from './whop.js';
import { fieldValue, contactIdFromUrl, contactName } from './ghl.js';
import { checkPlan, termsText, money, toCents, planLabel } from './terms.js';
import { makeToken } from './token.js';
import { formBlocks } from './slack.js';
import { workingMsBetween, endOfNextBusinessDay, formatDateTime } from './time.js';

export const MAX_ATTEMPTS = 5;
const HOUR = 3_600_000;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const now = (deps) => (deps.now ? deps.now() : Date.now());
const parseRaw = (row) => (typeof row.raw === 'string' ? JSON.parse(row.raw) : row.raw);
export const formUrl = (deps, paymentId) =>
  `${deps.baseUrl}/api/form?t=${encodeURIComponent(makeToken(paymentId, { secret: deps.secret, now: now(deps) }))}`;

// ---------------------------------------------------------------- people

// Appointment states that never happened.
const DEAD_APPOINTMENT = new Set(['cancelled', 'invalid']);
// A call booked this soon after the payment still counts (GHL times can lack an offset).
const APPOINTMENT_GRACE_MS = 12 * 3600e3;

// Who closed the sale, the same way Catalyst credits it: the owner of the client's last closer
// appointment before the payment (not cancelled, not an onboarding/support user, on a closer
// calendar when ghl.closerCalendarIds is set). The deal owner is only a fallback, because the
// onboarding handoff reassigns it. null when neither gives a closer.
export async function pickCloser(deps, { contactId, deal = null, before = null } = {}) {
  const { cfg, ghl } = deps;
  const users = await ghl.users();
  const isCloser = (id) => Boolean(id) && !cfg.ghl.notClosers.includes(id) && users.some((u) => u.id === id);
  const calendars = cfg.ghl.closerCalendarIds?.length ? new Set(cfg.ghl.closerCalendarIds) : null;
  const cutoff = (before ? Date.parse(before) : now(deps)) + APPOINTMENT_GRACE_MS;
  const id = contactId || deal?.contactId;
  if (id) {
    const appts = await ghl.contactAppointments(id).catch((e) => { console.error('appointments failed', e); return []; });
    const last = appts
      .filter((a) => !DEAD_APPOINTMENT.has(String(a.appointmentStatus || '').toLowerCase()))
      .filter((a) => !calendars || calendars.has(a.calendarId))
      .filter((a) => isCloser(a.assignedUserId))
      .map((a) => ({ a, t: Date.parse(a.startTime) }))
      .filter(({ t }) => Number.isFinite(t) && t <= cutoff)
      .sort((x, y) => y.t - x.t)[0];
    if (last) return last.a.assignedUserId;
  }
  return isCloser(deal?.assignedTo) ? deal.assignedTo : null;
}

// Slack user id for a GHL user: config override first, then the same email in Slack.
export async function slackIdFor(deps, ghlUserId) {
  const { cfg, ghl, slack } = deps;
  if (!ghlUserId) return null;
  if (cfg.slack.slackUserIds?.[ghlUserId]) return cfg.slack.slackUserIds[ghlUserId];
  const u = (await ghl.users()).find((x) => x.id === ghlUserId);
  return u?.email ? slack.userIdByEmail(u.email) : null;
}

const userName = (users, id) => {
  const u = users.find((x) => x.id === id);
  return u ? (u.name || [u.firstName, u.lastName].filter(Boolean).join(' ') || u.email) : null;
};

// ---------------------------------------------------------------- workflow 1: payment received

// Handles one stored payment. Safe to call again: it only acts on rows still 'received' or 'error'.
export async function processPayment(deps, paymentId) {
  const { cfg, ghl, slack, store } = deps;
  const row = await store.get(paymentId);
  if (!row || !['received', 'error'].includes(row.status)) return { skipped: true };
  const attempts = (row.attempts || 0) + 1;
  await store.update(paymentId, { attempts });
  try {
    const payment = normalizePayment(parseRaw(row));
    if (!isFirstPayment(payment, cfg.whop.firstPaymentReasons)) {
      await store.update(paymentId, { status: 'ignored', reason: `Not a first payment (billing_reason ${payment.billingReason || 'missing'})` });
      return { ignored: true };
    }
    const program = programFor(cfg, payment);
    if (!program) {
      await store.update(paymentId, { status: 'ignored', reason: `Not a high-ticket product (${payment.productIds.join(', ') || 'no product id'})` });
      return { ignored: true };
    }

    const contact = await ghl.contactByEmail(payment.email);
    const deals = contact ? await ghl.salesDeals(contact.id) : [];
    const deal = deals.length === 1 ? deals[0] : null;
    let reason = null;
    if (!payment.email) reason = 'Whop sent no email for this buyer';
    else if (!contact) reason = `No GHL contact with the email ${payment.email}`;
    else if (!deals.length) reason = 'The contact has no open or won deal in the Catalyst Pipeline';
    else if (deals.length > 1) reason = `The contact has ${deals.length} live deals in the Catalyst Pipeline`;

    if (deal) {
      const other = await store.formForDeal(deal.id, paymentId);
      if (other) {
        await store.update(paymentId, { status: 'duplicate', program_key: program.key, contact_id: contact.id, deal_id: deal.id,
          reason: `A form was already sent for this deal (payment ${other.id})` });
        return { duplicate: true };
      }
    }

    const closerId = contact ? await pickCloser(deps, { contactId: contact.id, deal, before: payment.paidAt }) : null;
    if (contact && !closerId) reason = 'No closer found (no closer appointment, and the deal owner is not a closer)';
    const slackId = closerId ? await slackIdFor(deps, closerId) : null;
    if (closerId && !slackId) reason = 'The closer has no Slack account with their GHL email';

    const url = formUrl(deps, paymentId);
    const who = `*${payment.name || payment.email || 'A buyer'}*`;
    const paid = `${money(payment.amountCents || 0)} for ${program.name}`;
    let notify = null;
    if (slackId && !reason) {
      await slack.dm(slackId, `${who} just paid ${paid}. Fill in the closer form so we can send the agreement.`,
        formBlocks(`${who} just paid ${paid}.\nFill in the closer form so we can send the agreement.`, url));
      notify = slackId;
    } else {
      const text = `${who} (${payment.email || 'no email'}) paid ${paid}, but the form couldn't go to a closer: ${reason}.\nWhoever closed this: open the form, pick the client and closer, and submit.`;
      const channel = cfg.slack.exceptionsChannelId;
      if (channel) await slack.post(channel, text, formBlocks(text, url));
      else await slack.dm(cfg.slack.manager.slackUserId, text, formBlocks(text, url));
    }
    await store.update(paymentId, {
      status: 'sent', error: null, reason, program_key: program.key,
      contact_id: contact?.id || null, deal_id: deal?.id || null, closer_user_id: closerId, notify_slack_id: notify,
      form_sent_at: new Date(now(deps)).toISOString(),
    });
    if (deal && cfg.ghl.fields.formLink) {
      await ghl.updateOpportunity(deal.id, { customFields: { [cfg.ghl.fields.formLink]: url } }).catch((e) => console.error('form link write failed', e));
    }
    return { sent: true, notify, reason };
  } catch (e) {
    console.error('processPayment failed', paymentId, e);
    await store.update(paymentId, { status: 'error', error: String(e.message || e).slice(0, 1000) });
    if (attempts >= MAX_ATTEMPTS) {
      await slack.dm(cfg.slack.manager.slackUserId, `Onboarding: payment ${paymentId} failed ${attempts} times and needs a look: ${e.message}`).catch(() => {});
    }
    return { error: e.message };
  }
}

// ---------------------------------------------------------------- workflow 2: the closer form

const contactView = (c, ghl) => c && ({
  id: c.id, name: contactName(c), email: c.email || null, phone: c.phone || null, url: ghl.contactUrl(c.id),
});

// The second parent as already saved on the contact (Partner First/Last Name, Email, Phone).
function partnerOf(cfg, contact) {
  const cf = cfg.ghl.contactFields || {};
  return {
    firstName: fieldValue(contact, cf.partnerFirstName), lastName: fieldValue(contact, cf.partnerLastName),
    email: fieldValue(contact, cf.partnerEmail), phone: fieldValue(contact, cf.partnerPhone),
  };
}

function dealView(deps, d, users) {
  const f = deps.cfg.ghl.fields;
  return {
    id: d.id, name: d.name, status: d.status, value: d.monetaryValue ?? null,
    owner: userName(users, d.assignedTo),
    prefill: {
      programKey: deps.cfg.programs.find((p) => p.name === fieldValue(d, f.program))?.key || null,
      paymentType: fieldValue(d, f.paymentType),
      total: Number(d.monetaryValue) > 0 ? Number(d.monetaryValue) : null,
    },
  };
}

// Everything the form page needs to render, for one payment.
export async function formState(deps, paymentId) {
  const { cfg, ghl, store } = deps;
  const row = await store.get(paymentId);
  if (!row) return null;
  const payment = normalizePayment(parseRaw(row));
  const users = await ghl.users();
  const contact = row.contact_id ? await ghl.contact(row.contact_id) : null;
  const deals = contact ? await ghl.salesDeals(contact.id) : [];
  const deal = deals.find((d) => d.id === row.deal_id) || (deals.length === 1 ? deals[0] : null);
  const closerId = row.closer_user_id || (contact ? await pickCloser(deps, { contactId: contact.id, deal, before: payment.paidAt }) : null);
  const meta = payment.metadata || {};
  return {
    status: row.status,
    submitted: row.status === 'submitted' ? { at: row.submitted_at, ...(typeof row.submission === 'string' ? JSON.parse(row.submission) : row.submission) } : null,
    payment: {
      id: payment.id, name: payment.name, email: payment.email, phone: payment.phone,
      amountCents: payment.amountCents, paidAt: payment.paidAt, product: payment.productTitle,
    },
    programKey: row.program_key || programFor(cfg, payment)?.key || null,
    contact: contactView(contact, ghl),
    deals: deals.map((d) => dealView(deps, d, users)),
    dealId: deal?.id || null,
    closerId,
    // Contact's saved partner first, then anything checkout put in the payment metadata.
    partner: (() => {
      const saved = contact ? partnerOf(cfg, contact) : {};
      return {
        firstName: saved.firstName || meta.partner_first_name || meta.spouse_first_name || null,
        lastName: saved.lastName || meta.partner_last_name || meta.spouse_last_name || null,
        email: saved.email || meta.partner_email || meta.spouse_email || null,
        phone: saved.phone || meta.partner_phone || meta.spouse_phone || null,
      };
    })(),
    options: {
      programs: cfg.programs.map((p) => ({ key: p.key, name: p.name, presets: p.presets })),
      paymentTypes: cfg.paymentTypes,
      intervals: cfg.intervals || [],
      closers: users.filter((u) => !cfg.ghl.notClosers.includes(u.id))
        .map((u) => ({ id: u.id, name: userName(users, u.id) }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    },
  };
}

// "Wrong client?": a pasted GHL contact link, an email, or a name.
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
  const [users, deals, contact] = await Promise.all([deps.ghl.users(), deps.ghl.salesDeals(contactId), deps.ghl.contact(contactId)]);
  return {
    deals: deals.map((d) => dealView(deps, d, users)),
    closerId: await pickCloser(deps, { contactId, deal: deals[0] || null }),
    partner: contact ? partnerOf(deps.cfg, contact) : {},
  };
}

export class FormError extends Error {
  constructor(errors, status = 400) {
    super(errors.join(' '));
    this.errors = errors;
    this.status = status;
  }
}

// Validates the closer's answers, writes them to the deal and moves it to "Won Pending Contract",
// which starts the GHL workflow that sends the agreement.
export async function submitForm(deps, paymentId, body) {
  const { cfg, ghl, store } = deps;
  const f = cfg.ghl.fields;
  const row = await store.get(paymentId);
  if (!row) throw new FormError(['This form no longer exists.'], 404);
  if (row.status === 'submitted') throw new FormError(['This form was already submitted.'], 409);
  if (!['sent', 'error', 'received'].includes(row.status)) throw new FormError([`This payment doesn't need a form (${row.reason || row.status}).`], 409);
  const missing = ['paymentTerms', 'program'].filter((k) => !f[k]);
  if (missing.length) throw new FormError([`The app isn't fully set up yet (deal field ids missing: ${missing.join(', ')}).`], 500);

  const errors = [];
  const payment = normalizePayment(parseRaw(row));
  const program = cfg.programs.find((p) => p.key === body.programKey);
  if (!program) errors.push('Pick the program.');
  if (!cfg.paymentTypes.includes(body.paymentType)) errors.push('Pick the payment type.');
  const users = await ghl.users();
  if (!body.contactId) errors.push('Pick the client.');
  if (!body.dealId) errors.push('Pick the deal.');

  const trim = (x) => String(x || '').trim();
  const partner = { firstName: trim(body.partnerFirstName), lastName: trim(body.partnerLastName), email: trim(body.partnerEmail).toLowerCase(), phone: trim(body.partnerPhone) };
  if (!body.noPartner) {
    if (!partner.firstName) errors.push("Enter the second parent's first name, or tick \"No second parent\".");
    if (!EMAIL.test(partner.email)) errors.push("Enter the second parent's email, or tick \"No second parent\".");
  }

  const plan = checkPlan({ rows: body.rows, totalCents: toCents(body.total), paidCents: payment.amountCents, intervals: cfg.intervals || [] });
  errors.push(...plan.errors);

  let deal = null;
  if (body.dealId) {
    deal = await ghl.opportunity(body.dealId).catch(() => null);
    if (!deal || deal.contactId !== body.contactId || deal.pipelineId !== cfg.ghl.salesPipelineId) errors.push("That deal isn't this client's deal in the Catalyst Pipeline.");
  }
  const closer = users.find((u) => u.id === body.closerId);
  if (!closer) errors.push('Pick the closer.');
  if (errors.length) throw new FormError(errors);

  if (deal.id !== row.deal_id) {
    const other = await store.formForDeal(deal.id, paymentId);
    if (other?.status === 'submitted') throw new FormError(['A form was already submitted for this deal.'], 409);
  }

  const terms = termsText({ rows: plan.rows, totalCents: plan.totalCents, firstPaidAt: payment.paidAt, timeZone: cfg.timezone });
  const dollars = (c) => Math.round(c) / 100;
  const customFields = {};
  const put = (key, value) => { if (f[key]) customFields[f[key]] = value; };
  put('program', program.name);
  put('paymentType', body.paymentType);
  put('paymentTerms', terms);
  put('paymentPlan', JSON.stringify(plan.rows));
  put('totalInvestment', dollars(plan.totalCents));
  if (f.cashCollected && fieldValue(deal, f.cashCollected) == null && payment.amountCents) put('cashCollected', dollars(payment.amountCents));

  await ghl.updateOpportunity(deal.id, {
    pipelineId: cfg.ghl.salesPipelineId,
    pipelineStageId: cfg.ghl.stages.wonPendingContract,
    monetaryValue: dollars(plan.totalCents),
    customFields,
  });

  // The second parent lives on the contact (Partner fields), where the onboarding invites read it.
  if (!body.noPartner) {
    const cf = cfg.ghl.contactFields || {};
    const contactFields = {};
    const putC = (key, value) => { if (cf[key] && value) contactFields[cf[key]] = value; };
    putC('partnerFirstName', partner.firstName); putC('partnerLastName', partner.lastName);
    putC('partnerEmail', partner.email); putC('partnerPhone', partner.phone);
    await ghl.updateContact(body.contactId, { customFields: contactFields });
  }

  const closerName = userName(users, closer.id);
  const note = [
    `Closer form submitted (onboarding app).`,
    `Program: ${program.name}. Payment type: ${body.paymentType}. Plan: ${planLabel(plan.rows)}.`,
    terms,
    body.noPartner ? 'No second parent.' : `Second parent: ${[partner.firstName, partner.lastName].filter(Boolean).join(' ')}, ${partner.email}${partner.phone ? `, ${partner.phone}` : ''}.`,
    `Closer: ${closerName}. Whop payment ${payment.id}.`,
  ].join('\n');
  await ghl.addNote(body.contactId, note).catch((e) => console.error('note failed', e));

  const submission = {
    contactId: body.contactId, dealId: deal.id, programKey: program.key, paymentType: body.paymentType,
    rows: plan.rows, totalCents: plan.totalCents, terms, partner: body.noPartner ? null : partner,
    closer: closerName, by: body.submittedBy || null, warnings: plan.warnings,
  };
  await store.update(paymentId, {
    status: 'submitted', submitted_at: new Date(now(deps)).toISOString(), submission,
    contact_id: body.contactId, deal_id: deal.id, program_key: program.key, closer_user_id: closer.id,
  });
  return { ok: true, terms, warnings: plan.warnings };
}

// ---------------------------------------------------------------- workflow 5: retries and nudges

export async function runCron(deps) {
  const { cfg, slack, store } = deps;
  const t = now(deps);
  const out = { retried: 0, nudged: 0, escalated: 0 };
  for (const row of await store.retryable(MAX_ATTEMPTS)) {
    await processPayment(deps, row.id);
    out.retried++;
  }
  const manager = cfg.slack.manager.slackUserId;
  for (const row of await store.openForms()) {
    const sent = Date.parse(row.form_sent_at);
    if (!Number.isFinite(sent)) continue;
    const label = `*${row.name || row.email || row.id}*`;
    const url = formUrl(deps, row.id);
    if (!row.nudged_at && workingMsBetween(sent, t, cfg.businessHours, cfg.timezone) >= (cfg.nudge?.afterWorkingHours ?? 3) * HOUR) {
      const to = row.notify_slack_id || manager;
      const text = `Reminder: the closer form for ${label} is still open. The agreement can't go out until it's submitted.`;
      await slack.dm(to, text, formBlocks(text, url));
      await store.update(row.id, { nudged_at: new Date(t).toISOString() });
      out.nudged++;
    } else if (row.nudged_at && !row.escalated_at && t >= endOfNextBusinessDay(sent, cfg.businessHours, cfg.timezone)) {
      const sentTo = row.notify_slack_id ? `<@${row.notify_slack_id}>` : 'the team';
      const text = `${label} paid, and the closer form sent to ${sentTo} on ${formatDateTime(sent, cfg.timezone)} still isn't filled in. No agreement has gone out.`;
      await slack.dm(manager, text, formBlocks(text, url));
      await store.update(row.id, { escalated_at: new Date(t).toISOString() });
      out.escalated++;
    }
  }
  return out;
}
