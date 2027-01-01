// A program with holdDeposits records the deposit, and sends the agreement once the balance is paid.
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizePayment } from '../lib/whop.js';
import { processPayment, submitForm, formState, homeState, refreshClosers, runCron, FormError } from '../lib/service.js';
import { missingText } from '../lib/missing.js';
import { paymentOptions, buildPlan, guessOptionKey, termsText, formStage } from '../lib/terms.js';
import { paymentSettings } from '../lib/config.js';
import { testConfig, fakeGhl, memoryStore, paymentEvent } from './fakes.js';

const base = testConfig();
function setup(over = {}) {
  const cfg = testConfig({
    ghl: { ...base.ghl, contactFields: { ...base.ghl.contactFields, paymentTerms: 'c_terms', contractValue: 'c_value' } },
    programs: [{ ...base.programs[0], holdDeposits: true }, base.programs[1]],
    payment: { ...base.payment, deposit: { amount: 997, otherAmounts: [300], paymentType: '$997 Deposit' } }, ...over,
  });
  const sent = [];
  return { cfg, ghl: fakeGhl(), store: memoryStore(), secret: 's', now: () => Date.parse('2027-01-02T12:00:00Z'), sent,
    agreementWebhookUrl: 'https://hook', fetch: async (_u, o) => { sent.push(JSON.parse(o.body)); return { ok: true }; } };
}
async function pay(deps, over) {
  const ev = paymentEvent({ product_id: 'prod_live', ...over });
  await deps.store.insertPayment(normalizePayment(ev), JSON.stringify(ev));
  return processPayment(deps, ev.data.id);
}
const DEPOSIT = { id: 'dep', total: { amount: '997.00' }, paid_at: '2026-12-30T15:21:00Z' };
const BALANCE = { id: 'bal', total: { amount: '4000.00' }, paid_at: '2026-12-31T22:00:00Z' };
const body = (over) => ({ contactId: 'c1', dealId: 'd1', closerId: 'vince', programKey: 'live', optionKey: 'deposit', total: '4997', ...over });
const rejects = (p, re) => assert.rejects(p, (e) => { assert.ok(e instanceof FormError, String(e)); assert.match(e.message, re); return true; });

test('deposit: recorded, and nothing that leads to an agreement is touched', async () => {
  const d = setup();
  await pay(d, DEPOSIT);
  const r = await submitForm(d, 'dep', body());
  assert.equal(r.held, true);
  assert.equal(d.sent.length, 0);
  assert.equal((await d.store.get('dep')).status, 'deposit');
  const [, , put] = d.ghl.calls.find((c) => c[0] === 'updateOpportunity');
  assert.equal(put.pipelineStageId, undefined);
  assert.equal(put.monetaryValue, 4997);
  assert.deepEqual(put.customFields, { f_ptype: '$997 Deposit', f_cash: 997 });
  assert.ok(!d.ghl.calls.some((c) => ['addTags', 'removeTags', 'updateContact'].includes(c[0])));
  assert.match(d.ghl.calls.find((c) => c[0] === 'addNote')[2], /No agreement sent/);
  const home = await homeState(d);
  assert.deepEqual([home.open.length, home.deposits.length, home.done.length], [0, 1, 0]);
  await runCron(d); // the agreement retry must not pick it up
  assert.equal(d.sent.length, 0);
});

test('balance: the same form opens again and sends one agreement with both payments', async () => {
  const d = setup();
  await pay(d, DEPOSIT);
  await submitForm(d, 'dep', body());
  assert.deepEqual(await pay(d, BALANCE), { balance: true });
  assert.equal((await d.store.get('dep')).status, 'open');
  const s = await formState(d, 'dep');
  assert.deepEqual([s.deposit.amountCents, s.deposit.balance.amountCents, s.closerId], [99700, 400000, 'vince']);
  const r = await submitForm(d, 'dep', body({ optionKey: 'full' }));
  assert.equal(r.terms, 'Total investment of $4,997, paid in full: $997 on December 30, 2026 and $4,000 on December 31, 2026.');
  assert.equal(d.sent.length, 1);
  assert.deepEqual([d.sent[0].contract_value, d.sent[0].payment_terms], [4997, r.terms]);
  assert.equal(d.ghl.s.deals[0].pipelineStageId, 'wpc');
  await rejects(submitForm(d, 'dep', body({ optionKey: 'full' })), /already submitted/);
  await pay(d, { ...BALANCE, id: 'bal2' });
  assert.equal((await d.store.get('dep')).status, 'submitted');
  assert.equal(d.sent.length, 1);
});

