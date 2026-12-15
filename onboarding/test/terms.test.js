import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toCents, money, checkPlan, termsText, planLabel } from '../lib/terms.js';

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

test('plan must add up to the total', () => {
  const ok = checkPlan({ rows: [{ count: 2, amount: '3500', interval: 'month' }], totalCents: 700000, intervals: ['month'] });
  assert.equal(ok.ok, true);
  const bad = checkPlan({ rows: [{ count: 2, amount: '3500', interval: 'month' }], totalCents: 750000, intervals: ['month'] });
  assert.equal(bad.ok, false);
  assert.match(bad.errors[0], /add up to \$7,000, but the total investment is \$7,500/);
});

test('mixed custom plan: 1 x 1000, 2 x 3000, 1 x 500', () => {
  const p = checkPlan({
    rows: [{ count: 1, amount: '1000' }, { count: 2, amount: '3000', interval: 'month' }, { count: 1, amount: '500' }],
    totalCents: 750000, intervals: ['month', 'week'],
  });
  assert.equal(p.ok, true);
  assert.equal(termsText({ rows: p.rows, totalCents: p.totalCents }),
    'Total investment of $7,500, paid as 1 payment of $1,000, then 2 payments of $3,000 (every month), then 1 payment of $500.');
  assert.equal(planLabel(p.rows), '$1,000 + 2 x $3,000 + $500');
});

test('repeating rows need an allowed interval; single rows need none', () => {
  const p = checkPlan({ rows: [{ count: 3, amount: '100', interval: 'fortnight' }], totalCents: 30000, intervals: ['month'] });
  assert.equal(p.ok, false);
  const one = checkPlan({ rows: [{ count: 1, amount: '100', interval: 'fortnight' }], totalCents: 10000, intervals: ['month'] });
  assert.equal(one.ok, true);
  assert.equal(one.rows[0].interval, '');
});

test('bad counts and amounts are errors, not crashes', () => {
  const p = checkPlan({ rows: [{ count: 0, amount: '' }, { count: 1.5, amount: '-3' }], totalCents: 100, intervals: [] });
  assert.equal(p.ok, false);
  assert.equal(p.errors.length, 4);
  assert.equal(checkPlan({ rows: [], totalCents: NaN }).errors.length, 2);
});

test('first payment different from the charge is a warning only', () => {
  const p = checkPlan({ rows: [{ count: 1, amount: '997' }, { count: 1, amount: '4003' }], totalCents: 500000, paidCents: 104685 });
  assert.equal(p.ok, true);
  assert.match(p.warnings[0], /first payment is \$997, but \$1,046.85 was charged/);
});

test('terms text includes the date the first payment arrived, in the client time zone', () => {
  const p = checkPlan({ rows: [{ count: 2, amount: '3500', interval: 'month' }], totalCents: 700000, intervals: ['month'] });
  assert.equal(termsText({ rows: p.rows, totalCents: p.totalCents, firstPaidAt: '2026-12-16T03:00:00Z', timeZone: 'America/New_York' }),
    'Total investment of $7,000, paid as 2 payments of $3,500 (every month). First payment of $3,500 received on December 15, 2026.');
});
