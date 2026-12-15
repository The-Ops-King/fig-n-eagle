import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toCents, money, paymentOptions, buildPlan, termsText, customRowsFrom, planLabel, splitRows, guessOptionKey, startingRows } from '../lib/terms.js';

const SETTINGS = { financing: ['Klarna'], planCounts: [2, 3, 4], planInterval: 'month', deposit: { amountCents: 99700, paymentType: '$997 Deposit' }, paymentTypeByCount: { 1: 'PIF', 2: '2- Pay', 3: '3-Pay' } };
const IV = ['week', '2 weeks', 'month', '2 months'];
const opts = paymentOptions(SETTINGS);
const opt = (key) => opts.find((o) => o.key === key);
const build = (key, input, paidCents = null) => buildPlan({ option: opt(key), input, paidCents, intervals: IV, paymentTypeByCount: SETTINGS.paymentTypeByCount });
const DEC15 = { paidAt: '2026-12-15T14:00:00Z', timeZone: 'America/New_York' };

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

test('one dropdown for every price: paid in full, financing, 2/3/4 payments, deposit, custom', () => {
  assert.deepEqual(opts.map((o) => o.label), ['Paid in full', 'Financing - Klarna', '2 payments', '3 payments', '4 payments', '$997 deposit, balance later', 'Custom plan']);
  assert.deepEqual(opts.map((o) => o.paymentType), ['PIF', 'Klarna', '2- Pay', '3-Pay', null, '$997 Deposit', null]);
});

test('N payments split the total contract value, leftover cents on the last payment', () => {
  assert.deepEqual(splitRows(700000, 2, 'month'), [{ count: 2, amountCents: 350000, interval: 'month' }]);
  assert.deepEqual(splitRows(700000, 3, 'month'), [{ count: 2, amountCents: 233333, interval: 'month' }, { count: 1, amountCents: 233334, interval: 'month' }]);
  assert.deepEqual(splitRows(850000, 4, 'month'), [{ count: 4, amountCents: 212500, interval: 'month' }]);
  // What was actually charged becomes the first payment when it is (close to) an even share.
  assert.deepEqual(splitRows(700000, 3, 'month', 233400), [{ count: 1, amountCents: 233400, interval: '' }, { count: 2, amountCents: 233300, interval: 'month' }]);
  assert.deepEqual(splitRows(700000, 3, 'month', 100000), splitRows(700000, 3, 'month'));
  for (const [t, n] of [[700000, 3], [550000, 4], [999999, 3]]) assert.equal(splitRows(t, n, 'month').reduce((s, r) => s + r.count * r.amountCents, 0), t);
});

test('split plans need only the total', () => {
  const p = build('split:3', { total: '7000' }, 233333);
  assert.equal(p.ok, true);
  assert.equal(p.paymentType, '3-Pay');
  assert.deepEqual(p.warnings, []);
  assert.equal(termsText(p, DEC15), 'Total investment of $7,000, paid as a payment plan: 2 payments of $2,333.33 every month, the first paid on December 15, 2026, then 1 payment of $2,333.34 a month later.');
  assert.equal(termsText(build('split:2', { total: '$7,000' }, 350000), DEC15), 'Total investment of $7,000, paid as a payment plan: 2 payments of $3,500 every month, the first paid on December 15, 2026.');
  assert.equal(build('split:4', { total: '8500' }).paymentType, null);
  assert.match(build('split:2', { total: '' }).errors[0], /total contract value/);
});

test('the option is picked from what was charged against the total', () => {
  const g = (total, paid, paymentType) => guessOptionKey(opts, { totalCents: total, paidCents: paid, paymentType });
  assert.equal(g(700000, 700000), 'full');
  assert.equal(g(700000, 700000, 'Klarna'), 'financing:Klarna');
  assert.equal(g(700000, 350000), 'split:2');
  assert.equal(g(700000, 233333), 'split:3');
  assert.equal(g(700000, 233400), 'split:3');
  assert.equal(g(850000, 212500), 'split:4');
  assert.equal(g(700000, 99700), 'deposit');
  assert.equal(g(700000, 150000), 'custom');
  assert.equal(g(NaN, 350000), null);
  assert.equal(g(700000, null), null);
});