test('balance before the deposit form was filled in: one submit, whole price', async () => {
  const d = setup();
  await pay(d, DEPOSIT);
  await pay(d, BALANCE);
  await rejects(submitForm(d, 'dep', body()), /Reload this page/);
  await submitForm(d, 'dep', body({ optionKey: 'full' }));
  assert.equal(d.sent[0].contract_value, 4997);
});

test('a deal marked won at the deposit still takes the balance; a second deposit is not a balance', async () => {
  const d = setup();
  await pay(d, DEPOSIT);
  await submitForm(d, 'dep', body());
  Object.assign(d.ghl.s.deals[0], { status: 'won', lastStatusChangeAt: '2026-12-20T00:00:00Z' });
  await pay(d, { ...DEPOSIT, id: 'dep2', paid_at: '2026-12-31T00:00:00Z' });
  assert.equal((await d.store.get('dep')).status, 'deposit');
  await pay(d, BALANCE);
  assert.equal((await d.store.get('dep')).status, 'open');
});

test('no balance payment found: the closer enters its date', async () => {
  const d = setup();
  await pay(d, DEPOSIT);
  await submitForm(d, 'dep', body());
  await rejects(submitForm(d, 'dep', body({ optionKey: 'full' })), /date the balance was paid/);
  await rejects(submitForm(d, 'dep', body({ optionKey: 'full', paidDate: '2027-02-01' })), /future/);
  const r = await submitForm(d, 'dep', body({ optionKey: 'full', paidDate: '2026-12-31' }));
  assert.match(r.terms, /\$997 on December 30, 2026 and \$4,000 on December 31, 2026/);
});

test('the mistakes that sent $997 contracts are refused', async () => {
  const d = setup();
  await pay(d, DEPOSIT);
  await rejects(submitForm(d, 'dep', body({ optionKey: 'full', total: '997' })), /only the deposit/);
  await rejects(submitForm(d, 'dep', body({ total: '997' })), /only the deposit/);
  await rejects(submitForm(d, 'dep', body({ optionKey: 'full' })), /Deposit only/);
  await rejects(submitForm(d, 'dep', body({ optionKey: 'financing:Klarna' })), /Deposit only/);
  await rejects(submitForm(d, 'dep', body({ optionKey: 'custom', rows: [{ amount: '997' }, { count: 1, amount: '4000', interval: 'month' }] })), /Deposit only/);
  assert.equal(d.sent.length, 0);
  await submitForm(d, 'dep', body());
  await pay(d, BALANCE);
  await rejects(submitForm(d, 'dep', body({ optionKey: 'full', total: '6997' })), /\$4,997 has been paid, not \$6,997/);
});

test('a deposit buyer who switches to a program that does not hold is a normal sale', async () => {
  const d = setup();
  await pay(d, DEPOSIT);
  await submitForm(d, 'dep', body());
  const r = await submitForm(d, 'dep', body({ programKey: 'cap', optionKey: 'full', total: '997' }));
  assert.equal(r.terms, 'Total investment of $997, paid in full on December 30, 2026.');
  assert.equal(d.sent.length, 1);
});

test('a deposit with no payment on file, and a second form for that deal', async () => {
  const d = setup();
  const r = await submitForm(d, 'new', body({ paidDate: '2026-12-24', depositAmount: '300' }));
  assert.equal(r.held, true);
  assert.equal((await d.store.get(r.paymentId)).amount_cents, 30000);
  await rejects(submitForm(d, 'new', body({ paidDate: '2026-12-24', optionKey: 'full' })), /already recorded/);
});

