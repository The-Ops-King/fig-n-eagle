import { test } from 'node:test';
import assert from 'node:assert/strict';
import { processPayment, submitForm, runCron, formState, FormError } from '../lib/service.js';
import { inviteSpouses, e164 } from '../lib/spouse.js';
import { ghlClient } from '../lib/ghl.js';
import { loadConfig } from '../lib/config.js';
import { normalizePayment } from '../lib/whop.js';
import { testConfig, fakeGhl, memoryStore, paymentEvent } from './fakes.js';

const NOW = Date.parse('2026-12-29T18:00:00Z');
const HOUR = 3_600_000;
const SPOUSE = 'spouse: live';
const SIGNED = 'signed-live';
const base = testConfig();
const config = (over = {}) => testConfig({
  spouseInvitesFrom: '2026-12-29T17:00:00Z',
  missingForms: { slackChannel: 'C0DATA', hour: 17, mention: 'U0DAVID' },
  programs: [{ ...base.programs[0], signedTag: SIGNED, spouse: { tag: SPOUSE, alreadyTags: [SPOUSE, '5k'] } }, base.programs[1]],
  ...over,
});
const form = (over = {}) => ({ contactId: 'c1', dealId: 'd1', closerId: 'vince', programKey: 'live', optionKey: 'split:2', total: '7000',
  partnerFirstName: 'John', partnerLastName: 'Doe', partnerEmail: 'John@Example.com', partnerPhone: '(555) 010-0142', ...over });

async function setup({ buyer = {}, others = [], cfg = config(), body = {}, slackFails = 0, submit = true } = {}) {
  const ghl = fakeGhl();
  Object.assign(ghl.s.contacts[0], { phone: '+15550100001', tags: [], ...buyer });
  ghl.s.contacts.push(...others);
  const store = memoryStore();
  const posts = [];
  let t = NOW;
  const slack = { async post(m) { if (slackFails-- > 0) throw new Error('down'); posts.push(m); return 'ts'; } };
  const deps = { cfg, ghl, store, slack, secret: 's', now: () => t };
  const e = paymentEvent({ paid_at: '2026-12-29T16:00:00Z' });
  await store.insertPayment(normalizePayment(e), JSON.stringify(e));
  await processPayment(deps, 'pay_1');
  const result = submit ? await submitForm(deps, 'pay_1', form(body)) : null;
  const identity = () => { const c = ghl.s.contacts[0]; return JSON.stringify([c.firstName, c.lastName, c.email, c.phone, c.additionalPhones, c.additionalEmails]); };
  const before = identity();
  const mark = ghl.calls.length;
  return { deps, ghl, store, posts, result, identity, before, calls: () => ghl.calls.slice(mark), later: (ms) => { t += ms; },
    sign: () => ghl.addTags('c1', [SIGNED]), row: () => store.get('pay_1'), tagged: () => ghl.calls.filter((c) => c[0] === 'addTags' && c[2].includes(SPOUSE)) };
}

test('nothing happens until the buyer signs, then the second parent gets a contact and the spouse tag, once', async () => {
  const x = await setup();
  assert.equal(x.result.spouseInvite, true);
  assert.equal((await inviteSpouses(x.deps)).waiting, 1);
  assert.equal(x.calls().length, 0);
  await x.sign();
  assert.equal((await runCron(x.deps)).spouses.invited, 1);
  const made = x.ghl.s.contacts.at(-1);
  assert.deepEqual([made.firstName, made.lastName, made.email, made.phone], ['John', 'Doe', 'john@example.com', '+15550100142']);
  assert.deepEqual(x.tagged(), [['addTags', made.id, [SPOUSE]]]);
  assert.equal(x.identity(), x.before);
  assert.equal((await x.row()).spouse_status, 'invited');
  await inviteSpouses(x.deps);
  assert.equal(x.tagged().length, 1);
  assert.equal(x.posts.length, 0);
});

