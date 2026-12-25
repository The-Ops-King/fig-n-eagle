import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAlert, processAlert, rootText, replyText, ALERT_EVENTS, alertSources, sourceDeps } from '../lib/alerts.js';
import { normalizePayment } from '../lib/whop.js';
import { runCron } from '../lib/service.js';
import { testConfig, fakeGhl, memoryStore, paymentEvent } from './fakes.js';

const CHANNEL = 'C0ALERTS';

function fakeSlack({ failTimes = 0 } = {}) {
  const posts = [];
  let n = 0;
  return {
    posts,
    async post(msg) {
      if (failTimes-- > 0) throw new Error('Slack chat.postMessage: not_in_channel');
      posts.push(msg);
      return `ts_${++n}`;
    },
  };
}

function setup(opts) {
  const store = memoryStore();
  const slack = fakeSlack(opts);
  const deps = { cfg: testConfig({ alerts: { slackChannels: [CHANNEL] } }), ghl: fakeGhl(), store, slack, pollMs: 1 };
  const receive = async (event) => {
    await store.insertAlertEvent(event.id, event.type, JSON.stringify(event));
    return processAlert(deps, event.id);
  };
  return { deps, store, slack, receive };
}

// Shapes from Whop's API reference (dispute amount in dollars, refund amount as a money object).
const disputeAlert = (over = {}) => ({ id: 'msg_a1', type: 'dispute_alert.created', data: {
  id: 'dspa_1', type: 'early_fraud_warning', reason: 'fraud', amount: 3500, currency: 'usd', payment_id: 'pay_1', auto_refunded: false, ...over } });
const dispute = (type = 'dispute.created', over = {}, previous) => ({ id: `msg_${type}_${over.status || 'x'}`, type, previous_attributes: previous, data: {
  id: 'dspt_1', amount: 3500, currency: 'usd', reason: 'fraudulent', status: 'needs_response', evidence_due_at: '2026-12-22T23:59:00Z',
  payment: { id: 'pay_1' }, buyer: { name: 'Jane Doe', email: 'jane@example.com' }, ...over } });
const refundCase = (type = 'resolution_center_case.created', over = {}) => ({ id: `msg_${type}_${over.status || 'x'}`, type, data: {
  id: 'reso_1', amount: 997, currency: 'usd', reason: 'product_unacceptable', status: 'awaiting_merchant', response_due_at: '2026-12-18T17:00:00Z',
  payment: { id: 'pay_9' }, buyer: { name: 'Sam <Smith>', email: 'sam@example.com' }, ...over } });
const refund = (over = {}) => ({ id: `msg_refund_${over.payment_id || 'pay_1'}`, type: 'refund.created', data: {
  id: 'rf_1', payment_id: 'pay_1', status: 'succeeded', reason: 'requested_by_customer', amount: { amount: '3500.00', currency: 'usd' }, ...over } });

test('every alert event type normalizes the payment id and amount', () => {
  assert.equal(ALERT_EVENTS.has('payment.succeeded'), false);
  assert.deepEqual([disputeAlert(), dispute(), refundCase(), refund()].map((e) => { const a = normalizeAlert(e); return [a.kind, a.paymentId, a.amountCents]; }),
    [['dispute_alert', 'pay_1', 350000], ['dispute', 'pay_1', 350000], ['case', 'pay_9', 99700], ['refund', 'pay_1', 350000]]);
});

