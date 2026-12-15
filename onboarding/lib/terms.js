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

// The choices in the form's one "Payment option" dropdown for a program.
//   settings: { financing: ["Klarna", ...], deposit: { amountCents, paymentType } | null,
//               paymentTypeByCount: { "1": "PIF", "2": "2- Pay", ... } }
// kind: 'plan' (fixed rows), 'full' (closer types the amount), 'financing', 'custom'.
export function paymentOptions(program, settings) {
  // Order: PIF presets, PIF (other amount), financing, payment plans, deposit, custom.
  const byCount = settings.paymentTypeByCount || {};
  const presets = (program?.presets || []).map((p, i) => {
    const rows = p.rows.map((r) => ({ count: Number(r.count), amountCents: toCents(r.amount), interval: r.count > 1 ? (r.interval || 'month') : '' }));
    const pif = rows.length === 1 && rows[0].count === 1;
    return { key: `preset:${i}`, kind: 'plan', pif, rows,
      label: p.label || (pif ? `PIF ${money(rows[0].amountCents)}` : planLabel(rows)),
      paymentType: p.paymentType ?? byCount[String(countRows(rows))] ?? null };
  });
  const out = presets.filter((p) => p.pif);
  out.push({ key: 'full', kind: 'full', label: 'PIF (other amount)', paymentType: byCount['1'] ?? null });
  for (const name of settings.financing || []) out.push({ key: `financing:${name}`, kind: 'financing', provider: name, label: `Financing - ${name}`, paymentType: name });
  out.push(...presets.filter((p) => !p.pif));
  if (settings.deposit) out.push({ key: 'deposit', kind: 'custom', label: `${money(settings.deposit.amountCents)} deposit, balance later`, deposit: settings.deposit.amountCents, paymentType: settings.deposit.paymentType ?? null });
  out.push({ key: 'custom', kind: 'custom', label: 'Custom plan', paymentType: null });
  return out;
}

// Custom rows as the form edits them: the first row is the payment collected today (always one
// payment); the rest are "count x amount every interval". A preset can be opened as custom rows.
export function customRowsFrom(rows) {
  if (!rows?.length) return [];
  const [first, ...rest] = rows;
  const out = [{ count: 1, amountCents: first.amountCents, interval: '' }];
  if (first.count > 1) out.push({ count: first.count - 1, amountCents: first.amountCents, interval: first.interval || 'month' });
  return out.concat(rest.map((r) => ({ ...r })));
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
  let rows = [];
  let totalCents = NaN;

  if (option.kind === 'plan') {
    rows = option.rows.map((r) => ({ ...r }));
    totalCents = sumRows(rows);
  } else if (option.kind === 'full' || option.kind === 'financing') {
    totalCents = toCents(input.total);
    if (!Number.isFinite(totalCents) || totalCents <= 0) errors.push('Enter the total investment.');
    else rows = [{ count: 1, amountCents: totalCents, interval: '' }];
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
    if (rows.length < 2 && !errors.length) errors.push('Add the remaining payments, or pick "Paid in full".');
    if (option.deposit && rows[0] && rows[0].amountCents !== option.deposit) warnings.push(`The deposit is usually ${money(option.deposit)}.`);
    totalCents = errors.length ? NaN : sumRows(rows);
  }

  if (!errors.length && option.kind !== 'financing' && Number.isFinite(paidCents) && paidCents > 0 && rows[0].amountCents !== paidCents) {
    warnings.push(`This plan starts with ${money(rows[0].amountCents)}, but ${money(paidCents)} was charged.`);
  }
  const paymentType = option.paymentType ?? (errors.length ? null : paymentTypeByCount[String(countRows(rows))] ?? null);
  return { ok: errors.length === 0, errors, warnings, kind: option.kind, provider: option.provider || null, rows, totalCents, paymentType };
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
