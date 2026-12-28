// Payments taken in GHL checkouts (GHL's Stripe connection): MF LIVE deposits and closer-sold
// Capability. A GHL workflow (Payment Received -> Webhook) pings the app with the contact id; the
// app reads that contact's transactions from GHL, and the hourly cron sweeps the last two days in
// case a ping was missed. Only payments on a closer checkout page (ghl.checkouts) can start a form;
// self-serve checkouts of the same product are ignored. Each new payment is stored like a Whop one
// (same table, id ghl_<transaction id>) and handled by processPayment.
import { normalizePayment } from './whop.js';
import { makeToken } from './token.js';
import { processPayment } from './service.js';

export const GHL_WEBHOOK = 'ghl-payments';
// The secret part of the webhook URL: a signed token, so no extra env var is needed.
export const ghlWebhookToken = (deps) => makeToken(GHL_WEBHOOK, { secret: deps.secret, now: deps.now ? deps.now() : Date.now(), days: 3650 });

const RECENT_MS = 3 * 86_400_000; // older payments are history, never a new form
const now = (deps) => (deps.now ? deps.now() : Date.now());

const pathOf = (pageUrl) => {
  try { return new URL(String(pageUrl || ''), 'https://x').pathname.toLowerCase().replace(/\/+$/, ''); } catch { return ''; }
};

// The program a checkout page sells to closer clients, or null (self-serve or not a program).
export function checkoutProgram(cfg, pageUrl) {
  const path = pathOf(pageUrl);
  if (!path) return null;
  const hit = (cfg.ghl.checkouts || []).find((c) => path.startsWith(c.path.toLowerCase()));
  return hit ? cfg.programs.find((p) => p.key === hit.program) || null : null;
}

const succeeded = (t) => t.status === 'succeeded' && t.liveMode !== false && Number(t.amount) > 0;

// A GHL transaction in the shape the app stores (a Whop-style event), given all of the contact's
// transactions so a subscription's later charges are known to be renewals.
export function ghlEvent(cfg, tx, all = [tx]) {
  const pageUrl = tx.entitySourceMeta?.pageUrl || null;
  const program = checkoutProgram(cfg, pageUrl);
  const sameSub = tx.subscriptionId ? all.filter((t) => t.subscriptionId === tx.subscriptionId && succeeded(t)) : [];
  const first = !tx.subscriptionId || !sameSub.some((t) => Date.parse(t.createdAt) < Date.parse(tx.createdAt));
  const label = program ? program.name : `GHL checkout ${pathOf(pageUrl) || tx.entitySourceName || 'unknown'} (not a closer checkout)`;
  return {
    id: `ghl_${tx._id}`,
    type: 'payment.succeeded',
    source: 'ghl',
    data: {
      id: `ghl_${tx._id}`,
      billing_reason: first ? 'one_time' : 'subscription_cycle',
      total: { amount: String(tx.amount), currency: tx.currency || 'usd' },
      customer_email: tx.contactEmail || null,
      user: { name: tx.contactName || null },
      paid_at: tx.createdAt,
      line_items: [{ product_title: label }],
      metadata: { source: 'ghl', ghl_contact_id: tx.contactId || null, ghl_transaction_id: tx._id, checkout: pathOf(pageUrl) || null,
        closer_checkout: program ? 'true' : null, ghl_product: tx.entitySourceName || null },
    },
  };
}

// Stores and handles a contact's recent GHL payments. Returns how many were new.
export async function ingestContact(deps, contactId, all = null) {
  const txs = all || await deps.ghl.transactions({ contactId });
  let added = 0;
  for (const tx of txs.filter((t) => succeeded(t) && now(deps) - Date.parse(t.createdAt) < RECENT_MS)) {
    const event = ghlEvent(deps.cfg, tx, txs);
    if (await deps.store.insertPayment(normalizePayment(event), JSON.stringify(event))) {
      added++;
      await processPayment(deps, event.data.id);
    }
  }
  return added;
}

// A GHL ping: GHL can fire before the payment shows in the contact's transactions, so look again
// shortly. Every look has to finish inside the function's 60 s limit (vercel.json): the old 0/15/60 s
// schedule ran into it whenever nothing new turned up (a failed payment, a second ping for a stored
// one) and its last look never ran. A payment that shows up later still is picked up by the hourly
// sweep (closer checkouts, last two days). Returns how many payments were new.
export const PING_WAITS_MS = [0, 10_000, 30_000]; // since the ping; the last look starts at 30 s
export const PING_BUDGET_MS = 45_000; // a look must be expected to end by then (as long as the slowest so far), leaving time to handle a payment

export async function pingContact(deps, contactId, { waits = PING_WAITS_MS, budgetMs = PING_BUDGET_MS, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), clock = Date.now } = {}) {
  const start = clock();
  let slowest = 0;
  for (const at of waits) {
    const wait = at - (clock() - start);
    if (wait > 0) await sleep(wait);
    const t0 = clock();
    if (t0 - start + slowest > budgetMs) break;
    const added = await ingestContact(deps, contactId);
    slowest = Math.max(slowest, clock() - t0);
    if (added) return added;
  }
  return 0;
}

// Hourly safety net: closer-checkout payments from the last two days that no ping brought in.
export async function sweepGhlPayments(deps) {
  if (!(deps.cfg.ghl.checkouts || []).length) return 0;
  const since = new Date(now(deps) - 2 * 86_400_000).toISOString().slice(0, 10);
  const recent = await deps.ghl.transactions({ startAt: since });
  const contacts = new Set(recent.filter((t) => succeeded(t) && checkoutProgram(deps.cfg, t.entitySourceMeta?.pageUrl) && t.contactId).map((t) => t.contactId));
  let added = 0;
  for (const id of contacts) added += await ingestContact(deps, id);
  return added;
}
