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

// The closer on a deal: the write-once Closer field, else the deal owner unless the owner is an
// onboarding/support user (the handoff moves ownership to them). null when neither applies.
export async function pickCloser(deps, deal) {
  const { cfg, ghl } = deps;
  const users = await ghl.users();
  const value = fieldValue(deal, cfg.ghl.fields.closer);
  if (value) {
    const v = String(value).trim().toLowerCase();
    const u = users.find((x) => x.id === value || (x.email || '').toLowerCase() === v);
    if (u) return u.id;
  }
  const owner = deal?.assignedTo;
  if (owner && !cfg.ghl.notClosers.includes(owner) && users.some((u) => u.id === owner)) return owner;
  return null;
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

    const closerId = deal ? await pickCloser(deps, deal) : null;
    if (deal && !closerId) reason = 'No closer on the deal (Closer field empty and the owner is not a closer)';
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

function dealView(deps, d, users) {
  const f = deps.cfg.ghl.fields;
  return {
    id: d.id, name: d.name, status: d.status, value: d.monetaryValue ?? null,
    owner: userName(users, d.assignedTo),
    closerLocked: Boolean(fieldValue(d, f.closer)),
    prefill: {
      program: fieldValue(d, f.program), paymentType: fieldValue(d, f.paymentType),
      spouseName: fieldValue(d, f.spouseName), spouseEmail: fieldValue(d, f.spouseEmail), spousePhone: fieldValue(d, f.spousePhone),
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
  const closerId = row.closer_user_id || (deal ? await pickCloser(deps, deal) : null);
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
    spouseFromCheckout: {
      name: meta.spouse_name || meta.second_parent_name || null,
      email: meta.spouse_email || meta.second_parent_email || null,
      phone: meta.spouse_phone || meta.second_parent_phone || null,
    },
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

export async function dealsForClient(deps, contactId) {
  const users = await deps.ghl.users();
  const deals = await deps.ghl.salesDeals(contactId);
  return Promise.all(deals.map(async (d) => ({ ...dealView(deps, d, users), closerId: await pickCloser(deps, d) })));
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

  const spouse = { name: String(body.spouseName || '').trim(), email: String(body.spouseEmail || '').trim().toLowerCase(), phone: String(body.spousePhone || '').trim() };
  if (!body.noSpouse) {
    if (!spouse.name) errors.push("Enter the second parent's name, or tick \"No second parent\".");
    if (!EMAIL.test(spouse.email)) errors.push("Enter the second parent's email, or tick \"No second parent\".");
  }

  const plan = checkPlan({ rows: body.rows, totalCents: toCents(body.total), paidCents: payment.amountCents, intervals: cfg.intervals || [] });
  errors.push(...plan.errors);

  let deal = null;
  if (body.dealId) {
    deal = await ghl.opportunity(body.dealId).catch(() => null);
    if (!deal || deal.contactId !== body.contactId || deal.pipelineId !== cfg.ghl.salesPipelineId) errors.push("That deal isn't this client's deal in the Catalyst Pipeline.");
  }
  const existingCloser = deal ? fieldValue(deal, f.closer) : null;
  const closer = users.find((u) => u.id === body.closerId);
  if (!existingCloser && !closer) errors.push('Pick the closer.');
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
  if (!body.noSpouse) { put('spouseName', spouse.name); put('spouseEmail', spouse.email); put('spousePhone', spouse.phone); }
  // Write-once: never overwrite a closer already recorded on the deal.
  if (!existingCloser) put('closer', cfg.ghl.closerFieldFormat === 'userId' ? closer.id : (closer.email || '').toLowerCase());
  if (f.cashCollected && fieldValue(deal, f.cashCollected) == null && payment.amountCents) put('cashCollected', dollars(payment.amountCents));

  await ghl.updateOpportunity(deal.id, {
    pipelineId: cfg.ghl.salesPipelineId,
    pipelineStageId: cfg.ghl.stages.wonPendingContract,
    monetaryValue: dollars(plan.totalCents),
    customFields,
  });

  const closerName = existingCloser || userName(users, closer.id);
  const note = [
    `Closer form submitted (onboarding app).`,
    `Program: ${program.name}. Payment type: ${body.paymentType}. Plan: ${planLabel(plan.rows)}.`,
    terms,
    body.noSpouse ? 'No second parent.' : `Second parent: ${spouse.name}, ${spouse.email}${spouse.phone ? `, ${spouse.phone}` : ''}.`,
    `Closer: ${closerName}. Whop payment ${payment.id}.`,
  ].join('\n');
  await ghl.addNote(body.contactId, note).catch((e) => console.error('note failed', e));

  const submission = {
    contactId: body.contactId, dealId: deal.id, programKey: program.key, paymentType: body.paymentType,
    rows: plan.rows, totalCents: plan.totalCents, terms, spouse: body.noSpouse ? null : spouse,
    closer: closerName, by: body.submittedBy || null, warnings: plan.warnings,
  };
  await store.update(paymentId, {
    status: 'submitted', submitted_at: new Date(now(deps)).toISOString(), submission,
    contact_id: body.contactId, deal_id: deal.id, program_key: program.key, closer_user_id: existingCloser ? row.closer_user_id : closer.id,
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
