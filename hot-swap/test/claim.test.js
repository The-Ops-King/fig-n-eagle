import { test } from 'node:test';
import assert from 'node:assert/strict';
import { creditClaimer } from '../lib/service.js';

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

test('claimer not on the team: appointment stays, says why, credit still moves', async () => {
  const ghl = fakeGhl();
  const r = await creditClaimer(cfg, ghl, team, req, outsider);
  assert.equal(ghl.calls.some((c) => c[0] === 'appt' || c[0] === 'tag'), false);
  assert.equal(r.tagged, false);
  assert.match(r.problems.join(), /not on the Family Clarity Call \(B\) team/);
  assert.deepEqual(r.done, ['deal owner', 'contact owner', 'note added']);
});

test('a failed appointment move is reported and does not stop the credit', async () => {
  const ghl = { ...fakeGhl(), setAppointmentOwner: async () => { throw new Error('GHL 422'); } };
  const r = await creditClaimer(cfg, ghl, team, req, happiness);
  assert.match(r.problems.join(), /appointment \(GHL 422/);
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
