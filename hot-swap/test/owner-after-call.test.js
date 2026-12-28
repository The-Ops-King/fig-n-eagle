import { test } from 'node:test';
import assert from 'node:assert/strict';
import { settleSwapOwners } from '../lib/service.js';
import { ghlClient } from '../lib/ghl.js';

// Dec 23: Kaila took Sandy's Brian Bailey call. It was on calendar A, Kaila is only on B, so the
// appointment stayed under Sandy and so did the $6,000.
const NOW = Date.parse('2026-12-23T21:30:00Z');
const cfg = { client: 'fig-n-eagle', timezone: 'America/New_York', ghl: { transferCalendarIds: ['A', 'B'], dealPipelineIds: ['P'] }, slack: { channelId: 'CH' } };
const team = { byId: new Map([['KAILA', { name: 'Kaila P' }], ['SANDY', { name: 'Sandy Kim' }]]), manager: { slackUserId: 'UDAVID', name: 'David' } };
const swap = { id: 7, appointment_id: 'APPT', calendar_id: 'A', contact_id: 'C1', contact_name: 'Brian Bailey', appt_start: '2026-12-23T19:00:00Z',
  from_ghl_user_id: 'SANDY', claimed_by_ghl: 'KAILA', claimed_by_slack: 'UKAILA', channel: 'CH', ts: '1.1' };
const TEAMS = { A: ['SANDY', 'VINCE'], B: ['SANDY', 'VINCE', 'KAILA'], OWN: ['KAILA'], ROS: ['SANDY'] };

function world({ appt = {}, deal = { id: 'D1', assignedTo: 'KAILA' }, contactOwner = 'KAILA', rows = [swap], teams = TEAMS, failTransfer = 0 } = {}) {
  const w = { calls: [], posts: [], states: {}, tries: 0, appt: { id: 'APPT', calendarId: 'A', assignedUserId: 'SANDY', appointmentStatus: 'confirmed', startTime: '2026-12-23T11:00:00-08:00', address: 'https://zoom.us/j/1', ...appt } };
  w.ghl = {
    findEvent: async () => (appt === null ? null : { ...w.appt }),
    getAppointment: async () => ({ ...w.appt }),
    calendar: async (id) => ({ name: `Cal ${id}`, teamMembers: teams[id].map((userId) => ({ userId })) }),
    user: async (id) => ({ name: id }),
    addTags: async () => w.calls.push('tag'),
    transferPastAppointment: async (id, o) => {
      if (failTransfer-- > 0) throw new Error('GHL 422');
      w.calls.push(['move', o]); w.appt.assignedUserId = o.userId; if (o.calendarId) w.appt.calendarId = o.calendarId;
    },
    addNote: async (id, body) => w.calls.push(['note', body]),
    latestOpportunity: async () => deal,
    setOpportunityOwner: async (id, u) => w.calls.push(['deal', id, u]),
    contactOwner: async () => contactOwner,
    setContactOwner: async (id, u) => w.calls.push(['contact', id, u]),
  };
  w.db = {
    ownerChecksDue: async (client, before) => { w.before = before; return w.states[7] ? [] : rows; },
    markTagged: async () => {}, markOwnerMoved: async () => w.calls.push('moved-mark'),
    setOwnerState: async (id, s) => { w.states[id] = s; },
    ownerCheckFailed: async () => ++w.tries,
  };
  w.slack = { post: async (...a) => w.posts.push(a) };
  w.run = () => settleSwapOwners(cfg, { ghl: w.ghl, slack: w.slack, team, now: NOW, db: w.db });
  return w;
}
const moves = (w) => w.calls.filter((c) => c[0] === 'move').map((c) => c[1]);

test('off-team claimer: the call moves to the shared calendar they are on, with the same link', async () => {
  const w = world();
  assert.equal((await w.run()).done, 1);
  assert.deepEqual(moves(w), [{ userId: 'KAILA', calendarId: 'B', address: 'https://zoom.us/j/1' }]);
  // Tagged before the move, so the pre-call workflows skip it.
  assert.equal(w.calls[0], 'tag');
  assert.equal(w.states[7], 'done');
  assert.match(w.calls.find((c) => c[0] === 'note')[1], /moved to Kaila P on Cal B/);
  assert.deepEqual(w.posts, []);
});

test('only looks at calls that started at least 2 hours ago', async () => {
  const w = world();
  await w.run();
  assert.equal(w.before, '2026-12-23T19:30:00.000Z');
});

test('claimer on the calendar team: owner changes, calendar does not', async () => {
  const w = world({ appt: { calendarId: 'B' } });
  await w.run();
  assert.deepEqual(moves(w), [{ userId: 'KAILA', calendarId: null, address: 'https://zoom.us/j/1' }]);
});

test('already right: nothing is written', async () => {
  const w = world({ appt: { calendarId: 'B', assignedUserId: 'KAILA' } });
  await w.run();
  assert.deepEqual(w.calls, []);
  assert.equal(w.states[7], 'done');
});

test("claimer moved it to their own calendar by hand: it goes to the shared one", async () => {
  const w = world({ appt: { calendarId: 'OWN', assignedUserId: 'KAILA' } });
  await w.run();
  assert.equal(moves(w)[0].calendarId, 'B');
});

