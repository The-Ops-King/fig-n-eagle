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
// kind: 'split' (the total in `count` equal payments; 1 = paid in full), 'financing', 'custom',
// 'deposit' (only the deposit is in; no agreement yet).
//   stage: null            a program that sends its agreement at the first payment
//          'first'         the first payment on a program that holds it (program.holdDeposits)
//          'balance'       the deposit is in and the balance was paid: every option covers the balance
export function paymentOptions(settings, stage = null) {
  const byCount = settings.paymentTypeByCount || {};
  const out = [{ key: 'full', kind: 'split', count: 1, label: 'Paid in full', paymentType: byCount['1'] ?? null }];
  for (const name of settings.financing || []) out.push({ key: `financing:${name}`, kind: 'financing', provider: name, label: `Financing - ${name}`, paymentType: name });
  for (const n of settings.planCounts || []) {
    out.push({ key: `split:${n}`, kind: 'split', count: n, interval: settings.planInterval || 'month', label: `${n} payments`, paymentType: byCount[String(n)] ?? null });
  }
  if (settings.deposit && stage === 'first') out.splice(0, 0, { key: 'deposit', kind: 'deposit', label: 'Deposit only, balance still to come', deposit: settings.deposit.amountCents, paymentType: settings.deposit.paymentType ?? null });
  else if (settings.deposit && stage !== 'balance') out.push({ key: 'deposit', kind: 'custom', label: `${money(settings.deposit.amountCents)} deposit, balance later`, deposit: settings.deposit.amountCents, paymentType: settings.deposit.paymentType ?? null });
  out.push({ key: 'custom', kind: 'custom', label: 'Custom plan', paymentType: null });
  return out;
}

