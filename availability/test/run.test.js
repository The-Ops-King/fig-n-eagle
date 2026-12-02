import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBusiness } from '../lib/run.js';
import { eventText, buildMessage } from '../lib/slack.js';
import { loadConfig } from '../lib/config.js';

const M = 60_000, H = 60 * M;
const now = Date.UTC(2026, 11, 2, 14);
const rules = { minCalls: 6, clearCalls: 8, cooldownHours: 12, tightenCooldownHours: 24, lowReminderHours: 24, checkMinutes: 60, fastCheckMinutes: 10, fastAfterChangeMinutes: 60, longWindowDays: 6, longWindowHours: 48, minWindowDays: 1, confirmChecks: 2, errorChecks: 3 };
const biz = {
  key: 'fe', name: 'Fig & Eagle', timezone: 'America/New_York', locationId: 'LOC',
  settingsUrl: 'https://x/{locationId}/{calendarId}', calendars: [{ id: 'A', name: 'Call (A)' }, { id: 'B', name: 'Call (B)' }],
};
const ghl = {
  async calendar(id) {
    if (id === 'B') throw new Error('GHL 404');
    return { allowBookingFor: 3, allowBookingForUnit: 'days', slotDuration: 45, slotDurationUnit: 'mins',
      teamMembers: [{ userId: 'u1', selected: true }, { userId: 'u2', selected: false }] };
  },
  async freeSlots(cal, user) { assert.equal(user, 'u1'); return [now + H, now + 2 * H]; },
};

test('checkBusiness posts once per run, then saves every calendar', async () => {
  const saved = [], posts = [];
  const res = await checkBusiness(biz, rules, {
    now, ghl, loadRows: async () => new Map(), saveRow: async (id, b, row) => saved.push([id, row]), post: async (p) => posts.push(p),
  });
  assert.equal(posts.length, 1);
  assert.match(posts[0].blocks[1].text.text, /Call \(A\)\* is running low: 2 open calls left in its 3-day window/);
  assert.equal(posts[0].blocks[1].accessory.url, 'https://x/LOC/A');
  assert.equal(saved.length, 2);
  assert.equal(res.checked[1].error, 'GHL 404');
});
test('nothing is saved when Slack fails, so the alert is retried', async () => {
  const saved = [];
  await assert.rejects(checkBusiness(biz, rules, {
    now, ghl, loadRows: async () => new Map(), saveRow: async () => saved.push(1), post: async () => { throw new Error('slack down'); },
  }));
  assert.equal(saved.length, 0);
});
test('copy has no dashes and reads correctly for each case', () => {
  const ctx = { rules, timezone: 'America/New_York', now };
  const r = { window: 7, calls: 30, byDay: [4, 9, 14, 18, 22, 26, 30], suggestDays: 2 };
  const texts = [
    eventText({ type: 'status', to: 'shrink' }, { name: 'S' }, r, ctx),
    eventText({ type: 'status', to: 'low' }, { name: 'S' }, { ...r, calls: 3 }, ctx),
    eventText({ type: 'status', to: 'ok' }, { name: 'S' }, r, ctx),
    eventText({ type: 'long', since: now - 50 * H }, { name: 'S' }, r, ctx),
  ];
  assert.match(texts[0], /and 9 of them are in the first 2 days\. The window could come down to 2 days/);
  assert.match(texts[1], /needs more closer hours/);
  assert.match(texts[3], /since Mon 11\/30 \(2 days\)/);
  for (const t of texts) assert.doesNotMatch(t, /[—–]/);
  assert.ok(buildMessage('FE', [{ text: texts[0] }]).text.length < 3000);
});
test('shipped config is valid', () => {
  const cfg = loadConfig();
  assert.equal(cfg.businesses[0].calendars.length, 4);
});
test('mapLimit keeps order and never runs more than the limit at once', async () => {
  const { mapLimit } = await import('../lib/run.js');
  let active = 0, peak = 0;
  const out = await mapLimit([1, 2, 3, 4, 5, 6, 7], 3, async (x) => {
    active++; peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 5));
    active--; return x * 2;
  });
  assert.deepEqual(out, [2, 4, 6, 8, 10, 12, 14]);
  assert.equal(peak, 3);
});

test('isDue: hourly normally, every 10 minutes while low or for an hour after the window grows', async () => {
  const { isDue } = await import('../lib/run.js');
  const at = (min) => new Date(now - min * M);
  assert.equal(isDue(null, now, rules), true);
  assert.equal(isDue({ status: 'ok', checked_at: at(10) }, now, rules), false);
  assert.equal(isDue({ status: 'ok', checked_at: at(59.5) }, now, rules), true);
  assert.equal(isDue({ status: 'low', checked_at: at(10) }, now, rules), true);
  assert.equal(isDue({ status: 'ok', pending_status: 'low', checked_at: at(10) }, now, rules), true);
  assert.equal(isDue({ status: 'ok', fast_until: new Date(now + 5 * M), checked_at: at(10) }, now, rules), true);
  assert.equal(isDue({ status: 'ok', fast_until: new Date(now - 5 * M), checked_at: at(10) }, now, rules), false);
});
test('checkBusiness skips calendars that are not due unless all is set', async () => {
  const rows = new Map([['A', { status: 'ok', checked_at: new Date(now - 10 * M) }]]);
  const base = { now, ghl, loadRows: async () => rows, saveRow: async () => {}, post: async () => {} };
  const res = await checkBusiness(biz, rules, base);
  assert.deepEqual(res.skipped, ['Call (A)']);
  assert.equal((await checkBusiness(biz, rules, { ...base, all: true })).skipped.length, 0);
});
