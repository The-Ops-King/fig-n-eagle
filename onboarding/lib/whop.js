import { createHmac, timingSafeEqual } from 'node:crypto';

// Whop signs webhooks with the Standard Webhooks scheme:
//   signed content = `${webhook-id}.${webhook-timestamp}.${raw body}`
//   webhook-signature = space-separated "v1,<base64 HMAC-SHA256>" entries
// The key is the webhook secret exactly as Whop shows it ("ws_..."), used as UTF-8 bytes
// (Whop's own helper passes btoa(secret) to the Standard Webhooks library, which decodes it back).
export function verifyWhopSignature({ rawBody, id, timestamp, signature, secret, now = Date.now() }) {
  if (!rawBody || !id || !timestamp || !signature || !secret) return false;
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(now / 1000 - ts) > 5 * 60) return false;
  const expected = createHmac('sha256', Buffer.from(secret, 'utf8')).update(`${id}.${timestamp}.${rawBody}`).digest();
  return String(signature).split(' ').some((entry) => {
    const [version, sig] = entry.split(',');
    if (version !== 'v1' || !sig) return false;
    const got = Buffer.from(sig, 'base64');
    return got.length === expected.length && timingSafeEqual(got, expected);
  });
}

// Whop money is either an object { amount: "3500.00", currency } (API 2026-08-14 and later) or a
// plain number in dollars (older pins). Returns whole cents, or null.
export function cents(m) {
  if (m == null) return null;
  const v = typeof m === 'object' ? m.amount : m;
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) : null;
}

// Whop timestamps are ISO strings, or unix seconds on older pins.
export function isoTime(v) {
  if (v == null || v === '') return null;
  const ms = typeof v === 'number' ? (v < 1e12 ? v * 1000 : v) : Date.parse(v);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

// The fields this app uses from a payment.succeeded event, whatever the API version.
export function normalizePayment(event) {
  const p = event?.data || {};
  const productIds = new Set([p.product_id, p.product?.id, ...(p.line_items || []).map((l) => l.product_id)].filter(Boolean));
  const name = p.user?.name || p.billing_address?.name || p.user?.username || null;
  return {
    id: p.id,
    eventId: event?.id || null,
    billingReason: p.billing_reason || null,
    productIds: [...productIds],
    productTitle: p.line_items?.[0]?.product_title || p.line_items?.[0]?.label || p.product?.title || null,
    // Every name Whop gives the purchase (line item product titles and labels, the product title).
    productTitles: [...new Set([...(p.line_items || []).flatMap((l) => [l.product_title, l.label]), p.product?.title].filter(Boolean))],
    amountCents: cents(p.total) ?? cents(p.usd_total) ?? cents(p.final_amount) ?? cents(p.subtotal),
    currency: (typeof p.total === 'object' ? p.total?.currency : p.currency) || null,
    email: (p.customer_email || p.user?.email || '').trim().toLowerCase() || null,
    phone: p.customer_phone || null,
    name,
    membershipId: p.membership_id || p.membership?.id || null,
    paidAt: isoTime(p.paid_at ?? p.created_at),
    metadata: p.metadata && typeof p.metadata === 'object' ? p.metadata : {},
  };
}

// Is this the payment that starts a sale? Renewals and installments of an existing plan are not.
export function isFirstPayment(payment, reasons) {
  return reasons.includes(payment.billingReason);
}

// The program this payment is for, or null when it isn't one of the programs. A product id listed
// in config wins; otherwise the first program whose `match` words appear in a Whop product name
// ("Mentor Family LIVE - 3 Pay" matches "mentor family live"). Case and spacing don't matter.
const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
export function programFor(cfg, payment) {
  const byId = cfg.programs.find((prog) => (prog.whopProductIds || []).some((id) => payment.productIds.includes(id)));
  if (byId) return byId;
  const titles = (payment.productTitles || [payment.productTitle]).map(norm).filter(Boolean);
  return cfg.programs.find((prog) => (prog.match || []).some((m) => titles.some((t) => t.includes(norm(m))))) || null;
}
