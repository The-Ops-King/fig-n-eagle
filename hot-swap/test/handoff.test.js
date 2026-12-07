import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handoffCandidates } from '../lib/service.js';
import { requestView } from '../lib/views.js';

// Sandy, Dec 7: in the pool as @sandyk (U0BRW6H31SB). Her 2 PM ET call is on calendar B.
const sandy = { id: 'vSsC1VzaM881JZ5a3iAe', ghlUserId: 'vSsC1VzaM881JZ5a3iAe', name: 'Sandy Kim', email: 'sandyk@figandeagle.com', slackUserId: 'U0BRW6H31SB' };
const team = { people: [sandy], byId: new Map([[sandy.id, sandy]]), manager: { slackUserId: 'UDAVID' }, admins: [] };
const call = { id: 'bt9jaoSekYhY96aBK0mv', title: 'Shalini Gupta', startTime: '2026-12-07T14:00:00-05:00', calendarId: 'jBChHJVd25NLx7SAsVop' };
const ghl = { userEvents: async (id) => (id === sandy.ghlUserId ? [call] : []) };
const slack = { emailByUserId: async (id) => ({ U0BRW6H31SB: 'sandyk@figandeagle.com', U0B206V26AW: 'sandy@figandeagle.com' })[id] };
const cfg = { timezone: 'America/New_York' };

test('a pool member sees their own call', async () => {
  const r = await handoffCandidates(cfg, { ghl, team, slack, slackUserId: 'U0BRW6H31SB', now: Date.parse('2026-12-07T13:29:00-05:00') });
  assert.deepEqual(r.appointments.map((a) => a.title), ['Shalini Gupta']);
});

test('anyone can request: a closer outside the pool is found by Slack email', async () => {
  const kad = { id: 'KAD', name: 'Kad Smith', email: 'kad@figandeagle.com' };
  const g = { ...ghl, userByEmail: async (e) => (e === kad.email ? kad : null),
    userEvents: async (id) => (id === 'KAD' ? [{ ...call, id: 'k1', title: 'Kad call' }] : []) };
  const s = { emailByUserId: async () => 'kad@figandeagle.com' };
  const r = await handoffCandidates(cfg, { ghl: g, team, slack: s, slackUserId: 'UKAD' });
  assert.deepEqual(r.appointments.map((a) => [a.title, a.ownerName]), [['Kad call', 'Kad Smith']]);
});

test('no GHL user for the Slack email: says so, with the email, not "no appointments"', async () => {
  // Sandy's other Slack account (@sandy, sandy@figandeagle.com) has no GHL user.
  const g = { ...ghl, userByEmail: async () => null };
  const r = await handoffCandidates(cfg, { ghl: g, team, slack, slackUserId: 'U0B206V26AW' });
  assert.deepEqual(r, { appointments: [], unmatched: { email: 'sandy@figandeagle.com' } });
  assert.match(JSON.stringify(requestView(cfg, r)), /sandy@figandeagle.com/);
  assert.match(JSON.stringify(requestView(cfg, { appointments: [] })), /don't have any appointments/);
});

test('a manager outside the pool still sees every pool call', async () => {
  const g = { ...ghl, userByEmail: async () => null };
  const s = { emailByUserId: async () => 'david@figandeagle.com' };
  const r = await handoffCandidates(cfg, { ghl: g, team, slack: s, slackUserId: 'UDAVID' });
  assert.deepEqual(r.appointments.map((a) => a.title), ['Shalini Gupta']);
});
