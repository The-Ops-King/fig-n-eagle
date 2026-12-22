import { test } from 'node:test';
import assert from 'node:assert/strict';
import { missingFormsReport, missingList, localNow } from '../lib/missing.js';
import { runCron } from '../lib/service.js';
import { testConfig, fakeGhl, memoryStore } from './fakes.js';

// 2026-12-21 22:05 UTC = 5:05 PM in New York.
const FIVE_PM = Date.parse('2026-12-21T22:05:00Z');

function setup({ from = '2026-12-15T05:00:00Z', failTimes = 0, rows = [] } = {}) {
  const store = memoryStore();
  for (const r of rows) store.rows.set(r.id, { attempts: 0, received_at: r.paid_at, ...r });
  const posts = [];
  const slack = { async post(m) { if (failTimes-- > 0) throw new Error('not_in_channel'); posts.push(m); return 'ts'; } };
  const cfg = testConfig({ missingForms: { slackChannel: 'C0DATA', hour: 17, mention: 'U0DAVID' }, ...(from ? { launchedAt: from } : {}) });
  const ghl = fakeGhl({ users: [{ id: 'sandy', name: 'Sandy Kim' }] });
  return { deps: { cfg, store, slack, ghl, now: () => FIVE_PM }, store, posts };
}

const open = (id, over = {}) => ({ id, status: 'open', program_key: 'live', name: `Buyer ${id}`, email: `${id}@x.com`,
  contact_id: `c_${id}`, amount_cents: 350000, paid_at: '2026-12-19T15:00:00Z', closer_user_id: 'sandy', ...over });

test('localNow gives the day and hour in the client time zone', () => {
  assert.deepEqual(localNow(FIVE_PM, 'America/New_York'), { day: '2026-12-21', hour: 17 });
  assert.deepEqual(localNow(Date.parse('2026-12-22T03:00:00Z'), 'America/New_York'), { day: '2026-12-21', hour: 22 });
});

test('posts once a day at 5 PM with each client missing a form, tagging David', async () => {
  const { deps, posts } = setup({ rows: [open('a'), open('b', { closer_user_id: null, status: 'error', paid_at: '2026-12-21T14:00:00Z' }),
    open('done', { status: 'submitted' }), open('renewal', { status: 'ignored' }), open('old', { paid_at: '2026-12-10T15:00:00Z' })] });
  assert.equal(await missingFormsReport(deps), 'posted 2');
  assert.equal(posts.length, 1);
  assert.equal(posts[0].channel, 'C0DATA');
  const text = posts[0].text;
  assert.match(text, /^<@U0DAVID> 2 new clients paid with no closer form yet/);
  assert.match(text, /\*Buyer a\* · Mentor Family LIVE · \$3,500 paid Dec 19 · closer Sandy Kim · 2 days waiting/);
  assert.match(text, /\*Buyer b\* · .* · no closer found · needs a look/);
  assert.doesNotMatch(text, /done|renewal|old/);
  assert.ok(text.indexOf('Buyer a') < text.indexOf('Buyer b'), 'oldest first');
  assert.equal(await missingFormsReport(deps), 'already sent');
  assert.equal(posts.length, 1);
});

test('waits for the hour, and stays off without a launch day', async () => {
  const early = setup({ rows: [open('a')] });
  early.deps.now = () => Date.parse('2026-12-21T21:05:00Z'); // 4:05 PM
  assert.equal(await missingFormsReport(early.deps), 'not yet');
  const off = setup({ from: null, rows: [open('a')] });
  assert.equal(await missingFormsReport(off.deps), 'off');
  assert.equal(off.posts.length + early.posts.length, 0);
});

test('nothing missing posts nothing', async () => {
  const { deps, posts } = setup({ rows: [open('a', { status: 'submitted' })] });
  assert.equal(await missingFormsReport(deps), 'none missing');
  assert.equal(posts.length, 0);
});

test('a client with a deposit and a balance shows once', () => {
  const list = missingList([open('bal', { contact_id: 'c1', paid_at: '2026-12-20T15:00:00Z' }), open('dep', { contact_id: 'c1', paid_at: '2026-12-18T15:00:00Z' }), open('x')]);
  assert.deepEqual(list.map((r) => r.id), ['dep', 'x']);
});

test('a failed post is retried by the next hourly run, and never stops the cron', async () => {
  const { deps, posts } = setup({ failTimes: 1, rows: [open('a')] });
  const first = await runCron(deps);
  assert.match(first.missingForms, /^error: not_in_channel/);
  deps.now = () => FIVE_PM + 3_600_000;
  assert.equal((await runCron(deps)).missingForms, 'posted 1');
  assert.equal(posts.length, 1);
});