test('new dispute posts in the channel with buyer, product from our payment, reason and due date', async () => {
  const { deps, store, slack, receive } = setup();
  const pay = paymentEvent();
  await store.insertPayment(normalizePayment(pay), JSON.stringify(pay));
  store.rows.get('pay_1').program_key = 'live';
  assert.equal(await receive(dispute()), 'posted');
  assert.equal(slack.posts.length, 1);
  const { channel, text, threadTs } = slack.posts[0];
  assert.equal(channel, CHANNEL);
  assert.equal(threadTs, undefined);
  assert.match(text, /^\*Test: New dispute \(chargeback\)\* \$3,500\.00\n/);
  assert.match(text, /Jane Doe · jane@example\.com/);
  assert.match(text, /Mentor Family LIVE · paid \$3,500\.00 on Dec 15, 2026/);
  assert.match(text, /Reason: Fraudulent · Status: Needs response/);
  assert.match(text, /Evidence due Tue, Dec 22, 6:59 PM EST/);
  assert.match(text, /Whop: dspt_1 · pay_1/);
  assert.equal(store.threads.get(`pay_1@${CHANNEL}`).ts, 'ts_1');
  assert.equal((await store.alertEvent(dispute().id)).status, 'posted');
});

test('later events on the same payment reply in the thread: dispute after an alert, updates, refund', async () => {
  const { slack, receive } = setup();
  await receive(disputeAlert());
  await receive(dispute());
  await receive(dispute('dispute.updated', { status: 'under_review' }, { status: 'needs_response' }));
  await receive(refund());
  assert.equal(slack.posts.length, 4);
  assert.match(slack.posts[0].text, /^\*Test: New early fraud warning\* \$3,500\.00/);
  assert.ok(slack.posts.slice(1).every((p) => p.threadTs === 'ts_1'));
  assert.match(slack.posts[1].text, /^\*Dispute \(chargeback\) opened\* \$3,500\.00\nJane Doe/);
  assert.equal(slack.posts[2].text, '*Dispute (chargeback) update* · Status: Under review (was Needs response)');
  assert.equal(slack.posts[3].text, '*Refund issued* $3,500.00 · Status: Succeeded · Reason: Requested by customer');
});

test('refund request (resolution center case) starts its own thread; closing it replies with the outcome', async () => {
  const { slack, receive } = setup();
  await receive(refundCase());
  await receive(refundCase('resolution_center_case.updated', { status: 'closed', outcome: 'customer_won', refund: 'merchant' }));
  assert.match(slack.posts[0].text, /^\*Test: New refund request\* \$997\.00\nSam &lt;Smith&gt; · sam@example\.com/);
  assert.match(slack.posts[0].text, /Response due Fri, Dec 18, 12:00 PM EST/);
  assert.equal(slack.posts[1].threadTs, 'ts_1');
  assert.equal(slack.posts[1].text, '*Refund request update* · Status: Closed · Outcome: Customer won · Refunded by merchant');
});

test('a refund with no dispute or request on the payment does not post', async () => {
  const { slack, receive } = setup();
  assert.equal(await receive(refund({ payment_id: 'pay_77' })), 'skipped');
  assert.equal(slack.posts.length, 0);
});

test('same payment, two events at once: one new message, the other replies under it', async () => {
  const { slack, store, deps } = setup();
  for (const e of [disputeAlert(), dispute()]) await store.insertAlertEvent(e.id, e.type, JSON.stringify(e));
  await Promise.all([processAlert(deps, disputeAlert().id), processAlert(deps, dispute().id)]);
  assert.equal(slack.posts.filter((p) => !p.threadTs).length, 1);
  assert.equal(slack.posts.filter((p) => p.threadTs === 'ts_1').length, 1);
});

test('a failed Slack post is kept as error and the hourly cron posts it', async () => {
  const { deps, store, slack, receive } = setup({ failTimes: 1 });
  await assert.rejects(receive(dispute()), /not_in_channel/);
  const row = await store.alertEvent(dispute().id);
  assert.deepEqual([row.status, row.attempts], ['error', 1]);
  assert.equal(store.threads.has(`pay_1@${CHANNEL}`), false); // claim released so the retry can start the thread
  const res = await runCron(deps);
  assert.equal(res.alerts, 1);
  assert.equal(slack.posts.length, 1);
  assert.equal((await store.alertEvent(dispute().id)).status, 'posted');
});

