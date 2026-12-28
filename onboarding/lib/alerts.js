// Whop dispute, refund and cancellation alerts in Slack.
// One Slack thread per Whop payment: the first dispute, dispute alert, refund request (resolution
// center case) or refund on a payment posts a new message in the alerts channel, and everything after
// it on that payment (status changes, the dispute that follows an alert, refunds) replies in its thread.
// A refund the team makes on its own (no request in Whop) starts its own thread.
// Cancellations come from membership.updated and get one thread per membership: a cancellation
// scheduled for the end of the period, or a membership canceled now, posts; the cancellation ending
// or being taken back replies in that thread. Other membership updates (renewals, metadata) are ignored.
// Several businesses can send alerts: this client's own Whop account (api/whop/webhook) and the
// other businesses in alerts.businesses (api/whop/alerts?business=<key>). Each business has its own
// channels, and every new thread names the business. A business with two channels gets a thread in each.
import { cents, isoTime, normalizePayment } from './whop.js';

export const ALERT_EVENTS = new Set([
  'dispute_alert.created',
  'dispute.created', 'dispute.updated',
  'resolution_center_case.created', 'resolution_center_case.updated',
  'refund.created', 'refund.updated',
  'membership.updated', 'membership.deactivated',
]);
export const ALERT_MAX_ATTEMPTS = 5;

const KIND = { dispute_alert: 'dispute_alert', dispute: 'dispute', resolution_center_case: 'case', refund: 'refund', membership: 'cancel' };

// What a membership event says about cancelling: 'scheduled' (cancel at period end turned on),
// 'reversed' (turned off again), 'ended' (the membership is now canceled), or null (not about
// cancelling). Needs previous_attributes to tell a change from a renewal, so without it: null.
export function cancelChange(event) {
  const [object, action] = String(event?.type || '').split('.');
  if (object !== 'membership') return null;
  const d = event?.data || {};
  const prev = event?.previous_attributes || d.previous_attributes || null;
  if (action === 'deactivated') return d.status === 'canceled' ? 'ended' : null;
  if (action !== 'updated' || !prev) return null;
  if ('status' in prev && prev.status !== 'canceled' && d.status === 'canceled') return 'ended';
  if ('cancel_at_period_end' in prev && Boolean(prev.cancel_at_period_end) !== Boolean(d.cancel_at_period_end)) {
    return d.cancel_at_period_end ? 'scheduled' : 'reversed';
  }
  return null;
}

// Whether a Whop event is one this app posts. Membership events only when they are about cancelling.
export const isAlertEvent = (event) => ALERT_EVENTS.has(event?.type) && (!String(event.type).startsWith('membership.') || cancelChange(event) !== null);

// The fields the alerts use, whatever the Whop API version sends (ids nested or flat, money as a
// number in dollars or as { amount: "25.00" }).
export function normalizeAlert(event) {
  const [object, action] = String(event?.type || '').split('.');
  const d = event?.data || {};
  const buyer = d.buyer || d.user || d.payment?.user || {};
  const kind = KIND[object] || null;
  return {
    eventId: event?.id || null,
    type: event?.type || null,
    kind,
    action: action || null,
    id: d.id || null,
    paymentId: d.payment?.id || d.payment_id || null,
    productId: d.product_id || d.product?.id || null,
    amountCents: kind === 'cancel' ? cents(d.renewal_price) : cents(d.amount),
    currency: (kind === 'cancel' ? d.renewal_price?.currency : typeof d.amount === 'object' ? d.amount?.currency : d.currency) || 'usd',
    status: d.status || null,
    reason: d.reason || d.cancel_option || null,
    cancelNote: kind === 'cancel' ? d.cancellation_reason || null : null,
    change: cancelChange(event),
    endsAt: kind === 'cancel' ? isoTime(d.cancels_at ?? d.current_period_end) : null,
    productTitle: d.product?.title || null,
    userId: d.user_id || buyer.id || null,
    alertType: object === 'dispute_alert' ? d.type || null : null,
    outcome: d.outcome || null,
    refundBy: d.refund || null,
    autoRefunded: d.auto_refunded === true,
    failure: d.failure_message || d.failure_reason || null,
    dueAt: isoTime(d.evidence_due_at ?? d.response_due_at),
    buyerName: buyer.name || buyer.username || null,
    buyerEmail: buyer.email || null,
    previous: event?.previous_attributes || d.previous_attributes || null,
  };
}

