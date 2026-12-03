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
  assert.equal(posts[0].blocks[1].text.text, '*RUNNING LOW:* Call (A)\nTime Slots Available: 2\nSuggested: Open to 4 days');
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
test('every alert reads as label, slots, suggestion', () => {
  const ctx = { rules, timezone: 'America/New_York', now };
  const r = { status: 'shrink', window: 7, calls: 30, byDay: [4, 9, 14, 18, 22, 26, 30], suggestDays: 3 };
  const t = (ev, extra = {}) => eventText(ev, { name: 'S' }, { ...r, ...extra }, ctx);
  assert.equal(t({ type: 'status', to: 'shrink' }), '*ROOM TO TIGHTEN:* S\nTime Slots Available: 30 in 7 days\nSuggested: Shorten to 3 days (still 14 slots)');
  assert.equal(t({ type: 'status', to: 'low' }, { window: 3, calls: 5, suggestDays: 4 }), '*RUNNING LOW:* S\nTime Slots Available: 5\nSuggested: Open to 4 days');
  assert.equal(t({ type: 'status', from: 'low', to: 'low', reason: 'extended' }, { window: 4, calls: 5, suggestDays: 5 }), '*STILL LOW AFTER CHANGE:* S\nTime Slots Available: 5\nWindow: 4 days\nSuggested: Open to 5 days');
  assert.match(t({ type: 'status', from: 'low', to: 'low', reason: 'reminder' }, { window: 3, calls: 5, suggestDays: 4 }), /^\*STILL LOW \(REMINDER\):\* S\n/);
  assert.match(t({ type: 'status', to: 'low' }, { calls: 3 }), /Window: 7 days\nSuggested: Add closer hours/);
  assert.equal(t({ type: 'long', since: now - 50 * H }), '*WINDOW LONG:* S\nWindow: 7 days since Mon 11/30 (2 days)\nTime Slots Available: 30\nSuggested: Shorten to 3 days');
  assert.match(t({ type: 'status', to: 'ok' }, { window: 3, calls: 18 }), /^\*BACK IN RANGE:\* S\nTime Slots Available: 18/);
  assert.match(t({ type: 'error', checks: 3, message: 'GHL 401' }), /^\*CAN'T READ:\* S\n/);
  for (const ev of [{ type: 'status', to: 'shrink' }, { type: 'status', to: 'low' }, { type: 'long', since: now - 50 * H }]) assert.doesNotMatch(t(ev), /[—–]/);
  const msg = buildMessage('FE', [{ text: t({ type: 'status', to: 'shrink' }) }, { text: t({ type: 'status', to: 'low' }) }]);
  assert.equal(msg.text, 'FE booking availability: ROOM TO TIGHTEN: S, RUNNING LOW: S');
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