// Where a form is for a program: see paymentOptions. hasDeposit = a deposit was already recorded on it.
export const formStage = (program, hasDeposit) => (!program?.holdDeposits ? null : hasDeposit ? 'balance' : 'first');
// Whether an amount is one of the client's deposits ($997, and the older $300 link).
export const isDepositAmount = (settings, cents) => Boolean(settings.deposit && [settings.deposit.amountCents, ...(settings.deposit.otherCents || [])].includes(cents));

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
// On a program that holds deposits, a deposit amount is the deposit unless it is an even share of the
// total (4 payments of $997).
export function guessOptionKey(options, { totalCents, paidCents, paymentType = null, settings = {} }) {
  const held = options.find((o) => o.kind === 'deposit');
  const split = Number.isFinite(totalCents) && Number.isFinite(paidCents) && paidCents > 0
    ? options.find((o) => o.kind === 'split' && o.count > 1 && Math.abs(paidCents - totalCents / o.count) <= shareTolerance(totalCents / o.count)) : null;
  if (held && isDepositAmount(settings, paidCents)) return split?.key ?? held.key;
  const financing = options.find((o) => o.kind === 'financing' && o.paymentType && o.paymentType === paymentType);
  if (!Number.isFinite(totalCents) || totalCents <= 0 || !Number.isFinite(paidCents) || paidCents <= 0) {
    return financing?.key ?? null;
  }
  if (paidCents === totalCents) return (financing || options.find((o) => o.key === 'full'))?.key ?? null;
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
//   stage:     formStage(); settings: paymentSettings(), to tell a deposit from a real first payment
//   savedTotalCents: 'balance' only. The total saved with the deposit (warning when it differs).
//   depositCents: 'balance' only. The total is the whole price; the rows cover what is left after the deposit.
// Returns { ok, errors, warnings, kind, provider, rows, totalCents, depositCents, paymentType }.
export function buildPlan({ option, input = {}, paidCents = null, intervals = [], paymentTypeByCount = {}, stage = null, settings = {}, depositCents = null, savedTotalCents = null }) {
  const errors = [];
  const warnings = [];
  if (!option) return { ok: false, errors: ['Pick the payment option.'], warnings, rows: [] };
  const wholeCents = toCents(input.total);
  let totalCents = wholeCents; // what the rows must add up to
  if (!Number.isFinite(wholeCents) || wholeCents <= 0) errors.push('Enter the total contract value.');
  else if (stage && wholeCents <= Math.max(settings.deposit?.amountCents || 0, depositCents || 0)) {
    errors.push(`${money(wholeCents)} is only the deposit. Enter the whole price as the total contract value.`);
  }
  if (stage === 'balance') totalCents = wholeCents - depositCents;
  const fail = () => ({ ok: false, errors, warnings, kind: option.kind, provider: option.provider || null, rows: [], totalCents: NaN, depositCents, paymentType: option.paymentType ?? null });

  if (option.kind === 'deposit') {
    const amount = Number.isFinite(paidCents) && paidCents > 0 ? paidCents : toCents(input.depositAmount);
    if (!Number.isFinite(amount) || amount <= 0) errors.push('Enter the deposit amount.');
    else if (Number.isFinite(wholeCents) && amount >= wholeCents && !errors.length) errors.push('The deposit must be less than the total contract value.');
    if (errors.length) return fail();
    return { ok: true, errors, warnings, kind: 'deposit', provider: null, rows: [{ count: 1, amountCents: amount, interval: '' }], totalCents: wholeCents, depositCents: amount,
      paymentType: amount === option.deposit ? option.paymentType : null };
  }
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
    if (!errors.length && sumRows(rows) !== totalCents) {
      errors.push(stage === 'balance'
        ? `The payments add up to ${money(sumRows(rows))}, but the balance after the ${money(depositCents)} deposit is ${money(totalCents)}.`
        : `The payments add up to ${money(sumRows(rows))}, but the total contract value is ${money(totalCents)}.`);
    }
    if (option.deposit && rows[0] && Number.isFinite(rows[0].amountCents) && rows[0].amountCents !== option.deposit) warnings.push(`The deposit is usually ${money(option.deposit)}.`);
  }

  // A deposit filed as anything else would send the agreement before the balance is paid. An even
  // share (4 payments of $997) is a real first payment.
  if (!errors.length && stage === 'first') {
    const first = Number.isFinite(paidCents) && paidCents > 0 ? paidCents : option.kind === 'custom' ? rows[0].amountCents : null;
    if (isDepositAmount(settings, first) && !(option.kind === 'split' && option.count > 1 && rows[0].amountCents === first)) {
      errors.push(`Only the ${money(first)} deposit is in. Pick "Deposit only, balance still to come". You'll submit again when the balance is paid, and the agreement goes out then.`);
    }
  }
  // What the agreement says about the balance has to match what was paid.
  if (!errors.length && stage === 'balance' && Number.isFinite(paidCents) && paidCents > 0) {
    const all = money(depositCents + paidCents);
    if (paidCents > totalCents + Math.max(100, totalCents * 0.05)) errors.push(`The deposit and the balance add up to ${all}, but the total is ${money(wholeCents)}. Fix the total.`);
    else if (option.key === 'full' && paidCents < totalCents - 100) errors.push(`${all} has been paid, not ${money(wholeCents)}. Fix the total, or pick how the rest is being paid.`);
    else if (option.kind !== 'financing' && option.key !== 'full' && paidCents >= totalCents - 100) errors.push(`The whole ${money(wholeCents)} has been paid. Pick "Paid in full".`);
  }
  if (!errors.length && stage === 'balance' && savedTotalCents && savedTotalCents !== wholeCents) {
    warnings.push(`The total saved with the deposit was ${money(savedTotalCents)}. Now it is ${money(wholeCents)}.`);
  }

  if (!errors.length && option.kind !== 'financing' && Number.isFinite(paidCents) && paidCents > 0 && rows[0].amountCents !== paidCents) {
    warnings.push(`This plan starts with ${money(rows[0].amountCents)}, but ${money(paidCents)} was charged.`);
  }
  const paymentType = option.paymentType ?? (errors.length ? null : paymentTypeByCount[String(countRows(rows))] ?? null);
  if (errors.length) return { ...fail(), paymentType };
  return { ok: true, errors, warnings, kind: option.kind, provider: option.provider || null, rows, totalCents: wholeCents, depositCents: stage === 'balance' ? depositCents : null, paymentType };
}

// "every month" for repeating rows; "a month later" / "2 weeks later" for a single payment, which
// starts one interval after the payment before it. The form's dropdown uses the same words.
export function intervalPhrase(count, interval) {
  if (Number(count) > 1) return `every ${interval}`;
  return /^\d/.test(interval) ? `${interval} later` : `a ${interval} later`;
}