// Threads are per payment, so an alert, its dispute and the refund land together.
// A cancellation's thread is its membership's.
export const threadKey = (a) => (a.kind === 'cancel' ? a.id : a.paymentId || a.id);

// Every business whose Whop alerts this app posts. The client's own account comes first; its events
// are stored under the client, each other business's under its key.
export function alertSources(cfg) {
  const a = cfg.alerts;
  if (!a) return [];
  return [
    { key: cfg.client, name: a.name || cfg.displayName || null, channels: a.slackChannels, secretEnv: cfg.whop.webhookSecretEnv, own: true },
    ...(a.businesses || []).map((b) => ({ key: b.key, name: b.name, channels: b.slackChannels, secretEnv: b.webhookSecretEnv, own: false })),
  ];
}

// The deps for one business: its own store (events and threads) and channels.
export function sourceDeps(deps, source) {
  return { ...deps, source, store: source.own ? deps.store : deps.storeFor(source.key) };
}

const sourceOf = (deps) => deps.source || alertSources(deps.cfg)[0];

const ALERT_TYPE = {
  early_fraud_warning: 'Early fraud warning',
  dispute_alert: 'Dispute alert',
  rapid_dispute_resolution: 'Rapid dispute resolution',
};
const TITLE = { dispute: 'Dispute (chargeback)', case: 'Refund request', refund: 'Refund' };
const CANCEL_TITLE = { scheduled: 'Cancellation (at end of period)', ended: 'Cancellation', reversed: 'Cancellation taken back' };
const title = (a) => (a.kind === 'dispute_alert' ? ALERT_TYPE[a.alertType] || 'Dispute alert'
  : a.kind === 'cancel' ? CANCEL_TITLE[a.change] || 'Cancellation' : TITLE[a.kind]);

// "needs_response" -> "Needs response"
const words = (s) => (s ? String(s).replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) : null);
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const money = (c, currency) => (c == null ? null
  : new Intl.NumberFormat('en-US', { style: 'currency', currency: String(currency || 'usd').toUpperCase() }).format(c / 100));