test('custom plan: paid today, then rows with how often, adding up to the total', () => {
  const p = build('custom', { total: '6000', rows: [{ amount: '1000' }, { count: 2, amount: '2000', interval: 'month' }, { count: 1, amount: '1000', interval: '2 weeks' }] });
  assert.equal(p.ok, true);
  assert.equal(p.totalCents, 600000);
  assert.equal(p.paymentType, null);
  assert.equal(planLabel(p.rows), '$1,000 + 2 x $2,000 + $1,000');
  assert.equal(termsText(p, { paidAt: '2026-12-15T14:00:00Z' }),
    'Total investment of $6,000, paid as a payment plan: $1,000 paid on December 15, 2026, then 2 payments of $2,000 every month, then 1 payment of $1,000 2 weeks later.');
  assert.equal(build('custom', { total: '7000', rows: [{ amount: '3500' }, { count: 1, amount: '3500', interval: 'month' }] }).paymentType, '2- Pay');
  assert.deepEqual(build('custom', { total: '7000', rows: [{ amount: '1000' }, { count: 1, amount: '5000', interval: 'month' }] }).errors, ['The payments add up to $6,000, but the total contract value is $7,000.']);
});

test('custom plan errors are specific', () => {
  const p = build('custom', { total: '7000', rows: [{ amount: '' }, { count: 0, amount: '-1', interval: 'fortnight' }] });
  assert.equal(p.ok, false);
  assert.deepEqual(p.errors, ['Up front: amount must be more than $0.', 'Row 2: number of payments must be a whole number from 1 to 60.', 'Row 2: amount must be more than $0.', 'Row 2: pick how often.']);
  assert.match(build('custom', { total: '7000', rows: [{ amount: '7000' }] }).errors[0], /Add the remaining payments/);
});

test('paid in full and financing', () => {
  const f = build('financing:Klarna', { total: '7000' }, 700000);
  assert.equal(termsText(f), 'Total investment of $7,000, paid in full through Klarna financing.');
  assert.equal(f.paymentType, 'Klarna');
  assert.equal(termsText(build('full', { total: '6000' }), { paidAt: '2026-12-15T14:00:00Z' }), 'Total investment of $6,000, paid in full on December 15, 2026.');
});

test('a plan that starts with a different amount than was charged is a warning only', () => {
  const p = build('split:2', { total: '7000' }, 104685);
  assert.equal(p.ok, true);
  assert.match(p.warnings[0], /starts with \$3,500, but \$1,046.85 was charged/);
  assert.match(build('deposit', { total: '7000', rows: [{ amount: '500' }, { count: 1, amount: '6500', interval: 'month' }] }).warnings[0], /deposit is usually \$997/);
});

test('custom rows start from the deposit or the charge, with the rest of the total after', () => {
  assert.deepEqual(startingRows(opt('deposit'), 700000, 150000), [{ count: 1, amountCents: 99700, interval: '' }, { count: 1, amountCents: 600300, interval: 'month' }]);
  assert.deepEqual(startingRows(opt('custom'), 700000, 150000), [{ count: 1, amountCents: 150000, interval: '' }, { count: 1, amountCents: 550000, interval: 'month' }]);
  assert.deepEqual(startingRows(opt('custom'), NaN, null), [{ count: 1, amountCents: null, interval: '' }, { count: 1, amountCents: null, interval: 'month' }]);
});

test('a split plan opens as custom rows with the first payment split out', () => {
  assert.deepEqual(customRowsFrom(splitRows(700000, 2, 'month')), [{ count: 1, amountCents: 350000, interval: '' }, { count: 1, amountCents: 350000, interval: 'month' }]);
});