for (const [name, buyer] of [
  ['main phone', { phone: '+15550100142' }],
  ['extra phone', { additionalPhones: [{ phone: '+15550100142' }] }],
]) {
  test(`a phone shared with the buyer (${name}) never touches the buyer`, async () => {
    const x = await setup({ buyer });
    await x.sign();
    assert.equal((await inviteSpouses(x.deps)).invited, 1);
    assert.equal(x.identity(), x.before);
    const made = x.ghl.s.contacts.at(-1);
    assert.equal(made.email, 'john@example.com');
    assert.equal(made.phone ?? null, null);
    assert.ok(x.tagged().every((c) => c[1] === made.id));
  });
}

test("a second parent's email that is an extra email on the buyer is held and posted once", async () => {
  const x = await setup({ buyer: { additionalEmails: [{ email: 'john@example.com' }] } });
  await x.sign();
  assert.equal((await inviteSpouses(x.deps)).held, 1);
  await inviteSpouses(x.deps);
  assert.equal(x.posts.length, 1);
  assert.match(x.posts[0].text, /^<@U0DAVID> \*John Doe\* \(second parent of <.*c1\|Jane Doe>\) hasn't been invited to Mentor Family LIVE/);
  assert.equal(x.tagged().length, 0);
  assert.equal(x.identity(), x.before);
  // Fixed in GHL: the next run invites them without anyone resubmitting.
  x.ghl.s.contacts[0].additionalEmails = [];
  assert.equal((await inviteSpouses(x.deps)).invited, 1);
});

test('an existing contact is tagged and its details are left alone', async () => {
  const other = { id: 'c9', firstName: 'Johnny', email: 'john@example.com', phone: '+15550109999', tags: ['old-lead'] };
  const x = await setup({ others: [other] });
  await x.sign();
  assert.equal((await inviteSpouses(x.deps)).invited, 1);
  assert.deepEqual(x.calls().filter((c) => c[1] !== 'c1').map((c) => c[0]), ['addTags', 'addNote']);
  assert.deepEqual([other.firstName, other.phone], ['Johnny', '+15550109999']);
});

test('someone already invited (old form, or already in the program) is not invited again', async () => {
  for (const tag of [SPOUSE, '5k']) {
    const x = await setup({ others: [{ id: 'c9', email: 'john@example.com', tags: [tag] }] });
    await x.sign();
    assert.equal((await inviteSpouses(x.deps)).already, 1);
    assert.equal(x.tagged().length, 0);
    assert.equal((await x.row()).spouse_status, 'already');
  }
});

test('an email that is only an extra one on another contact is held (the login would go to the main one)', async () => {
  const other = { id: 'c9', email: 'main@example.com', additionalEmails: [{ email: 'john@example.com' }] };
  const x = await setup({ others: [other] });
  x.ghl.contactByEmail = async () => other;
  await x.sign();
  assert.equal((await inviteSpouses(x.deps)).held, 1);
  assert.equal(x.tagged().length, 0);
});

test('held for a person: opted out, or the phone already has access under another email', async () => {
  for (const [other, why] of [
    [{ id: 'c9', email: 'john@example.com', dndSettings: { SMS: { status: 'active' } } }, /opted out/],
    [{ id: 'c9', email: 'john@example.com', dnd: true }, /opted out/],
    [{ id: 'c9', email: 'other@example.com', phone: '+15550100142', tags: [SPOUSE] }, /different email/],
  ]) {
    const x = await setup({ others: [other] });
    await x.sign();
    assert.equal((await inviteSpouses(x.deps)).held, 1);
    assert.match(x.posts[0].text, why);
    assert.equal(x.tagged().length, 0);
  }
});

test('a deal moved to Won by hand without the signed tag is flagged, not invited', async () => {
  const x = await setup();
  Object.assign(x.ghl.s.deals[0], { pipelineStageId: 'won', lastStageChangeAt: new Date(NOW).toISOString() });
  assert.equal((await inviteSpouses(x.deps)).waiting, 1); // the workflow may still be adding the tag
  x.later(2 * HOUR);
  assert.equal((await inviteSpouses(x.deps)).held, 1);
  assert.match(x.posts[0].text, /can't tell if the agreement was signed/);
  await x.sign();
  assert.equal((await inviteSpouses(x.deps)).invited, 1);
});

test('the form asks for an email, and refuses the buyer\'s own', async () => {
  for (const [body, why] of [[{ partnerEmail: '' }, /Enter the second parent's email/], [{ partnerFirstName: '' }, /first name/], [{ partnerEmail: 'Jane@example.com' }, /is the buyer's email/]]) {
    const x = await setup({ submit: false });
    await assert.rejects(submitForm(x.deps, 'pay_1', form(body)), (e) => e instanceof FormError && e.errors.length === 1 && why.test(e.errors[0]));
    assert.equal(x.ghl.calls.length, 0);
  }
  const none = await setup({ body: { partnerFirstName: '', partnerLastName: '', partnerEmail: '', partnerPhone: '' } });
  assert.equal(none.result.spouseInvite, false);
  await none.sign();
  assert.equal((await inviteSpouses(none.deps)).invited, 0);
});

test('a signed tag from an earlier purchase is cleared on submit', async () => {
  const x = await setup({ buyer: { tags: [SIGNED] } });
  assert.deepEqual(x.ghl.calls[0], ['removeTags', 'c1', ['program-capability', SIGNED]]);
  assert.equal((await inviteSpouses(x.deps)).waiting, 1);
});

test('Capability second parents are saved, not invited', async () => {
  const x = await setup({ body: { programKey: 'cap', partnerEmail: '' } });
  assert.equal(x.result.spouseInvite, false);
  await x.sign();
  const r = await inviteSpouses(x.deps);
  assert.deepEqual([r.invited, r.held], [0, 0]);
  const s = (await formState(x.deps, 'pay_1')).options.programs;
  assert.deepEqual(s.map((p) => p.invitesSpouse), [true, false]);
});

test('off by default, and forms submitted before the switch are left alone', async () => {
  const off = await setup({ cfg: config({ spouseInvitesFrom: undefined }), body: { partnerEmail: '' } });
  await off.sign();
  assert.equal(await inviteSpouses(off.deps), 'off');
  const early = await setup({ cfg: config({ spouseInvitesFrom: '2026-12-30T00:00:00Z' }) });
  await early.sign();
  assert.equal((await inviteSpouses(early.deps)).invited, 0);
});

test('a failure is retried without a second invite or a lost alert', async () => {
  const x = await setup();
  await x.sign();
  const update = x.store.update;
  x.store.update = async (id, patch) => { if (patch.spouse_status) throw new Error('db down'); return update.call(x.store, id, patch); };
  assert.equal((await inviteSpouses(x.deps)).failed, 1); // tagged, but not recorded
  x.store.update = update;
  assert.equal((await inviteSpouses(x.deps)).already, 1);
  assert.equal(x.tagged().length, 1);
  const y = await setup({ slackFails: 1, others: [{ id: 'c9', email: 'john@example.com', dnd: true }] });
  await y.sign();
  assert.equal((await inviteSpouses(y.deps)).failed, 1);
  assert.equal((await inviteSpouses(y.deps)).held, 1);
  assert.equal(y.posts.length, 1);
});

test('phones', () => {
  assert.deepEqual(['+1 801 404 4481', '801-404-4481', '1 801 404 4481', '+44 7700 900123', '404 4481', '', null].map(e164),
    ['+18014044481', '+18014044481', '+18014044481', '+447700900123', null, null, null]);
});

test('the GHL calls: create is a POST to /contacts/, never the upsert', async () => {
  const seen = [];
  const ghl = ghlClient(testConfig(), { token: 'x', fetchImpl: async (url, init) => { seen.push([init.method, url, init.body && JSON.parse(init.body)]); return new Response(JSON.stringify({ contact: { id: 'n1' } })); } });
  await ghl.contactByPhone('+15550100142');
  await ghl.createContact({ firstName: 'John', lastName: '', email: 'j@x.com', phone: null });
  assert.deepEqual(seen[0].slice(0, 2), ['GET', 'https://services.leadconnectorhq.com/contacts/search/duplicate?locationId=loc&number=%2B15550100142']);
  assert.deepEqual(seen[1], ['POST', 'https://services.leadconnectorhq.com/contacts/', { firstName: 'John', email: 'j@x.com', locationId: 'loc' }]);
});

test('the live config is valid and still off', () => {
  const cfg = loadConfig('fig-n-eagle');
  assert.equal(cfg.spouseInvitesFrom, undefined);
  assert.equal(cfg.programs.find((p) => p.key === 'live').spouse.tag, 'spouse: mentor family live');
});
