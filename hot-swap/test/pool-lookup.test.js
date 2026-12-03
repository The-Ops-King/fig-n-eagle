import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ghlUserForSlack } from '../lib/service.js';

const cfg = {
  pool: {
    include: [{ name: 'Khaled', ghlUserId: 'G2', email: 'Khaled@x.com', slackUserId: 'U2' }],
    slackUserIds: { G3: 'U3' },
  },
};
const team = { people: [{ name: 'Tyler', ghlUserId: 'G1', email: 'tyler@x.com', slackUserId: 'U1' }] };
const noLookups = {
  slack: { emailByUserId: async () => { throw new Error('should not call Slack'); } },
  ghl: { userByEmail: async () => { throw new Error('should not call GHL'); }, user: async () => { throw new Error('should not call GHL'); } },
};

test('pool members and config people resolve by Slack ID without email lookups', async () => {
  assert.deepEqual(await ghlUserForSlack(cfg, { ...noLookups, team }, 'U1'), { user: { ghlUserId: 'G1', name: 'Tyler', email: 'tyler@x.com' } });
  assert.deepEqual(await ghlUserForSlack(cfg, { ...noLookups, team }, 'U2'), { user: { ghlUserId: 'G2', name: 'Khaled', email: 'khaled@x.com' } });
});

test('pool.slackUserIds maps to a GHL user', async () => {
  const ghl = { user: async (id) => (id === 'G3' ? { id: 'G3', firstName: 'Sam', lastName: 'Lee', email: 'sam@x.com' } : null) };
  assert.deepEqual(await ghlUserForSlack(cfg, { ghl, slack: noLookups.slack, team }, 'U3'), { user: { ghlUserId: 'G3', name: 'Sam Lee', email: 'sam@x.com' } });
});

test('others match by email, with a specific reason when they do not', async () => {
  const ghl = { userByEmail: async (e) => (e === 'new@x.com' ? { id: 'G9', name: 'New Person', email: 'new@x.com' } : null) };
  const slack = (r) => ({ emailByUserId: async () => { if (r instanceof Error) throw r; return r; } });
  assert.equal((await ghlUserForSlack(cfg, { ghl, slack: slack('new@x.com'), team }, 'U9')).user.ghlUserId, 'G9');
  assert.match((await ghlUserForSlack(cfg, { ghl, slack: slack('other@x.com'), team }, 'U9')).error, /No GHL user has the email other@x.com/);
  assert.match((await ghlUserForSlack(cfg, { ghl, slack: slack(null), team }, 'U9')).error, /Slack profile has no email/);
  const scope = Object.assign(new Error('Slack users.info: missing_scope'), { slackError: 'missing_scope' });
  assert.match((await ghlUserForSlack(cfg, { ghl, slack: slack(scope), team }, 'U9')).error, /missing the users:read.email scope/);
});

test('personalCalendarFor finds the one group calendar owned only by that user', async () => {
  const { personalCalendarFor } = await import('../lib/service.js');
  const cals = [
    { id: 'C1', name: 'Family Clarity Call Vince', teamMembers: [{ userId: 'G1' }] },
    { id: 'C2', name: 'Round robin', teamMembers: [{ userId: 'G1' }, { userId: 'G2' }] },
    { id: 'C3', name: 'Sandy', teamMembers: [{ userId: 'G3' }] },
    { id: 'C4', name: 'Copy of Sandy', teamMembers: [{ userId: 'G3' }] },
  ];
  const ghl = { calendarsInGroup: async () => cals };
  const c = { pool: { calendarGroupId: 'grp' } };
  assert.equal((await personalCalendarFor(c, ghl, 'G1')).id, 'C1');
  assert.equal(await personalCalendarFor(c, ghl, 'G2'), null);
  assert.equal(await personalCalendarFor(c, ghl, 'G3'), null); // two candidates: don't guess
  assert.equal(await personalCalendarFor({ pool: {} }, ghl, 'G1'), null);
});

test('isManager covers the manager and admins only', async () => {
  const { isManager } = await import('../lib/service.js');
  const team = { manager: { slackUserId: 'UD' }, admins: ['UT'] };
  assert.ok(isManager(team, 'UD'));
  assert.ok(isManager(team, 'UT'));
  assert.ok(!isManager(team, 'UX'));
  assert.ok(!isManager({ manager: {} }, undefined));
});