test("a call booked on another closer's own calendar moves too (Dave Mura, Dec 21)", async () => {
  const w = world({ appt: { calendarId: 'ROS' } });
  await w.run();
  assert.equal(moves(w)[0].calendarId, 'B');
});

test('rescheduled to later: waits, so the lead keeps a working link', async () => {
  const w = world({ appt: { startTime: '2026-12-30T11:00:00-08:00' } });
  assert.equal((await w.run()).waiting, 1);
  assert.deepEqual(w.calls, []);
  assert.equal(w.states[7], undefined);
});

test('cancelled or deleted: left alone', async () => {
  for (const appt of [{ appointmentStatus: 'cancelled' }, { deleted: true }, null]) {
    const w = world({ appt });
    assert.equal((await w.run()).skipped, 1);
    assert.deepEqual(w.calls, []);
  }
});

test('no-show still moves to the claimer', async () => {
  const w = world({ appt: { appointmentStatus: 'noshow' } });
  await w.run();
  assert.equal(moves(w).length, 1);
});

test('deal and contact go back to the claimer only if the original closer has them', async () => {
  const back = world({ deal: { id: 'D1', assignedTo: 'SANDY' }, contactOwner: 'SANDY' });
  await back.run();
  assert.deepEqual(back.calls.slice(-2), [['deal', 'D1', 'KAILA'], ['contact', 'C1', 'KAILA']]);
  const handoff = world({ deal: { id: 'D1', assignedTo: 'SUPPORT' }, contactOwner: 'CHRISTOS' });
  await handoff.run();
  assert.equal(handoff.calls.some((c) => ['deal', 'contact'].includes(c[0])), false);
});

test('a third closer put on it by hand is not overwritten; the manager is told once', async () => {
  const w = world({ appt: { assignedUserId: 'VINCE' } });
  await w.run(); await w.run();
  assert.deepEqual(moves(w), []);
  assert.equal(w.posts.length, 1);
  assert.equal(w.states[7], 'failed');
});

test('given back to the original closer after it had moved: asks, does not overwrite', async () => {
  const w = world({ rows: [{ ...swap, claim_moved: true }] });
  await w.run();
  assert.deepEqual(w.calls, []);
  assert.match(w.posts[0][1], /who took \*Brian Bailey\*'s call\?.*now under Sandy Kim/);
});

test('claimer on no shared calendar who already owns the call: done, no false alarm', async () => {
  const w = world({ appt: { calendarId: 'OWN', assignedUserId: 'KAILA' }, teams: { ...TEAMS, B: ['SANDY'] } });
  assert.equal((await w.run()).done, 1);
  assert.deepEqual(moves(w), []);
});

test('a deal that will not update is reported as the deal, not the appointment', async () => {
  const w = world({ deal: { id: 'D1', assignedTo: 'SANDY' } });
  w.ghl.setOpportunityOwner = async () => { throw new Error('GHL 422'); };
  for (let i = 0; i < 3; i++) await w.run();
  assert.equal(w.appt.assignedUserId, 'KAILA');
  assert.match(w.posts[0][1], /deal or contact in GHL/);
});

test('a temporary failure is retried quietly and then succeeds', async () => {
  const w = world({ failTransfer: 1 });
  await w.run();
  assert.equal(w.states[7], undefined);
  await w.run();
  assert.equal(w.states[7], 'done');
  assert.deepEqual(w.posts, []);
});

test('three failures: one post in the swap thread, naming the claimer', async () => {
  const w = world({ teams: { ...TEAMS, B: ['SANDY'] } });
  for (let i = 0; i < 5; i++) await w.run();
  assert.equal(w.posts.length, 1);
  const [channel, text, , opts] = w.posts[0];
  assert.equal(channel, 'CH');
  assert.match(text, /<@UDAVID>, please make <@UKAILA> the owner of \*Brian Bailey\*'s appointment/);
  assert.deepEqual(opts, { thread_ts: '1.1' });
});

test('GHL ignoring the change counts as a failure', async () => {
  const w = world();
  w.ghl.transferPastAppointment = async () => {};
  assert.equal((await w.run()).failed, 1);
  assert.equal(w.states[7], undefined);
});

test('one bad swap does not stop the next', async () => {
  const w = world({ rows: [{ ...swap, id: 6 }, swap], failTransfer: 1 });
  const r = await w.run();
  assert.deepEqual([r.failed, r.done], [1, 1]);
});

test('the GHL request turns notifications off and keeps the link', async () => {
  let sent;
  const ghl = ghlClient({ ghl: { locationId: 'L' } }, { token: 't', fetchImpl: async (url, o) => { sent = [url, o]; return new Response('{}'); } });
  await ghl.transferPastAppointment('APPT', { userId: 'KAILA', calendarId: 'B', address: 'https://zoom.us/j/1' });
  assert.match(sent[0], /\/calendars\/events\/appointments\/APPT$/);
  assert.deepEqual(JSON.parse(sent[1].body), { assignedUserId: 'KAILA', ignoreFreeSlotValidation: true, toNotify: false, calendarId: 'B', address: 'https://zoom.us/j/1', meetingLocationType: 'custom' });
});
