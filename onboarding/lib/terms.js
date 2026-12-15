// Payment options and the sentence that goes into the agreement. Shared by the server and the
// form page (page.js inlines this file), so the preview the closer sees is exactly what is saved.
// Amounts are whole cents everywhere in this module.
//
// A plan is the whole schedule, first payment included: rows [{ count, amountCents, interval }].
// The first payment of the first row is the one collected today.

export function toCents(value) {
  if (typeof value === 'number') return Math.round(value * 100);
  const s = String(value ?? '').replace(/[$,\s]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return NaN;
  return Math.round(Number(s) * 100);
}

export function money(cents) {
  const dollars = cents / 100;
  return '$' + dollars.toLocaleString('en-US', {
    minimumFractionDigits: cents % 100 ? 2 : 0,
    maximumFractionDigits: 2,
  });
}

// "2 x $3,500" / "$1,000 + 2 x $2,000 + $1,000"
export function planLabel(rows) {
  return rows.map((r) => (r.count === 1 ? money(r.amountCents) : `${r.count} x ${money(r.amountCents)}`)).join(' + ');
}

export const sumRows = (rows) => rows.reduce((s, r) => s + r.count * r.amountCents, 0);
const countRows = (rows) => rows.reduce((s, r) => s + r.count, 0);

// The choices in the form's one "Payment option" dropdown. Every option works from the total
// contract value the closer enters, so one list covers every price.
//   settings: { financing: ["Klarna", ...], deposit: { amountCents, paymentType } | null,
//               planCounts: [2, 3, 4], planInterval: "month",
//               paymentTypeByCount: { "1": "PIF", "2": "2- Pay", ... } }
// kind: 'split' (the total in `count` equal payments; 1 = paid in full), 'financing', 'custom'.
export function paymentOptions(settings) {
  const byCount = settings.paymentTypeByCount || {};
  const out = [{ key: 'full', kind: 'split', count: 1, label: 'Paid in full', paymentType: byCount['1'] ?? null }];
  for (const name of settings.financing || []) out.push({ key: `financing:${name}`, kind: 'financing', provider: name, label: `Financing - ${name}`, paymentType: name });
  for (const n of settings.planCounts || []) {
    out.push({ key: `split:${n}`, kind: 'split', count: n, interval: settings.planInterval || 'month', label: `${n} payments`, paymentType: byCount[String(n)] ?? null });
  }
  if (settings.deposit) out.push({ key: 'deposit', kind: 'custom', label: `${money(settings.deposit.amountCents)} deposit, balance later`, deposit: settings.deposit.amountCents, paymentType: settings.deposit.paymentType ?? null });
  out.push({ key: 'custom', kind: 'custom', label: 'Custom plan', paymentType: null });
  return out;
}

// How far a charge may be from an even share and still count as that share (rounding, card fees).
const shareTolerance = (shareCents) => Math.max(100, Math.round(shareCents * 0.01));

// The total in `count` payments. The first payment is what was actually charged when that is
// (close to) an even share; the rest splits evenly, with any leftover cents on the last payment.
// $7,000 in 3: $2,333.33, $2,333.33, $2,333.34.
export function splitRows(totalCents, count, interval, paidCents = null) {
  if (count === 1) return [{ count: 1, amountCents: totalCents, interval: '' }];
  const even = Math.floor(totalCents / count);
  const first = Number.isFinite(paidCents) && paidCents > 0 && Math.abs(paidCents - totalCents / count) <= shareTolerance(totalCents / count) ? paidCents : even;
  const restTotal = totalCents - first;
  const each = Math.floor(restTotal / (count - 1));
  const last = restTotal - each * (count - 2);
  const rows = [];
  if (first === each) rows.push({ count: count - 1, amountCents: each, interval });
  else { rows.push({ count: 1, amountCents: first, interval: '' }); if (count > 2) rows.push({ count: count - 2, amountCents: each, interval }); }
  if (last === rows[rows.length - 1].amountCents) rows[rows.length - 1].count += 1;
  else rows.push({ count: 1, amountCents: last, interval });
  return rows;
}

// The option that fits what was charged against the total: the whole total is "Paid in full" (or
// the financing provider already on the deal), an even share is that many payments, the deposit
// amount is the deposit. Returns the option key, or null when nothing fits.
export function guessOptionKey(options, { totalCents, paidCents, paymentType = null }) {
  const financing = options.find((o) => o.kind === 'financing' && o.paymentType && o.paymentType === paymentType);
  if (!Number.isFinite(totalCents) || totalCents <= 0 || !Number.isFinite(paidCents) || paidCents <= 0) {
    return financing?.key ?? null;
  }
  if (paidCents === totalCents) return (financing || options.find((o) => o.key === 'full'))?.key ?? null;
  const split = options.find((o) => o.kind === 'split' && o.count > 1 && Math.abs(paidCents - totalCents / o.count) <= shareTolerance(totalCents / o.count));
  if (split) return split.key;
  const deposit = options.find((o) => o.deposit && o.deposit === paidCents);
  if (deposit) return deposit.key;
  return paidCents < totalCents ? 'custom' : null;
}

// Custom rows as the form edits them: the first row is the payment collected today (always one
// payment); the rest are "count x amount every interval". A split plan can be opened as custom rows.
export function customRowsFrom(rows) {
  if (!rows?.length) return [];
  const [first, ...rest] = rows;
  const out = [{ count: 1, amountCents: first.amountCents, interval: '' }];
  if (first.count > 1) out.push({ count: first.count - 1, amountCents: first.amountCents, interval: first.interval || 'month' });
  return out.concat(rest.map((r) => ({ ...r })));
}

// Custom rows to start from: up front (the deposit, else what was charged), then the rest of the total.
export function startingRows(option, totalCents, paidCents, interval = 'month') {
  const first = option?.deposit || (Number.isFinite(paidCents) && paidCents > 0 ? paidCents : null);
  const rest = first && Number.isFinite(totalCents) && totalCents > first ? totalCents - first : null;
  return [{ count: 1, amountCents: first, interval: '' }, { count: 1, amountCents: rest, interval }];
}

// Checks the closer's choice and returns the plan to save.
//   option:    one of paymentOptions()
//   input:     { total, rows: [{ count, amount, interval }] } as typed (dollars)
//   paidCents: what the processor charged for this payment (warning when it differs), or null
// Returns { ok, errors, warnings, kind, provider, rows, totalCents, paymentType }.
export function buildPlan({ option, input = {}, paidCents = null, intervals = [], paymentTypeByCount = {} }) {
  const errors = [];
  const warnings = [];
  if (!option) return { ok: false, errors: ['Pick the payment option.'], warnings, rows: [] };
  const totalCents = toCents(input.total);
  if (!Number.isFinite(totalCents) || totalCents <= 0) errors.push('Enter the total contract value.');
  let rows = [];

  if (option.kind === 'split' || option.kind === 'financing') {
    if (!errors.length) rows = option.kind === 'split' ? splitRows(totalCents, option.count, option.interval || '', paidCents) : [{ count: 1, amountCents: totalCents, interval: '' }];
  } else {
    const typed = Array.isArray(input.rows) ? input.rows : [];
    if (!typed.length) errors.push('Enter the up-front payment.');
    typed.forEach((r, i) => {
      const count = i === 0 ? 1 : Number(r.count);
      const amountCents = typeof r.amountCents === 'number' ? r.amountCents : toCents(r.amount);
      const what = i === 0 ? 'Up front' : `Row ${i + 1}`;
      if (!Number.isInteger(count) || count < 1 || count > 60) errors.push(`${what}: number of payments must be a whole number from 1 to 60.`);
      if (!Number.isFinite(amountCents) || amountCents <= 0) errors.push(`${what}: amount must be more than $0.`);
      const interval = i === 0 ? '' : (r.interval || intervals[0] || '');
      if (i > 0 && intervals.length && !intervals.includes(interval)) errors.push(`${what}: pick how often.`);
      rows.push({ count, amountCents, interval });
    });
    if (rows.length < 2 && typed.length && !errors.length) errors.push('Add the remaining payments, or pick "Paid in full".');
    if (!errors.length && sumRows(rows) !== totalCents) errors.push(`The payments add up to ${money(sumRows(rows))}, but the total contract value is ${money(totalCents)}.`);
    if (option.deposit && rows[0] && Number.isFinite(rows[0].amountCents) && rows[0].amountCents !== option.deposit) warnings.push(`The deposit is usually ${money(option.deposit)}.`);
  }

  if (!errors.length && option.kind !== 'financing' && Number.isFinite(paidCents) && paidCents > 0 && rows[0].amountCents !== paidCents) {
    warnings.push(`This plan starts with ${money(rows[0].amountCents)}, but ${money(paidCents)} was charged.`);
  }
  const paymentType = option.paymentType ?? (errors.length ? null : paymentTypeByCount[String(countRows(rows))] ?? null);
  return { ok: errors.length === 0, errors, warnings, kind: option.kind, provider: option.provider || null, rows: errors.length ? [] : rows, totalCents: errors.length ? NaN : totalCents, paymentType };
}

// "every month" for repeating rows; "a month later" / "2 weeks later" for a single payment, which
// starts one interval after the payment before it. The form's dropdown uses the same words.
export function intervalPhrase(count, interval) {
  if (Number(count) > 1) return `every ${interval}`;
  return /^\d/.test(interval) ? `${interval} later` : `a ${interval} later`;
}

// A date typed on the form ("2026-12-14") as the paid-at time. Noon UTC keeps the calendar day in US time zones.
export const paidAtFromDate = (date) => (/^\d{4}-\d{2}-\d{2}$/.test(date || '') && Number.isFinite(Date.parse(date)) ? `${date}T12:00:00.000Z` : null);

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const day = (iso, timeZone) => new Intl.DateTimeFormat('en-US', { timeZone, month: 'long', day: 'numeric', year: 'numeric' }).format(new Date(iso));

// The sentence for the agreement's Enrollment Details (Payment Option).
export function termsText(plan, { paidAt = null, timeZone = 'America/New_York' } = {}) {
  const total = money(plan.totalCents);
  const on = paidAt ? ` on ${day(paidAt, timeZone)}` : '';
  if (plan.kind === 'financing') return `Total investment of ${total}, paid in full through ${plan.provider} financing.`;
  if (plan.rows.length === 1 && plan.rows[0].count === 1) return `Total investment of ${total}, paid in full${on}.`;
  const [first, ...rest] = plan.rows;
  const parts = [];
  if (first.count > 1) parts.push(`${plural(first.count, 'payment')} of ${money(first.amountCents)} every ${first.interval}, the first paid${on || ' today'}`);
  else parts.push(`${money(first.amountCents)} paid${on || ' today'}`);
  for (const r of rest) {
    const what = r.count > 1 ? `${plural(r.count, 'payment')} of ${money(r.amountCents)}` : `1 payment of ${money(r.amountCents)}`;
    parts.push(r.interval ? `${what} ${intervalPhrase(r.count, r.interval)}` : what);
  }
  return `Total investment of ${total}, paid as a payment plan: ${parts.join(', then ')}.`;
}