// A date typed on the form ("2026-12-14") as the paid-at time. Noon UTC keeps the calendar day in US time zones.
export const paidAtFromDate = (date) => (/^\d{4}-\d{2}-\d{2}$/.test(date || '') && Number.isFinite(Date.parse(date)) && new Date(Date.parse(date)).toISOString().startsWith(date) ? `${date}T12:00:00.000Z` : null);

// Why a typed balance date can't be right, or null. today: "2026-12-31" where the closer is.
export function balanceDateError(date, { depositPaidAt, today, timeZone }) {
  if (!paidAtFromDate(date)) return 'Enter the date the balance was paid.';
  if (date > today) return "The date the balance was paid can't be in the future. Submit this once it is paid.";
  const depositDay = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(depositPaidAt));
  return date < depositDay ? `The balance can't be paid before the deposit (${day(depositPaidAt, timeZone)}). Check the date.` : null;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const day = (iso, timeZone) => new Intl.DateTimeFormat('en-US', { timeZone, month: 'long', day: 'numeric', year: 'numeric' }).format(new Date(iso));

function planParts(rows, on) {
  const [first, ...rest] = rows;
  const parts = [];
  if (first.count > 1) parts.push(`${plural(first.count, 'payment')} of ${money(first.amountCents)} every ${first.interval}, the first paid${on || ' today'}`);
  else parts.push(`${money(first.amountCents)} paid${on || ' today'}`);
  for (const r of rest) {
    const what = r.count > 1 ? `${plural(r.count, 'payment')} of ${money(r.amountCents)}` : `1 payment of ${money(r.amountCents)}`;
    parts.push(r.interval ? `${what} ${intervalPhrase(r.count, r.interval)}` : what);
  }
  return parts.join(', then ');
}

// The sentence for the agreement's Enrollment Details (Payment Option).
// depositPaidAt: when the deposit in plan.depositCents was paid; paidAt is then the balance's date.
// balancePayments: [{ amountCents, paidAt }] when the balance came in several payments.
export function termsText(plan, { paidAt = null, depositPaidAt = null, balancePayments = [], timeZone = 'America/New_York' } = {}) {
  const total = money(plan.totalCents);
  const on = paidAt ? ` on ${day(paidAt, timeZone)}` : '';
  if (plan.kind === 'deposit') return `Deposit of ${money(plan.depositCents)} paid${on}. Total investment of ${total}, ${money(plan.totalCents - plan.depositCents)} still to be paid.`;
  if (plan.depositCents) {
    const deposit = `${money(plan.depositCents)}${depositPaidAt ? ` on ${day(depositPaidAt, timeZone)}` : ''}`;
    const rest = money(plan.totalCents - plan.depositCents);
    if (plan.kind === 'financing') return `Total investment of ${total}: ${deposit} (deposit) and ${rest} paid in full through ${plan.provider} financing.`;
    if (plan.rows.length === 1 && plan.rows[0].count === 1) {
      // Each payment by its own date, when they add up to the balance.
      if (balancePayments.length > 1 && balancePayments.reduce((s, p) => s + p.amountCents, 0) === plan.totalCents - plan.depositCents) {
        const each = [deposit, ...balancePayments.map((p) => `${money(p.amountCents)} on ${day(p.paidAt, timeZone)}`)];
        return `Total investment of ${total}, paid in full: ${each.slice(0, -1).join(', ')} and ${each.at(-1)}.`;
      }
      return `Total investment of ${total}, paid in full: ${deposit} and ${rest}${on}.`;
    }
    return `Total investment of ${total}: ${deposit} (deposit), then ${rest} as a payment plan: ${planParts(plan.rows, on)}.`;
  }
  if (plan.kind === 'financing') return `Total investment of ${total}, paid in full through ${plan.provider} financing.`;
  if (plan.rows.length === 1 && plan.rows[0].count === 1) return `Total investment of ${total}, paid in full${on}.`;
  return `Total investment of ${total}, paid as a payment plan: ${planParts(plan.rows, on)}.`;
}
