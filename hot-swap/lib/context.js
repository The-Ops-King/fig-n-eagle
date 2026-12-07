import { loadConfig } from './config.js';
import { ghlClient } from './ghl.js';
import { slackClient } from './slack.js';
import { resolvePeople } from './service.js';
import { poolVersion } from './db.js';

const TEAM_TTL_MS = 10 * 60_000;
let teamCache = null; // survives across warm invocations

// Cheap, synchronous pieces: safe to build before answering Slack's 3-second deadline.
export function baseContext() {
  const cfg = loadConfig();
  if (!cfg.slack.channelId) throw new Error(`Config ${cfg.client}: slack.channelId is empty`);
  return { cfg, ghl: ghlClient(cfg), slack: slackClient() };
}

export function resetTeamCache() { teamCache = null; }

// Full context including the Slack <-> GHL people mapping (needs Slack API calls).
// The team is cached per server instance for TEAM_TTL_MS, and reloaded sooner when the pool
// changed (an add or remove handled by another instance), so someone just added is known
// everywhere on their very next click. force=true always reloads.
export async function context(base = baseContext(), { force = false } = {}) {
  const version = await poolVersion(base.cfg.client).catch(() => null);
  const stale = !teamCache || teamCache.client !== base.cfg.client || Date.now() - teamCache.at > TEAM_TTL_MS
    || (version !== null && version !== teamCache.version);
  if (force || stale) {
    teamCache = { client: base.cfg.client, at: Date.now(), version, team: await resolvePeople(base.cfg, base.slack, base.ghl) };
  }
  return { ...base, team: teamCache.team };
}
