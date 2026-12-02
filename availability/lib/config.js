import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'config', 'businesses.json');

export function loadConfig() {
  const cfg = JSON.parse(readFileSync(file, 'utf8'));
  const need = (cond, msg) => { if (!cond) throw new Error(`config/businesses.json: ${msg}`); };
  const r = cfg.rules || {};
  for (const k of ['minCalls', 'clearCalls', 'longWindowDays', 'longWindowHours', 'minWindowDays', 'confirmChecks', 'errorChecks', 'cooldownHours', 'tightenCooldownHours', 'checkMinutes', 'fastCheckMinutes', 'fastAfterChangeMinutes']) {
    need(Number.isFinite(r[k]) && r[k] > 0, `rules.${k} must be a positive number`);
  }
  need(Number.isFinite(r.lowReminderHours) && r.lowReminderHours >= 0, 'rules.lowReminderHours must be 0 (never) or more');
  need(r.clearCalls >= r.minCalls, 'rules.clearCalls must be at least rules.minCalls');
  need(Array.isArray(cfg.businesses) && cfg.businesses.length, 'businesses required');
  const ids = new Set();
  for (const b of cfg.businesses) {
    need(b.key && b.name && b.timezone && b.locationId && b.tokenEnv && b.webhookEnv && b.settingsUrl, `business ${b.key || '?'} is missing fields`);
    need(Array.isArray(b.calendars) && b.calendars.length, `business ${b.key} has no calendars`);
    for (const c of b.calendars) {
      need(c.id && c.name, `calendar entry incomplete in ${b.key}`);
      need(!ids.has(c.id), `calendar ${c.id} listed twice`);
      ids.add(c.id);
    }
  }
  return cfg;
}
