import { test } from 'node:test';
import assert from 'node:assert/strict';
import { upsertMessage } from '../lib/service.js';

const cfg = { slack: { channelId: 'C_NOW' } };
const slackErr = (code) => Object.assign(new Error(`Slack: ${code}`), { slackError: code });

function fakeSlack({ updateError } = {}) {
  const calls = [];
  return {
    calls,
    update: async (channel, ts, text) => { calls.push(['update', channel, ts, text]); if (updateError) throw slackErr(updateError); return { ok: true }; },
    post: async (channel, text) => { calls.push(['post', channel, text]); return { channel, ts: '999.1' }; },
  };
}

test('edits the saved message when it still exists', async () => {
  const slack = fakeSlack();
  const out = await upsertMessage(cfg, slack, { channel: 'C_NOW', ts: '1.1' }, 'hi', []);
  assert.deepEqual(out, { channel: 'C_NOW', ts: '1.1', posted: false });
  assert.deepEqual(slack.calls.map((c) => c[0]), ['update']);
});

test('posts a fresh message when none was saved', async () => {
  const slack = fakeSlack();
  const out = await upsertMessage(cfg, slack, null, 'hi', []);
  assert.deepEqual(out, { channel: 'C_NOW', ts: '999.1', posted: true });
  assert.deepEqual(slack.calls.map((c) => c[0]), ['post']);
});

for (const code of ['message_not_found', 'channel_not_found']) {
  test(`posts a fresh message when the saved one is gone (${code})`, async () => {
    const slack = fakeSlack({ updateError: code });
    const out = await upsertMessage(cfg, slack, { channel: 'C_NOW', ts: '1.1' }, 'hi', []);
    assert.equal(out.posted, true);
    assert.equal(out.ts, '999.1');
    assert.deepEqual(slack.calls.map((c) => c[0]), ['update', 'post']);
  });
}

test('posts in the configured channel when the saved message is in another channel', async () => {
  const slack = fakeSlack();
  const out = await upsertMessage(cfg, slack, { channel: 'C_OLD', ts: '1.1' }, 'hi', []);
  assert.deepEqual(out, { channel: 'C_NOW', ts: '999.1', posted: true });
  assert.deepEqual(slack.calls, [['post', 'C_NOW', 'hi']]);
});

test('uses the replacement (no tags) only when re-posting a deleted message', async () => {
  const slack = fakeSlack({ updateError: 'message_not_found' });
  await upsertMessage(cfg, slack, { channel: 'C_NOW', ts: '1.1' }, 'hi <@U1>', [], { text: 'hi', blocks: [] });
  assert.deepEqual(slack.calls[1], ['post', 'C_NOW', 'hi']);
  const first = fakeSlack();
  await upsertMessage(cfg, first, null, 'hi <@U1>', [], { text: 'hi', blocks: [] });
  assert.deepEqual(first.calls[0], ['post', 'C_NOW', 'hi <@U1>']);
});

test('other Slack errors still surface', async () => {
  const slack = fakeSlack({ updateError: 'invalid_blocks' });
  await assert.rejects(upsertMessage(cfg, slack, { channel: 'C_NOW', ts: '1.1' }, 'hi', []), /invalid_blocks/);
});
