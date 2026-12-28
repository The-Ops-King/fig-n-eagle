import { test } from 'node:test';
import assert from 'node:assert/strict';
import { processPayment, submitForm, saveSpouse, homeState, runCron, formState, FormError } from '../lib/service.js';
import { inviteSpouses, inviteOnSign, e164 } from '../lib/spouse.js';
import { ghlClient, GhlError } from '../lib/ghl.js';
import { loadConfig } from '../lib/config.js';
import { normalizePayment } from '../lib/whop.js';
import { testConfig, fakeGhl, memoryStore, paymentEvent } from './fakes.js';

const NOW = Date.parse('2026-12-29T18:00:00Z');
const HOUR = 3_600_000;
const SPOUSE = 'spouse: live';
const SIGNED = 'signed-live';
const base = testConfig();
const FROM = '2026-12-29T17:00:00Z';
const config = ({ from = FROM, capFrom, ...over } = {}) => testConfig({
  missingForms: { slackChannel: 'C0DATA', hour: 17, mention: 'U0DAVID' },
  programs: [{ ...base.programs[0], signedTag: SIGNED, spouse: { tag: SPOUSE, alreadyTags: [SPOUSE, '5k'], ...(from && { from }) } },
    { ...base.programs[1], signedTag: 'signed-cap', spouse: { tag: 'spouse: cap', alreadyTags: ['spouse: cap', 'cap course'], ...(capFrom && { from: capFrom }) } }],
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
  assert.equal(x.result.spouse.status, 'waiting');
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
  for (const tag of [SPOUSE, '5k', SIGNED]) {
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

test('the form asks for a first name, and refuses the buyer\'s own', async () => {
  for (const [body, why] of [[{ partnerEmail: 'nope' }, /name@example.com/], [{ partnerFirstName: '', partnerEmail: '' }, /first name/], [{ partnerFirstName: '' }, /first name/], [{ partnerEmail: 'Jane@example.com' }, /same as the buyer's/]]) {
    const x = await setup({ submit: false });
    await assert.rejects(submitForm(x.deps, 'pay_1', form(body)), (e) => e instanceof FormError && e.errors.length === 1 && why.test(e.errors[0]));
    assert.equal(x.ghl.calls.length, 0);
  }
  const none = await setup({ body: { partnerFirstName: '', partnerLastName: '', partnerEmail: '', partnerPhone: '' } });
  assert.equal(none.result.spouse.status, null);
  await none.sign();
  assert.equal((await inviteSpouses(none.deps)).invited, 0);
});

test('a signed tag from an earlier purchase is cleared on submit', async () => {
  const x = await setup({ buyer: { tags: ['Signed-Live'] } });
  assert.deepEqual(x.ghl.calls[0], ['removeTags', 'c1', ['program-capability', 'Signed-Live']]);
  assert.equal((await inviteSpouses(x.deps)).waiting, 1);
});

test('a program whose switch is off only saves the second parent, even with another program on', async () => {
  const x = await setup({ body: { programKey: 'cap', partnerEmail: '' } });
  assert.deepEqual([x.result.spouse.covered, x.result.spouse.status, x.result.spouse.canEdit], [false, null, false]);
  await x.sign();
  const r = await inviteSpouses(x.deps);
  assert.deepEqual([r.invited, r.held], [0, 0]);
  const s = (await formState(x.deps, 'pay_1')).options.programs;
  assert.deepEqual(s.map((p) => p.invitesSpouse), [true, false]);
});

test('off by default, and forms submitted before the switch are left alone', async () => {
  const off = await setup({ cfg: config({ from: null }), body: { partnerEmail: '' } });
  await off.sign();
  assert.equal(await inviteSpouses(off.deps), 'off');
  const early = await setup({ cfg: config({ from: '2026-12-30T00:00:00Z' }) });
  assert.equal(early.result.spouse.on, false); // the page promises nothing before the switch time either
  await early.sign();
  early.later(24 * HOUR);
  assert.equal((await inviteSpouses(early.deps)).invited, 0);
  await assert.rejects(saveSpouse(early.deps, 'pay_1', form()), /can't be changed here/);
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
  assert.deepEqual(['+1 555 010 0142 x23', '555-010-0142 ext. 9'].map(e164), ['+15550100142', '+15550100142']);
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
  assert.ok(cfg.programs.every((p) => p.spouse && p.spouse.from === undefined));
  assert.deepEqual(cfg.programs.map((p) => [p.signedTag, p.spouse.tag]), [['agreement-signed-live', 'spouse: mentor family live'], ['agreement-signed-capability', 'spouse: capability series']]);
  assert.equal(cfg.programs.find((p) => p.key === 'live').spouse.tag, 'spouse: mentor family live');
});

test('no email yet: held once signed, then invited after the closer adds it on the submitted form', async () => {
  const x = await setup({ body: { partnerEmail: '' } });
  assert.equal((await homeState(x.deps)).done[0].spouseTodo, true);
  await x.sign();
  assert.equal((await inviteSpouses(x.deps)).held, 1);
  assert.match(x.posts[0].text, /no email for them/);
  await assert.rejects(saveSpouse(x.deps, 'pay_1', form({ partnerEmail: 'jane@example.com' })), /same as the buyer's/);
  const r = await saveSpouse(x.deps, 'pay_1', form());
  assert.deepEqual([r.spouse.status, r.spouse.partner.email], ['waiting', 'john@example.com']);
  assert.equal((await inviteSpouses(x.deps)).invited, 1);
  assert.equal(x.identity(), x.before);
  assert.equal((await homeState(x.deps)).done[0].spouseTodo, false);
  await assert.rejects(saveSpouse(x.deps, 'pay_1', form({ partnerEmail: 'b@example.com' })), /can't be changed here/);
});

test('a wrong email can be corrected, and a second parent added or removed, before the invite', async () => {
  const x = await setup({ body: { partnerEmail: 'typo@example.com' } });
  await saveSpouse(x.deps, 'pay_1', form());
  await x.sign();
  await inviteSpouses(x.deps);
  assert.equal(x.ghl.s.contacts.at(-1).email, 'john@example.com');
  const blank = { partnerFirstName: '', partnerLastName: '', partnerEmail: '', partnerPhone: '' };
  const y = await setup({ body: blank });
  await y.sign();
  await saveSpouse(y.deps, 'pay_1', form());
  await saveSpouse(y.deps, 'pay_1', blank);
  assert.equal((await inviteSpouses(y.deps)).invited, 0);
  await saveSpouse(y.deps, 'pay_1', form());
  assert.equal((await inviteSpouses(y.deps)).invited, 1);
  assert.ok(y.calls().filter((c) => c[0] === 'updateContact').every((c) => c[1] === 'c1' && Object.keys(c[2]).join() === 'customFields'));
});

test('GHL refusing for good is posted once, not retried in silence; an outage is just retried', async () => {
  for (const [method, status, held] of [['createContact', 422, 1], ['addTags', 400, 1], ['createContact', 500, 0], ['createContact', 429, 0]]) {
    const x = await setup();
    await x.sign();
    x.ghl[method] = async () => { throw new GhlError(status, {}, '/x'); };
    await inviteSpouses(x.deps);
    const r = await inviteSpouses(x.deps);
    assert.deepEqual([r.held, r.failed, x.posts.length], [held, 1 - held, held], `${method} ${status}`);
  }
  const gone = await setup();
  gone.ghl.opportunity = async () => { throw new GhlError(404, {}, '/opportunities/d1'); };
  assert.equal((await inviteSpouses(gone.deps)).held, 1);
});

test('two runs at the same time invite once and post once', async () => {
  const x = await setup({ others: [{ id: 'c9', email: 'john@example.com' }] });
  await x.sign();
  await Promise.all([inviteSpouses(x.deps), inviteSpouses(x.deps)]);
  assert.equal(x.tagged().length, 1);
  const y = await setup({ body: { partnerEmail: '' } });
  await y.sign();
  await Promise.all([inviteSpouses(y.deps), inviteSpouses(y.deps)]);
  assert.equal(y.posts.length, 1);
});

test('status Won while waiting for the contract is not flagged', async () => {
  const x = await setup();
  Object.assign(x.ghl.s.deals[0], { status: 'won', lastStageChangeAt: new Date(NOW).toISOString() });
  x.later(48 * HOUR);
  assert.equal((await inviteSpouses(x.deps)).waiting, 1);
  assert.equal(x.posts.length, 0);
});

test('not signed after 90 days: posted once, then left alone', async () => {
  const x = await setup();
  x.later(91 * 24 * HOUR);
  assert.equal((await inviteSpouses(x.deps)).expired, 1);
  await inviteSpouses(x.deps);
  assert.equal(x.posts.length, 1);
  assert.match(x.posts[0].text, /hadn't signed 90 days after the form\. The app has stopped checking/);
});

test('names are escaped in Slack', async () => {
  const x = await setup({ body: { partnerFirstName: '<!channel>', partnerEmail: '' } });
  await x.sign();
  await inviteSpouses(x.deps);
  assert.match(x.posts[0].text, /&lt;!channel&gt;/);
});

test('Capability: invited with its own tag, only on its own signature, and not when they already have the course', async () => {
  const cfg = config({ capFrom: FROM });
  const x = await setup({ cfg, body: { programKey: 'cap' } });
  await x.sign(); // a Mentor Family LIVE signature doesn't count
  assert.equal((await inviteSpouses(x.deps)).waiting, 1);
  await x.ghl.addTags('c1', ['signed-cap']);
  assert.equal((await inviteSpouses(x.deps)).invited, 1);
  const made = x.ghl.s.contacts.at(-1);
  assert.deepEqual([made.email, made.tags], ['john@example.com', ['spouse: cap']]);
  assert.equal(x.identity(), x.before);
  const y = await setup({ cfg, body: { programKey: 'cap' }, others: [{ id: 'c9', email: 'john@example.com', tags: ['cap course'] }] });
  await y.ghl.addTags('c1', ['signed-cap']);
  assert.equal((await inviteSpouses(y.deps)).already, 1);
});

test('the switch is an env var per program', async () => {
  process.env.SPOUSE_INVITES_FROM_LIVE = '2026-12-29T17:00:00Z';
  try {
    const { loadConfig: fresh } = await import('../lib/config.js?switch');
    assert.deepEqual(fresh('fig-n-eagle').programs.map((p) => p.spouse.from), ['2026-12-29T17:00:00Z', undefined]);
  } finally { delete process.env.SPOUSE_INVITES_FROM_LIVE; }
});

test('the signature ping invites right away, only for the buyer who signed', async () => {
  const x = await setup();
  const row = await x.row();
  const e = paymentEvent({ id: 'pay_2' });
  await x.store.insertPayment(normalizePayment(e), JSON.stringify(e));
  await x.store.update('pay_2', { ...row, id: 'pay_2', contact_id: 'other' });
  await x.sign();
  const out = await inviteOnSign(x.deps, 'c1', { sleep: async () => assert.fail('no need to look again') });
  assert.equal(out.invited, 1);
  assert.equal(x.tagged().length, 1);
  assert.equal((await x.store.get('pay_2')).spouse_status, 'waiting');
  // A second ping, or the hourly run afterwards, sends nothing more.
  await inviteOnSign(x.deps, 'c1', { sleep: async () => {} });
  assert.equal(x.tagged().length, 1);
});

test('the signature ping looks again when the signed tag shows up late, and never invites without it', async () => {
  const x = await setup();
  let looks = 0;
  await inviteOnSign(x.deps, 'c1', { sleep: async () => { looks++; } });
  assert.equal(looks, 2);
  assert.equal(x.tagged().length, 0);
  assert.equal((await inviteOnSign(x.deps, 'c1', { sleep: () => x.sign() })).invited, 1);
  assert.equal(x.tagged().length, 1);
});
