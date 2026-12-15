import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toCents, money, paymentOptions, buildPlan, termsText, customRowsFrom, planLabel } from '../lib/terms.js';

const SETTINGS = { financing: ['Klarna'], deposit: { amountCents: 99700, paymentType: '$997 Deposit' }, paymentTypeByCount: { 1: 'PIF', 2: '2- Pay', 3: '3-Pay' } };
const PROGRAM = { presets: [{ rows: [{ count: 1, amount: 7000 }] }, { rows: [{ count: 2, amount: 3500, interval: 'month' }] }] };
const IV = ['week', '2 weeks', 'month', '2 months'];
const opts = paymentOptions(PROGRAM, SETTINGS);
const opt = (key) => opts.find((o) => o.key === key);
const build = (key, input, paidCents = null) => buildPlan({ option: opt(key), input, paidCents, intervals: IV, paymentTypeByCount: SETTINGS.paymentTypeByCount });

test('toCents parses dollars with $ and commas', () => {
  assert.equal(toCents('$7,000'), 700000);
  assert.equal(toCents('997.5'), 99750);
  assert.equal(toCents(3500), 350000);
  assert.ok(Number.isNaN(toCents('abc')));
  assert.ok(Number.isNaN(toCents('1.234')));
});

test('money drops cents only when whole', () => {
  assert.equal(money(700000), '$7,000');
  assert.equal(money(99750), '$997.50');
});

test('one dropdown: presets as "N x $X", then paid in full, financing, deposit, custom', () => {
  assert.deepEqual(opts.map((o) => o.label), ['1 x $7,000', '2 x $3,500', 'Paid in full (other amount)', 'Klarna financing', '$997 deposit, balance later', 'Custom plan']);
  assert.deepEqual(opts.map((o) => o.paymentType), ['PIF', '2- Pay', 'PIF', 'Klarna', '$997 Deposit', null]);
});

test('preset plans need no typing', () => {
  const p = build('preset:1', {}, 350000);
  assert.equal(p.ok, true);
  assert.equal(p.totalCents, 700000);
  assert.deepEqual(p.warnings, []);
  assert.equal(termsText(p, { paidAt: '2026-12-16T03:00:00Z', timeZone: 'America/New_York' }),
    'Total investment of $7,000, paid as a payment plan: 2 payments of $3,500 every month, the first paid on December 15, 2026.');
});

test('custom plan: paid today, then rows with how often', () => {
  const p = build('custom', { rows: [{ amount: '1000' }, { count: 2, amount: '2000', interval: 'month' }, { count: 1, amount: '1000', interval: '2 weeks' }] });
  assert.equal(p.ok, true);
  assert.equal(p.totalCents, 600000);
  assert.equal(p.paymentType, null);
  assert.equal(planLabel(p.rows), '$1,000 + 2 x $2,000 + $1,000');
  assert.equal(termsText(p, { paidAt: '2026-12-15T14:00:00Z' }),
    'Total investment of $6,000, paid as a payment plan: $1,000 paid on December 15, 2026, then 2 payments of $2,000 every month, then 1 payment of $1,000 2 weeks later.');
  assert.equal(build('custom', { rows: [{ amount: '3500' }, { count: 1, amount: '3500', interval: 'month' }] }).paymentType, '2- Pay');
});

test('custom plan errors are specific', () => {
  const p = build('custom', { rows: [{ amount: '' }, { count: 0, amount: '-1', interval: 'fortnight' }] });
  assert.equal(p.ok, false);
  assert.deepEqual(p.errors, ['Up front: amount must be more than $0.', 'Row 2: number of payments must be a whole number from 1 to 60.', 'Row 2: amount must be more than $0.', 'Row 2: pick how often.']);
  assert.match(build('custom', { rows: [{ amount: '7000' }] }).errors[0], /Add the remaining payments/);
});

test('paid in full and financing take a total', () => {
  assert.match(build('full', { total: '' }).errors[0], /total investment/);
  const f = build('financing:Klarna', { total: '7000' }, 700000);
  assert.equal(termsText(f), 'Total investment of $7,000, paid in full through Klarna financing.');
  assert.equal(f.paymentType, 'Klarna');
  assert.equal(termsText(build('full', { total: '6000' }), { paidAt: '2026-12-15T14:00:00Z' }), 'Total investment of $6,000, paid in full on December 15, 2026.');
});

test('a plan that starts with a different amount than was charged is a warning only', () => {
  const p = build('preset:1', {}, 104685);
  assert.equal(p.ok, true);
  assert.match(p.warnings[0], /starts with \$3,500, but \$1,046.85 was charged/);
  assert.match(build('deposit', { rows: [{ amount: '500' }, { count: 1, amount: '6500', interval: 'month' }] }).warnings[0], /deposit is usually \$997/);
});

test('a preset opens as custom rows with the first payment split out', () => {
  assert.deepEqual(customRowsFrom(opt('preset:1').rows), [{ count: 1, amountCents: 350000, interval: '' }, { count: 1, amountCents: 350000, interval: 'month' }]);
});
