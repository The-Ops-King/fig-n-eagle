// Payment plan rows -> validated plan + the sentence that goes into the agreement.
// A plan is the whole schedule, first payment included: [{ count, amount, interval }].
// Amounts are whole cents everywhere in this module.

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

// Cleans and checks a plan. Returns { ok, rows, totalCents, errors, warnings }.
//   rows:            [{ count, amount, interval }] as entered (amount in dollars or cents via toCents)
//   totalCents:      the total investment the closer typed; must equal the sum of the rows
//   paidCents:       what the processor actually charged; compared to the first payment (warning only,
//                    because a processor can add tax or a surcharge)
//   intervals:       allowed interval labels for rows that repeat
export function checkPlan({ rows, totalCents, paidCents, intervals = [] }) {
  const errors = [];
  const warnings = [];
  const clean = [];
  if (!Array.isArray(rows) || rows.length === 0) errors.push('Add at least one payment row.');
  (rows || []).forEach((r, i) => {
    const n = i + 1;
    const count = Number(r.count);
    const amount = typeof r.amountCents === 'number' ? r.amountCents : toCents(r.amount);
    if (!Number.isInteger(count) || count < 1 || count > 60) errors.push(`Row ${n}: number of payments must be a whole number from 1 to 60.`);
    if (!Number.isFinite(amount) || amount <= 0) errors.push(`Row ${n}: amount must be more than $0.`);
    let interval = count > 1 ? (r.interval || intervals[0] || '') : '';
    if (count > 1 && intervals.length && !intervals.includes(interval)) errors.push(`Row ${n}: pick how often these payments happen.`);
    clean.push({ count, amountCents: amount, interval });
  });
  const sum = clean.reduce((s, r) => s + (Number.isFinite(r.amountCents) && Number.isInteger(r.count) ? r.count * r.amountCents : 0), 0);
  if (!Number.isFinite(totalCents) || totalCents <= 0) errors.push('Enter the total investment.');
  else if (!errors.length && sum !== totalCents) {
    errors.push(`The payments add up to ${money(sum)}, but the total investment is ${money(totalCents)}.`);
  }
  if (!errors.length && Number.isFinite(paidCents) && paidCents > 0 && clean[0].amountCents !== paidCents) {
    warnings.push(`The first payment is ${money(clean[0].amountCents)}, but ${money(paidCents)} was charged.`);
  }
  return { ok: errors.length === 0, rows: clean, totalCents, sumCents: sum, errors, warnings };
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// "2 payments of $3,500 (every month)"
export function rowText(r) {
  const base = `${plural(r.count, 'payment')} of ${money(r.amountCents)}`;
  return r.count > 1 && r.interval ? `${base} (every ${r.interval})` : base;
}

// The sentence for the agreement's payment-terms block.
// Example: "Total investment of $5,000, paid as 1 payment of $997, then 1 payment of $4,003.
//           First payment of $997 received on December 15, 2026."
export function termsText({ rows, totalCents, firstPaidAt, timeZone }) {
  const parts = rows.map(rowText);
  const schedule = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', then ')}, then ${parts[parts.length - 1]}`;
  let text = `Total investment of ${money(totalCents)}, paid as ${schedule}.`;
  if (firstPaidAt) {
    const day = new Intl.DateTimeFormat('en-US', { timeZone, month: 'long', day: 'numeric', year: 'numeric' }).format(new Date(firstPaidAt));
    text += ` First payment of ${money(rows[0].amountCents)} received on ${day}.`;
  }
  return text;
}

// Short label for a plan, used for presets and Slack: "2 x $3,500" / "$997 + 1 x $4,003".
export function planLabel(rows) {
  return rows.map((r) => (r.count === 1 ? money(r.amountCents) : `${r.count} x ${money(r.amountCents)}`)).join(' + ');
}
