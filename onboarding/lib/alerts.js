// Whop dispute and refund-request alerts in Slack.
// One Slack thread per Whop payment: the first dispute, dispute alert or refund request (resolution
// center case) on a payment posts a new message in the alerts channel, and everything after it on
// that payment (status changes, the dispute that follows an alert, refunds) replies in its thread.
// A refund with no thread yet (the team refunding on its own) doesn't post.
import { cents, isoTime, normalizePayment } from './whop.js';

export const ALERT_EVENTS = new Set([
  'dispute_alert.created',
  'dispute.created', 'dispute.updated',
  'resolution_center_case.created', 'resolution_center_case.updated',
  'refund.created', 'refund.updated',
]);
export const ALERT_MAX_ATTEMPTS = 5;

const KIND = { dispute_alert: 'dispute_alert', dispute: 'dispute', resolution_center_case: 'case', refund: 'refund' };

// The fields the alerts use, whatever the Whop API version sends (ids nested or flat, money as a
// number in dollars or as { amount: "25.00" }).
export function normalizeAlert(event) {
  const [object, action] = String(event?.type || '').split('.');
  const d = event?.data || {};
  const buyer = d.buyer || d.user || {};
  return {
    eventId: event?.id || null,
    type: event?.type || null,
    kind: KIND[object] || null,
    action: action || null,
    id: d.id || null,
    paymentId: d.payment?.id || d.payment_id || null,
    productId: d.product_id || d.product?.id || null,
    amountCents: cents(d.amount),
    currency: (typeof d.amount === 'object' ? d.amount?.currency : d.currency) || 'usd',
    status: d.status || null,
    reason: d.reason || null,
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
export const threadKey = (a) => a.paymentId || a.id;

const ALERT_TYPE = {
  early_fraud_warning: 'Early fraud warning',
  dispute_alert: 'Dispute alert',
  rapid_dispute_resolution: 'Rapid dispute resolution',
};
const TITLE = { dispute: 'Dispute (chargeback)', case: 'Refund request', refund: 'Refund' };
const title = (a) => (a.kind === 'dispute_alert' ? ALERT_TYPE[a.alertType] || 'Dispute alert' : TITLE[a.kind]);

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
export async function paymentInfo(deps, paymentId) {
  const row = paymentId ? await deps.store.get(paymentId).catch(() => null) : null;
  if (!row) return {};
  const raw = typeof row.raw === 'string' ? JSON.parse(row.raw) : row.raw;
  const p = raw ? normalizePayment(raw) : {};
  const program = deps.cfg.programs.find((x) => x.key === row.program_key);
  return { name: row.name || p.name, email: row.email || p.email, product: program?.name || p.productTitle, paidCents: row.amount_cents ?? p.amountCents, paidAt: row.paid_at || p.paidAt };
}

// The full details, for the message that starts a thread (and a dispute that follows an alert).
function details(a, info, tz) {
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

export function rootText(a, info, tz) {
  return `*New ${title(a).toLowerCase()}* ${money(a.amountCents, a.currency) || ''}`.trim() + `\n${details(a, info, tz)}`;
}

// Statuses where the team has to respond (the due date matters).
const NEEDS_US = /needs_response|awaiting_merchant/;

export function replyText(a, info, tz) {
  const amount = money(a.amountCents, a.currency);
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

// The payment's thread once its first message is posted. Waits up to ~10 s when another event on
// the same payment is posting that message right now.
async function postedThread(deps, key) {
  let thread = await deps.store.alertThread(key);
  for (let i = 0; thread && !thread.ts && i < 10; i++) {
    await wait(deps.pollMs ?? 1000);
    thread = await deps.store.alertThread(key);
  }
  return thread?.ts ? thread : null;
}

// Posts one stored event. Status: posted | skipped | error (retried by the hourly cron).
export async function processAlert(deps, eventId) {
  const { store, cfg, slack } = deps;
  const row = await store.alertEvent(eventId);
  if (!row || ['posted', 'skipped'].includes(row.status)) return row?.status || null;
  const a = normalizeAlert(typeof row.raw === 'string' ? JSON.parse(row.raw) : row.raw);
  const key = threadKey(a);
  const tz = cfg.timezone;
  try {
    let thread = await postedThread(deps, key);
    if (!thread && a.kind === 'refund') {
      await store.updateAlertEvent(eventId, { status: 'skipped', error: null });
      return 'skipped';
    }
    const info = await paymentInfo(deps, a.paymentId);
    if (!thread && (await store.claimAlertThread(key, cfg.alerts.slackChannel))) {
      try {
        const ts = await slack.post({ channel: cfg.alerts.slackChannel, text: rootText(a, info, tz) });
        await store.setAlertThreadTs(key, ts);
      } catch (e) {
        await store.releaseAlertThread(key);
        throw e;
      }
    } else {
      // Another event claimed the thread first: reply under it once it is posted.
      thread ??= await postedThread(deps, key);
      if (!thread) throw new Error(`the first message for ${key} isn't posted yet`);
      await slack.post({ channel: thread.channel, text: replyText(a, info, tz), threadTs: thread.ts });
    }
    await store.updateAlertEvent(eventId, { status: 'posted', error: null });
    return 'posted';
  } catch (e) {
    await store.updateAlertEvent(eventId, { status: 'error', error: String(e.message || e).slice(0, 500), attempts: (row.attempts || 0) + 1 });
    throw e;
  }
}

// Hourly: events whose post failed, oldest first so threads start with the first event.
export async function retryAlerts(deps) {
  let retried = 0;
  for (const row of await deps.store.retryableAlerts(ALERT_MAX_ATTEMPTS)) {
    await processAlert(deps, row.id).catch((e) => console.error(e));
    retried++;
  }
  return retried;
}

// A sample thread (refund request, then its update) posted by the real bot, to show the channel
// what alerts look like and that Slack is wired up. Example data only; nothing is stored.
export async function sendTestAlert(deps) {
  const { cfg, slack } = deps;
  const channel = cfg.alerts.slackChannel;
  const tz = cfg.timezone;
  const due = new Date(Date.now() + 3 * 86_400_000).toISOString();
  const data = { id: 'reso_example', amount: 3500, currency: 'usd', reason: 'product_unacceptable', status: 'awaiting_merchant',
    response_due_at: due, payment: { id: 'pay_example' }, buyer: { name: 'Jane Example', email: 'jane@example.com' } };
  const info = { product: cfg.programs[0]?.name, paidCents: 350000, paidAt: new Date(Date.now() - 5 * 86_400_000).toISOString() };
  const created = normalizeAlert({ type: 'resolution_center_case.created', data });
  const updated = normalizeAlert({ type: 'resolution_center_case.updated', data: { ...data, status: 'under_review' }, previous_attributes: { status: 'awaiting_merchant' } });
  const note = '_Test alert with example data. No action needed._';
  const ts = await slack.post({ channel, text: `${note}\n${rootText(created, info, tz)}` });
  await slack.post({ channel, threadTs: ts, text: `${note}\n${replyText(updated, info, tz)}` });
  return ts;
}
