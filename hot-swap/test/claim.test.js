import { test } from 'node:test';
import assert from 'node:assert/strict';
import { creditClaimer, clashPrompt, newLinkNote } from '../lib/service.js';

// Dec 8: David assigned Vince's 12 PM ET call (Midori Wall, calendar B) to Happiness.
// The app moved only deal + contact owner, so the call never showed on her calendar.
const vince = { id: 'VINCE', ghlUserId: 'VINCE', name: 'Vince Snyder' };
const happiness = { id: 'HAPPY', ghlUserId: 'HAPPY', name: 'Happiness' };
const outsider = { id: 'OUT', ghlUserId: 'OUT', name: 'Outsider' };
const team = { byId: new Map([[vince.id, vince], [happiness.id, happiness]]) };
const cfg = { timezone: 'America/New_York', ghl: {} };
const req = { appointment_id: 'd7UT2xyQvpydYXz1OIYz', calendar_id: 'B', contact_id: 'C1', from_ghl_user_id: 'VINCE', appt_start: '2026-12-08T17:00:00Z' };

function fakeGhl() {
  const calls = [];
  return {
    calls,
    calendar: async () => ({ name: 'Family Clarity Call (B)', teamMembers: [{ userId: 'VINCE' }, { userId: 'HAPPY' }] }),
    addTags: async (id, tags) => calls.push(['tag', id, tags]),
    setAppointmentOwner: async (id, u) => calls.push(['appt', id, u]),
    openOpportunities: async () => [{ id: 'D1' }],
    setOpportunityOwner: async (id, u) => calls.push(['deal', id, u]),
    setContactOwner: async (id, u) => calls.push(['contact', id, u]),
    addNote: async (id, body) => calls.push(['note', body]),
  };
}