test('already posted events are not posted again (Whop delivers at least once)', async () => {
  const { slack, store, deps, receive } = setup();
  await receive(dispute());
  assert.equal(await store.insertAlertEvent(dispute().id, 'dispute.created', '{}'), false);
  assert.equal(await processAlert(deps, dispute().id), 'posted');
  assert.equal(slack.posts.length, 1);
});

test('message text without our payment record or buyer still reads cleanly', () => {
  const a = normalizeAlert(disputeAlert({ auto_refunded: true }));
  assert.equal(rootText(a, {}, 'America/New_York'),
    '*New early fraud warning* $3,500.00\nReason: Fraud\nWhop refunded this payment automatically\nWhop: dspa_1 · pay_1');
  assert.equal(replyText(normalizeAlert(refund({ status: 'failed', failure_message: 'Card expired' })), {}, 'America/New_York'),
    '*Refund started* $3,500.00 · Status: Failed · Reason: Requested by customer · Card expired');
});

test('test alert posts an example message and one thread reply, clearly marked', async () => {
  const { deps, slack } = setup();
  const { sendTestAlert } = await import('../lib/alerts.js');
  assert.deepEqual(await sendTestAlert(deps), { [CHANNEL]: 'ts_1' });
  assert.equal(slack.posts.length, 2);
  assert.match(slack.posts[0].text, /^_Test alert with example data\. No action needed\._\n\*Test: New refund request\* \$3,500\.00\nJane Example/);
  assert.equal(slack.posts[1].threadTs, 'ts_1');
  assert.match(slack.posts[1].text, /Refund request update\* · Status: Under review \(was Awaiting merchant\)/);
});

// Several businesses and channels.
const SHARED = 'C0SHARED';
function multi({ failChannel = null, failTimes = 0 } = {}) {
  const stores = new Map([['test', memoryStore()]]);
  const storeFor = (key) => { if (!stores.has(key)) stores.set(key, memoryStore()); return stores.get(key); };
  const posts = [];
  let n = 0;
  const slack = { posts, async post(msg) {
    if (msg.channel === failChannel && failTimes-- > 0) throw new Error('Slack chat.postMessage: not_in_channel');
    posts.push(msg);
    return `ts_${++n}`;
  } };
  const cfg = testConfig({ alerts: { slackChannels: [CHANNEL, SHARED], businesses: [
    { key: 'svm', name: 'Sovereign Man', webhookSecretEnv: 'WHOP_WEBHOOK_SECRET_SVM', slackChannels: [SHARED] }] } });
  const deps = { cfg, ghl: fakeGhl(), store: stores.get('test'), storeFor, slack, pollMs: 1 };
  const receive = async (event, key = 'test') => {
    const source = alertSources(cfg).find((s) => s.key === key);
    const d = sourceDeps(deps, source);
    await d.store.insertAlertEvent(event.id, event.type, JSON.stringify(event));
    return processAlert(d, event.id);
  };
  return { deps, stores, storeFor, slack, receive };
}

test('a business with two channels gets its own thread in each, and updates reply in both', async () => {
  const { slack, receive } = multi();
  await receive(dispute());
  await receive(dispute('dispute.updated', { status: 'under_review' }, { status: 'needs_response' }));
  assert.deepEqual(slack.posts.map((p) => [p.channel, p.threadTs || null]),
    [[CHANNEL, null], [SHARED, null], [CHANNEL, 'ts_1'], [SHARED, 'ts_2']]);
  assert.match(slack.posts[1].text, /^\*Test: New dispute/);
});

test('a channel that fails is retried alone; the one that worked is not posted twice', async () => {
  const { deps, stores, slack, receive } = multi({ failChannel: SHARED, failTimes: 1 });
  await assert.rejects(receive(dispute()), /not_in_channel/);
  assert.deepEqual(slack.posts.map((p) => p.channel), [CHANNEL]);
  assert.equal((await stores.get('test').alertEvent(dispute().id)).status, 'error');
  assert.equal((await runCron(deps)).alerts, 1);
  assert.deepEqual(slack.posts.map((p) => [p.channel, p.threadTs || null]), [[CHANNEL, null], [SHARED, null]]);
  assert.equal((await stores.get('test').alertEvent(dispute().id)).status, 'posted');
});

