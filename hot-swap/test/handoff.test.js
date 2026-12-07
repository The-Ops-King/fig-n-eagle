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
  assert.equal(r.notInPool, false);
  assert.deepEqual(r.appointments.map((a) => a.title), ['Shalini Gupta']);
});

test('someone the app cannot match to the pool is told so, not "no appointments"', async () => {
  // Sandy's other Slack account (@sandy, sandy@figandeagle.com) isn't linked to her GHL user.
  const r = await handoffCandidates(cfg, { ghl, team, slack, slackUserId: 'U0B206V26AW' });
  assert.deepEqual(r, { appointments: [], notInPool: true });
  assert.match(JSON.stringify(requestView(cfg, r)), /not in the hot-swap pool/);
  assert.match(JSON.stringify(requestView(cfg, { appointments: [], notInPool: false })), /don't have any appointments/);
});