test('claimer on the calendar team gets the appointment itself', async () => {
  const ghl = fakeGhl();
  const r = await creditClaimer(cfg, ghl, team, req, happiness);
  // Tag first, so the pre-call workflows skip the reassignment GHL treats as a new booking.
  assert.deepEqual(ghl.calls.slice(0, 2), [['tag', 'C1', ['hot-swapped']], ['appt', 'd7UT2xyQvpydYXz1OIYz', 'HAPPY']]);
  assert.equal(r.tagged, true);
  assert.equal(r.moved, true);
  assert.deepEqual(r.problems, []);
  assert.match(r.done.join(), /appointment/);
  assert.match(ghl.calls.find((c) => c[0] === 'note')[1], /moved to Happiness's calendar/);
});

test('claimer not on the team: appointment waits for the after-call check, says why, credit still moves', async () => {
  const ghl = fakeGhl();
  const r = await creditClaimer(cfg, ghl, team, req, outsider);
  assert.equal(ghl.calls.some((c) => c[0] === 'appt' || c[0] === 'tag'), false);
  assert.equal(r.tagged, false);
  assert.deepEqual(r.problems, []);
  assert.match(r.later, /Outsider isn't on the Family Clarity Call \(B\) team/);
  assert.match(ghl.calls.find((c) => c[0] === 'note')[1], /stays under Vince Snyder until the call is over, then moves to Outsider/);
  assert.deepEqual(r.done, ['deal owner', 'contact owner', 'note added']);
});

test('a failed appointment move is left for the after-call check and does not stop the credit', async () => {
  const ghl = { ...fakeGhl(), setAppointmentOwner: async () => { throw new Error('GHL 422'); } };
  const r = await creditClaimer(cfg, ghl, team, req, happiness);
  assert.match(r.later, /GHL 422/);
  assert.deepEqual(r.done, ['deal owner', 'contact owner', 'note added']);
});

test('tag failure is reported but the call still moves', async () => {
  const ghl = { ...fakeGhl(), addTags: async () => { throw new Error('GHL 401'); } };
  const r = await creditClaimer(cfg, ghl, team, req, happiness);
  assert.equal(r.tagged, false);
  assert.match(r.problems.join(), /"hot-swapped" tag \(GHL 401/);
  assert.match(r.done.join(), /appointment/);
});

test('tag name comes from config when set', async () => {
  const ghl = fakeGhl();
  await creditClaimer({ ...cfg, ghl: { hotSwapTag: 'hs' } }, ghl, team, req, happiness);
  assert.deepEqual(ghl.calls[0], ['tag', 'C1', ['hs']]);
});

// Dec 16: Vince had claimed Heidi Watkins at 4 PM ET; she pushed to 4:30 by text, so the call
// still sat at 4 PM on his calendar and the app refused Suzanne Deitering's 4 PM swap outright.
const clashReq = { id: 30, contact_name: 'Suzanne Deitering' };
const heidi = { title: 'Heidi Watkins', startTime: '2026-12-16T13:00:00-08:00' };

test('overlapping call asks to take it anyway instead of refusing', () => {
  const r = clashPrompt(cfg, clashReq, heidi, { slackUserId: 'U_VINCE', name: 'Vince Snyder' });
  assert.equal(r.ok, false);
  assert.match(r.message, /Heidi Watkins\* at 4:00 PM ET/);
  assert.match(r.message, /still take \*Suzanne Deitering\*/);
  const btn = r.blocks[1].elements[0];
  assert.equal(btn.action_id, 'claim_force');
  assert.equal(btn.value, '30');
});

test('manager assignment over a clash asks the manager, keeps who is being assigned', () => {
  const r = clashPrompt(cfg, clashReq, heidi, { slackUserId: 'U_VINCE', name: 'Vince Snyder', assignedBy: 'U_DAVID' });
  assert.match(r.message, /^Vince Snyder already has/);
  const btn = r.blocks[1].elements[0];
  assert.equal(btn.action_id, 'assign_force');
  assert.equal(btn.value, '30|U_VINCE');
  assert.equal(btn.text.text, 'Assign to Vince anyway');
});

// Dec 28: GHL cancels the old Zoom meeting on every owner change, so the lead's link goes dead.
const OLD = 'https://us06web.zoom.us/j/111?pwd=a.1';
const NEW = 'https://us06web.zoom.us/j/222?pwd=b.1';
const linkCase = async (over) => (await creditClaimer(cfg, { ...fakeGhl(), ...over }, team, req, happiness)).link;

test('the claim returns the new meeting link, from the reply or a fresh read', async () => {
  assert.equal(await linkCase({ getAppointment: async () => ({ address: OLD }), setAppointmentOwner: async () => ({ address: NEW }) }), NEW);
  let addr = OLD;
  assert.equal(await linkCase({ getAppointment: async () => ({ address: addr }), setAppointmentOwner: async () => { addr = NEW; return {}; } }), NEW);
});

test('a link that did not change or could not be read is never presented as new', async () => {
  assert.equal(await linkCase({ getAppointment: async () => ({ address: OLD }), setAppointmentOwner: async () => ({ address: OLD }) }), null);
  assert.equal(await linkCase({ getAppointment: async () => { throw new Error('GHL 500'); }, setAppointmentOwner: async () => ({ address: NEW }) }), null);
  assert.equal(await linkCase({ getAppointment: async () => ({ address: 'phone call' }), setAppointmentOwner: async () => ({}) }), '');
});

test('the closer is told to send the link only when the reminder may be too late', () => {
  const start = Date.parse('2026-12-28T20:00:00Z');
  const early = newLinkNote(NEW, start, start - 30 * 60_000);
  assert.match(early, /old Zoom link no longer works/);
  assert.match(early, /GHL sends it to the lead about 5 minutes before/);
  assert.ok(early.includes(`<${NEW}>`));
  for (const mins of [10, 3, -5]) assert.match(newLinkNote(NEW, start, start - mins * 60_000), /Send them the new one now/);
  assert.match(newLinkNote(null, start, start), /send the lead the link that's on it now/);
  assert.equal(newLinkNote('', start, start), 'Join from your calendar.');
});