test('hourly job: reopens listed forms, and attaches balances stored before deposits were held', async () => {
  const d = setup({ reopenDeposits: ['dep'] });
  await pay(d, DEPOSIT);
  await pay(d, BALANCE);
  await d.store.update('dep', { balance: null, status: 'submitted', agreement_requested_at: 'x', submission: { totalCents: 99700 } });
  const out = await runCron(d);
  assert.deepEqual(out.deposits, { reopened: 1, attached: 1 });
  assert.equal((await d.store.get('dep')).status, 'open');
  await submitForm(d, 'dep', body({ optionKey: 'full' }));
  assert.equal(d.sent.length, 1);
  assert.deepEqual((await runCron(d)).deposits, { reopened: 0, attached: 0 });
});

test('the closer confirmed at the deposit is kept; the missing-forms post names the balance', async () => {
  const d = setup();
  await pay(d, DEPOSIT);
  await submitForm(d, 'dep', body({ closerId: 'kasia' }));
  await pay(d, BALANCE);
  assert.equal(await refreshClosers(d), 0);
  const row = await d.store.get('dep');
  assert.equal(row.closer_user_id, 'kasia');
  const text = missingText({ ...d.cfg, missingForms: {} }, [row], { users: d.ghl.s.users, nowMs: d.now() });
  assert.match(text, /\$4,000 balance paid Dec 31 · closer Kasia/);
});

test('terms: financing and payment plans on the balance', () => {
  const settings = paymentSettings(setup().cfg);
  const t = (key, input, paidCents) => {
    const plan = buildPlan({ option: paymentOptions(settings, 'balance').find((o) => o.key === key), input: { total: '7000', ...input }, paidCents, stage: 'balance', settings, depositCents: 99700, intervals: ['month'] });
    assert.deepEqual(plan.errors, []);
    return termsText(plan, { paidAt: '2026-12-31T18:00:00Z', depositPaidAt: '2026-12-30T18:00:00Z' });
  };
  assert.equal(t('financing:Klarna', {}, 600300), 'Total investment of $7,000: $997 on December 30, 2026 (deposit) and $6,003 paid in full through Klarna financing.');
  assert.equal(t('split:2', {}, 300150), 'Total investment of $7,000: $997 on December 30, 2026 (deposit), then $6,003 as a payment plan: 2 payments of $3,001.50 every month, the first paid on December 31, 2026.');
});

test('the deposit is picked whatever the total says, only where deposits are held', () => {
  const cfg = setup().cfg;
  const settings = paymentSettings(cfg);
  const g = (program, total, paid) => guessOptionKey(paymentOptions(settings, formStage(program, false)), { totalCents: total, paidCents: paid, settings });
  assert.deepEqual([g(cfg.programs[0], 99700, 99700), g(cfg.programs[0], NaN, 30000), g(cfg.programs[1], 99700, 99700), g(cfg.programs[0], 500000, 500000)], ['deposit', 'deposit', 'full', 'full']);
});

// ---- found in review

test('4 payments of $997 is a real plan, not a deposit', async () => {
  const d = setup();
  const settings = paymentSettings(d.cfg);
  assert.equal(guessOptionKey(paymentOptions(settings, 'first'), { totalCents: 398800, paidCents: 99700, settings }), 'split:4');
  await pay(d, DEPOSIT);
  const r = await submitForm(d, 'dep', body({ optionKey: 'split:4', total: '3988' }));
  assert.equal(r.held, false);
  assert.match(r.terms, /4 payments of \$997/);
  assert.equal(d.sent.length, 1);
});

