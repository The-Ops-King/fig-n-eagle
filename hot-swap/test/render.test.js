import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderRoster } from '../lib/service.js';
import { loadConfig } from '../lib/config.js';
import { hourStart } from '../lib/time.js';

const cfg = loadConfig('fig-n-eagle');
const team = {
  manager: { name: 'David Hess', slackUserId: 'UDAVID' },
  byId: new Map([['g1', { name: 'Kad A', slackUserId: 'UKAD' }], ['g2', { name: 'Jake', slackUserId: 'UJAKE' }]]),
};

test('plan render: tags people, flags gaps and short hours, tags manager', () => {
  const day = '2026-11-25';
  const byHour = new Map([[8, [{ ghl_user_id: 'g1' }]], [14, [{ ghl_user_id: 'g2' }]]]);
  const twoAt2 = { ...cfg, coverage: { ...cfg.coverage, headcount: { default: 1, byHour: { 14: 2 } } } };
  const { text, blocks } = renderRoster(twoAt2, team, day, byHour, { phase: 'plan', now: hourStart(day, 0, cfg.timezone), hours: [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20] });
  const body = blocks[1].text.text;
  assert.match(text, /^Tomorrow's hot-swap plan/);
  assert.match(body, /\*8 AM\*: \*Kad A\*/); // plan: names only, no tag
  assert.doesNotMatch(body, /<@UKAD>/);
  assert.match(body, /⚠️ \*9 AM\*: \*NOT COVERED\*/);
  assert.match(body, /\*2 PM\*: \*Jake\*  ⚠️ short 1/);
  assert.equal(blocks[3].elements.length, 3);
});

test('confirm render strikes through hours already over', () => {
  const day = '2026-11-25';
  const { blocks } = renderRoster(cfg, team, day, new Map([[8, [{ ghl_user_id: 'g1' }]]]), { now: hourStart(day, 10, cfg.timezone), hours: [8, 9, 10] });
  assert.match(blocks[1].text.text, /~8 AM: Kad A~/);
});

test('today roster tags people', () => {
  const day = '2026-11-25';
  const { blocks } = renderRoster(cfg, team, day, new Map([[9, [{ ghl_user_id: 'g2' }]]]), { phase: 'confirm', now: hourStart(day, 0, cfg.timezone), hours: [9] });
  assert.match(blocks[1].text.text, /\*9 AM\*: <@UJAKE>/);
});

test('plan render: fully covered tomorrow is one line, buttons stay', () => {
  const day = '2026-11-25';
  const byHour = new Map([[8, [{ ghl_user_id: 'g1' }]], [9, [{ ghl_user_id: 'g2' }]]]);
  const { blocks } = renderRoster(cfg, team, day, byHour, { phase: 'plan', now: hourStart(day, 0, cfg.timezone), hours: [8, 9] });
  assert.equal(blocks[1].text.text, '✅ *Tomorrow is fully covered.*');
  assert.equal(blocks[3].elements.length, 3);
});

test('confirm render still lists hours when fully covered', () => {
  const day = '2026-11-25';
  const { blocks } = renderRoster(cfg, team, day, new Map([[9, [{ ghl_user_id: 'g2' }]]]), { phase: 'confirm', now: hourStart(day, 0, cfg.timezone), hours: [9] });
  assert.match(blocks[1].text.text, /\*9 AM\*: <@UJAKE>/);
});