test('another business: stored apart, named on the alert, posted only in its channels', async () => {
  const { deps, stores, slack, receive } = multi();
  const pay = paymentEvent({ id: 'pay_9' });
  await deps.store.insertPayment(normalizePayment(pay), JSON.stringify(pay)); // the client's payment, not Sovereign Man's
  assert.equal(await receive(refundCase(), 'svm'), 'posted');
  assert.equal(slack.posts.length, 1);
  assert.equal(slack.posts[0].channel, SHARED);
  assert.match(slack.posts[0].text, /^\*Sovereign Man: New refund request\* \$997\.00\nSam &lt;Smith&gt;/);
  assert.doesNotMatch(slack.posts[0].text, /Mentor Family LIVE|paid \$/);
  assert.equal(stores.get('svm').alertRows.size, 1);
  assert.equal(stores.get('test').alertRows.size, 0);
  // Same payment id at the client: its own thread, not a reply to Sovereign Man's.
  await receive(refundCase(), 'test');
  assert.equal(slack.posts.filter((p) => !p.threadTs).length, 3);
});

test('the hourly cron retries every business', async () => {
  const { deps, stores, slack, receive } = multi({ failChannel: SHARED, failTimes: 1 });
  await assert.rejects(receive(refundCase(), 'svm'), /not_in_channel/);
  assert.equal((await runCron(deps)).alerts, 1);
  assert.equal(slack.posts.length, 1);
  assert.equal((await stores.get('svm').alertEvent(refundCase().id)).status, 'posted');
});

test('a thread started before channels were per business still gets the replies', async () => {
  const { deps, slack, receive } = multi();
  await deps.store.claimAlertThread('pay_1', CHANNEL);
  await deps.store.setAlertThreadTs('pay_1', 'ts_old');
  await receive(refund());
  // Reply in the old thread; no thread in the shared channel, so the refund doesn't post there.
  assert.deepEqual(slack.posts.map((p) => [p.channel, p.threadTs]), [[CHANNEL, 'ts_old']]);
});

test('alerts config: channel lists and businesses are checked', () => {
  const bad = (alerts, re) => assert.throws(() => testConfig({ alerts }), re);
  bad({ slackChannel: 'C1' }, /replaced by alerts\.slackChannels/);
  bad({ slackChannels: [] }, /alerts\.slackChannels must be/);
  bad({ slackChannels: ['C1', 'C1'] }, /alerts\.slackChannels must be/);
  bad({ slackChannels: ['C1'], businesses: [{ key: 'test', name: 'X', webhookSecretEnv: 'A', slackChannels: ['C1'] }] }, /unique \(not the client\)/);
  bad({ slackChannels: ['C1'], businesses: [{ key: 'b', webhookSecretEnv: 'A', slackChannels: ['C1'] }] }, /name required/);
  bad({ slackChannels: ['C1'], businesses: [{ key: 'b', name: 'B', webhookSecretEnv: 'W', slackChannels: ['C1'] }] }, /its own env var/);
  bad({ slackChannels: ['C1'], businesses: [{ key: 'b', name: 'B', webhookSecretEnv: 'B_SECRET', slackChannels: ['nope'] }] }, /businesses b\.slackChannels/);
});

test('test alert for another business goes to the one channel asked for, without our payment details', async () => {
  const { deps, slack } = multi();
  const { sendTestAlert } = await import('../lib/alerts.js');
  const svm = sourceDeps(deps, alertSources(deps.cfg)[1]);
  assert.deepEqual(await sendTestAlert(svm, SHARED), { [SHARED]: 'ts_1' });
  assert.match(slack.posts[0].text, /\*Sovereign Man: New refund request\* \$3,500\.00\nJane Example · jane@example\.com\nReason/);
  await assert.rejects(sendTestAlert(svm, CHANNEL), /isn't one of Sovereign Man's alert channels/);
});