test('a balance paid in several payments lists each one; a double-charged deposit is left out', async () => {
  const d = setup();
  await pay(d, { ...DEPOSIT, total: { amount: '300.00' } });
  await submitForm(d, 'dep', body());
  await pay(d, { ...DEPOSIT, id: 'top', paid_at: '2026-12-30T20:00:00Z' });
  await pay(d, { ...DEPOSIT, id: 'again', total: { amount: '300.00' }, paid_at: '2026-12-30T21:00:00Z' });
  assert.equal((await d.store.get('dep')).status, 'deposit');
  await pay(d, { ...BALANCE, id: 'b1', total: { amount: '1700.00' } });
  await rejects(submitForm(d, 'dep', body({ optionKey: 'full' })), /\$2,997 has been paid, not \$4,997/);
  await pay(d, { ...BALANCE, id: 'b2', total: { amount: '2000.00' }, paid_at: '2027-01-01T22:00:00Z' });
  await rejects(submitForm(d, 'dep', body({ optionKey: 'split:2' })), /Pick "Paid in full"/);
  await rejects(submitForm(d, 'dep', body({ optionKey: 'full', total: '4000' })), /add up to \$4,997, but the total is \$4,000/);
  const r = await submitForm(d, 'dep', body({ optionKey: 'full' }));
  assert.equal(r.terms, 'Total investment of $4,997, paid in full: $300 on December 30, 2026, $997 on December 30, 2026, $1,700 on December 31, 2026 and $2,000 on January 1, 2027.');
  assert.equal(d.sent.length, 1);
});

test('a typed balance date before the deposit, or not a real day, is refused', async () => {
  const d = setup();
  await pay(d, DEPOSIT);
  await submitForm(d, 'dep', body());
  await rejects(submitForm(d, 'dep', body({ optionKey: 'full', paidDate: '2026-01-01' })), /before the deposit \(December 30, 2026\)/);
  await rejects(submitForm(d, 'dep', body({ optionKey: 'full', paidDate: '2026-02-30' })), /Enter the date/);
  const r = await submitForm(d, 'dep', body({ optionKey: 'full', paidDate: '2026-12-30', total: '6997' }));
  assert.match(r.warnings.join(' '), /saved with the deposit was \$4,997/);
});

test('a deposit from before launch keeps its form once the balance is in', async () => {
  const d = setup({ launchedAt: '2026-12-22T00:00:00Z' });
  const { paymentId } = await submitForm(d, 'new', body({ paidDate: '2026-12-01', depositAmount: '997' }));
  await pay(d, BALANCE);
  assert.equal((await homeState(d)).open[0].id, paymentId);
  await runCron(d);
  assert.equal((await d.store.get(paymentId)).status, 'open');
  assert.equal((await d.store.openForms(d.cfg.launchedAt)).length, 1);
});

test('a balance paid under another email goes onto the deposit form', async () => {
  const d = setup();
  await pay(d, DEPOSIT);
  await submitForm(d, 'dep', body());
  await pay(d, { ...BALANCE, customer_email: 'spouse@else.com' });
  assert.equal((await d.store.get('bal')).status, 'open');
  await rejects(submitForm(d, 'bal', body({ optionKey: 'full' })), /we added it there/);
  assert.equal(d.sent.length, 0);
  assert.deepEqual((await homeState(d)).open.map((x) => x.id), ['dep']);
  const r = await submitForm(d, 'dep', body({ optionKey: 'full' }));
  assert.match(r.terms, /\$4,000 on December 31, 2026/);
});

test('switched to Capability after the balance came in: both payments count', async () => {
  const d = setup();
  await pay(d, DEPOSIT);
  await submitForm(d, 'dep', body());
  await pay(d, BALANCE);
  const r = await submitForm(d, 'dep', body({ programKey: 'cap', optionKey: 'full' }));
  assert.equal(r.terms, 'Total investment of $4,997, paid in full on December 31, 2026.');
  assert.deepEqual(r.warnings, []);
});

test('a second parent erased at the deposit stays erased; a second tab is told the deposit is saved', async () => {
  const d = setup();
  await pay(d, { ...DEPOSIT, metadata: { partner_first_name: 'John' } });
  assert.equal((await formState(d, 'dep')).partner.firstName, 'John');
  await submitForm(d, 'dep', body());
  await rejects(submitForm(d, 'dep', body()), /already saved/);
  await pay(d, BALANCE);
  assert.equal((await formState(d, 'dep')).partner.firstName, undefined);
});

test('a reopened form is not reopened again after it is submitted on another program', async () => {
  const d = setup({ reopenDeposits: ['dep'] });
  await pay(d, DEPOSIT);
  await submitForm(d, 'dep', body());
  await submitForm(d, 'dep', body({ programKey: 'cap', optionKey: 'full', total: '997' }));
  assert.equal((await runCron(d)).deposits.reopened, 0);
});