const when = (iso, tz) => new Intl.DateTimeFormat('en-US', {
  timeZone: tz, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
}).format(new Date(iso));
const day = (iso, tz) => new Intl.DateTimeFormat('en-US', { timeZone: tz, month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(iso));
const line = (...parts) => parts.filter(Boolean).join(' · ');

// What we know about the payment from our own records (every payment.succeeded is stored).
// A cancellation has no payment id: its buyer comes from the latest stored payment on the membership
// (or by the same Whop user). Only this client's own Whop payments are stored, so other businesses' get {}.
export async function paymentInfo(deps, paymentId, a = null) {
  if (deps.source && !deps.source.own) return {};
  const row = a?.kind === 'cancel'
    ? await deps.store.paymentForMembership?.(a.id, a.userId).catch((e) => { console.error('payment for membership failed', e); return null; })
    : paymentId ? await deps.store.get(paymentId).catch(() => null) : null;
  if (!row) return {};
  const raw = typeof row.raw === 'string' ? JSON.parse(row.raw) : row.raw;
  const p = raw ? normalizePayment(raw) : {};
  const program = deps.cfg.programs.find((x) => x.key === row.program_key);
  return { name: row.name || p.name, email: row.email || p.email, product: program?.name || p.productTitle, paidCents: row.amount_cents ?? p.amountCents, paidAt: row.paid_at || p.paidAt };
}

// The full details, for the message that starts a thread (and a dispute that follows an alert).
function details(a, info, tz) {
  if (a.kind === 'cancel') return cancelDetails(a, tz, info);
  const who = line(a.buyerName || info.name ? esc(a.buyerName || info.name) : null, a.buyerEmail || info.email ? esc(a.buyerEmail || info.email) : null);
  const paid = info.paidCents != null ? `paid ${money(info.paidCents, a.currency)}${info.paidAt ? ` on ${day(info.paidAt, tz)}` : ''}` : null;
  return [
    who || null,
    line(info.product ? esc(info.product) : null, paid),
    line(a.reason ? `Reason: ${words(a.reason)}` : null, a.status ? `Status: ${words(a.status)}` : null),
    a.autoRefunded ? 'Whop refunded this payment automatically' : null,
    a.dueAt ? `${a.kind === 'dispute' ? 'Evidence' : 'Response'} due ${when(a.dueAt, tz)}` : null,
    `Whop: ${line(a.id, a.paymentId)}`,
  ].filter(Boolean).join('\n');
}

// Whop's membership event names no buyer (seller-side reads leave member empty), only the user id.
// The buyer is named when this app stored a payment on the membership (info, from paymentInfo).
function cancelDetails(a, tz, info = {}) {
  const ends = a.endsAt ? `${a.change === 'ended' ? 'Access ended' : 'Access ends'} ${day(a.endsAt, tz)}` : null;
  const paid = info.paidCents != null ? `last paid ${money(info.paidCents, a.currency)}${info.paidAt ? ` on ${day(info.paidAt, tz)}` : ''}` : null;
  return [
    line(info.name ? esc(info.name) : null, info.email ? esc(info.email) : null) || null,
    line(a.productTitle ? esc(a.productTitle) : null, a.amountCents ? `renews at ${money(a.amountCents, a.currency)}` : null, paid),
    line(a.reason ? `Reason: ${words(a.reason)}` : null, a.cancelNote ? `"${esc(a.cancelNote)}"` : null),
    a.change === 'ended' ? 'Canceled now' : ends,
    `Whop: ${line(a.id, a.userId)}`,
  ].filter(Boolean).join('\n');
}

// name: the business, so a channel shared by several businesses shows whose alert it is.
export function rootText(a, info, tz, name = null) {
  const head = `${name ? `${esc(name)}: ` : ''}New ${title(a).toLowerCase()}`;
  const amount = a.kind === 'cancel' ? '' : money(a.amountCents, a.currency) || '';
  return `*${head}* ${amount}`.trim() + `\n${details(a, info, tz)}`;
}

// Statuses where the team has to respond (the due date matters).
const NEEDS_US = /needs_response|awaiting_merchant/;

export function replyText(a, info, tz) {
  const amount = money(a.amountCents, a.currency);
  if (a.kind === 'cancel') {
    if (a.change === 'reversed') return '*Cancellation taken back* · The membership renews as normal';
    if (a.change === 'ended') return '*Membership canceled* · Access ended';
    return `*Cancellation scheduled* · ${cancelDetails(a, tz).split('\n').slice(0, -1).join(' · ')}`;
  }
  if (a.kind === 'refund') {
    const head = a.action === 'created' ? `Refund ${a.status === 'succeeded' ? 'issued' : 'started'}` : 'Refund update';
    return line(`*${head}* ${amount || ''}`.trim(), a.status ? `Status: ${words(a.status)}` : null, a.reason ? `Reason: ${words(a.reason)}` : null, a.failure ? esc(a.failure) : null);
  }
  if (a.action === 'created') return `*${title(a)} opened* ${amount || ''}`.trim() + `\n${details(a, info, tz)}`;
  // An update: say what changed.
  const was = a.previous?.status && a.previous.status !== a.status ? ` (was ${words(a.previous.status)})` : '';
  const closed = a.outcome ? line(`Outcome: ${words(a.outcome)}`, a.refundBy && a.refundBy !== 'none' ? `Refunded by ${a.refundBy}` : null) : null;
  return line(`*${title(a)} update*`, a.status ? `Status: ${words(a.status)}${was}` : null, closed,
    a.dueAt && NEEDS_US.test(a.status || '') ? `Due ${when(a.dueAt, tz)}` : null);
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// A payment's thread in one channel. Threads started before a business could have two channels
// are stored under the bare payment key and still count for the channel they are in.
async function findThread(store, key, channel) {
  const thread = await store.alertThread(`${key}@${channel}`);
  if (thread) return thread;
  const legacy = await store.alertThread(key);
  return legacy?.channel === channel ? legacy : null;
}

// The payment's thread in a channel once its first message is posted. Waits up to ~10 s when another
// event on the same payment is posting that message right now.
async function postedThread(deps, key, channel) {
  let thread = await findThread(deps.store, key, channel);
  for (let i = 0; thread && !thread.ts && i < 10; i++) {
    await wait(deps.pollMs ?? 1000);
    thread = await findThread(deps.store, key, channel);
  }
  return thread?.ts ? thread : null;
}

// Posts one event in one channel. Returns the message ts, or null when it doesn't post there.
async function postIn(deps, a, info, channel) {
  const { store, slack } = deps;
  const tz = deps.cfg.timezone;
  const key = threadKey(a);
  const claimKey = `${key}@${channel}`;
  let thread = await postedThread(deps, key, channel);
  // Taking back a cancellation nobody saw posted is not news.
  if (!thread && a.kind === 'cancel' && a.change === 'reversed') return null;
  if (!thread && (await store.claimAlertThread(claimKey, channel))) {
    try {
      const ts = await slack.post({ channel, text: rootText(a, info, tz, sourceOf(deps).name) });
      await store.setAlertThreadTs(claimKey, ts);
      return ts;
    } catch (e) {
      await store.releaseAlertThread(claimKey);
      throw e;
    }
  }
  // Another event claimed the thread first: reply under it once it is posted.
  thread ??= await postedThread(deps, key, channel);
  if (!thread) throw new Error(`the first message for ${key} in ${channel} isn't posted yet`);
  return slack.post({ channel, text: replyText(a, info, tz), threadTs: thread.ts });
}

// Posts one stored event in each of its business's channels. Status: posted | skipped | error
// (retried by the hourly cron). A channel it already went to is not posted again on a retry.
export async function processAlert(deps, eventId) {
  const { store } = deps;
  const row = await store.alertEvent(eventId);
  if (!row || ['posted', 'skipped'].includes(row.status)) return row?.status || null;
  const a = normalizeAlert(typeof row.raw === 'string' ? JSON.parse(row.raw) : row.raw);
  let info;
  let posted = false;
  let failure = null;
  for (const channel of sourceOf(deps).channels) {
    try {
      const done = await store.alertPost(eventId, channel);
      if (done) { posted ||= Boolean(done.ts); continue; }
      info ??= await paymentInfo(deps, a.paymentId, a);
      const ts = await postIn(deps, a, info, channel);
      await store.markAlertPost(eventId, channel, ts);
      posted ||= Boolean(ts);
    } catch (e) {
      failure ??= e;
    }
  }
  if (failure) {
    await store.updateAlertEvent(eventId, { status: 'error', error: String(failure.message || failure).slice(0, 500), attempts: (row.attempts || 0) + 1 });
    throw failure;
  }
  const status = posted ? 'posted' : 'skipped';
  console.log(`alert ${eventId} (${a.kind}, payment ${a.paymentId || '?'}): ${status}`);
  await store.updateAlertEvent(eventId, { status, error: null });
  return status;
}

// Hourly, for every business: events whose post failed, oldest first so threads start with the first event.
export async function retryAlerts(deps) {
  let retried = 0;
  for (const source of alertSources(deps.cfg)) {
    const d = sourceDeps(deps, source);
    for (const row of await d.store.retryableAlerts(ALERT_MAX_ATTEMPTS)) {
      await processAlert(d, row.id).catch((e) => console.error(e));
      retried++;
    }
  }
  return retried;
}

// A sample thread (refund request, then its update) posted by the real bot, to show the channel
// what alerts look like and that Slack is wired up. Example data only; nothing is stored. Goes to each
// of the business's channels, or only to `channel` when it is one of them. Returns { channel: ts }.
export async function sendTestAlert(deps, channel = null) {
  const { cfg, slack } = deps;
  const source = sourceOf(deps);
  const channels = channel ? source.channels.filter((c) => c === channel) : source.channels;
  if (!channels.length) throw new Error(`${channel} isn't one of ${source.name || source.key}'s alert channels`);
  const tz = cfg.timezone;
  const due = new Date(Date.now() + 3 * 86_400_000).toISOString();
  const data = { id: 'reso_example', amount: 3500, currency: 'usd', reason: 'product_unacceptable', status: 'awaiting_merchant',
    response_due_at: due, payment: { id: 'pay_example' }, buyer: { name: 'Jane Example', email: 'jane@example.com' } };
  const info = !source.own ? {} : { product: cfg.programs[0]?.name, paidCents: 350000, paidAt: new Date(Date.now() - 5 * 86_400_000).toISOString() };
  const created = normalizeAlert({ type: 'resolution_center_case.created', data });
  const updated = normalizeAlert({ type: 'resolution_center_case.updated', data: { ...data, status: 'under_review' }, previous_attributes: { status: 'awaiting_merchant' } });
  const note = '_Test alert with example data. No action needed._';
  const posted = {};
  for (const c of channels) {
    const ts = await slack.post({ channel: c, text: `${note}\n${rootText(created, info, tz, source.name)}` });
    await slack.post({ channel: c, threadTs: ts, text: `${note}\n${replyText(updated, info, tz)}` });
    posted[c] = ts;
  }
  return posted;
}
