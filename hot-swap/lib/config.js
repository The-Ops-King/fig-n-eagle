import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { HOLIDAYS, holidayOn } from './holidays.js';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'config');
const cache = new Map();

export function loadConfig(client = process.env.HOT_SWAP_CLIENT) {
  if (!client) throw new Error('HOT_SWAP_CLIENT is not set');
  if (!/^[a-z0-9-]+$/.test(client)) throw new Error(`Invalid client name: ${client}`);
  if (cache.has(client)) return cache.get(client);
  const cfg = JSON.parse(readFileSync(path.join(dir, `${client}.json`), 'utf8'));
  validate(cfg);
  cache.set(client, cfg);
  return cfg;
}

function validate(cfg) {
  const need = (cond, msg) => { if (!cond) throw new Error(`Config ${cfg.client}: ${msg}`); };
  need(cfg.timezone, 'timezone required');
  need(cfg.ghl?.locationId && cfg.ghl?.tokenEnv, 'ghl.locationId and ghl.tokenEnv required');
  const c = cfg.coverage;
  need(c && Number.isInteger(c.firstHour) && Number.isInteger(c.lastHour) && c.firstHour <= c.lastHour, 'coverage.firstHour/lastHour invalid');
  need(c.maxHoursPerDayLimit == null || (Number.isInteger(c.maxHoursPerDayLimit) && c.maxHoursPerDayLimit >= (c.maxHoursPerDay ?? 1)), 'coverage.maxHoursPerDayLimit must be a whole number, at least maxHoursPerDay');
  need((c.daysOff || []).every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)), 'coverage.daysOff must be YYYY-MM-DD dates');
  need(Array.isArray(c.holidays ?? []) && (c.holidays ?? []).every((h) => Object.hasOwn(HOLIDAYS, h)), `coverage.holidays must be a list of: ${Object.keys(HOLIDAYS).join(', ')}`);
  const pool = cfg.pool;
  need(pool && typeof pool === 'object' && !Array.isArray(pool), 'pool must be an object');
  const ids = new Set();
  for (const p of pool.include || []) {
    need(p.ghlUserId && p.availabilityCalendarId && p.name, `pool.include entry incomplete: ${JSON.stringify(p)}`);
    need(!ids.has(p.ghlUserId), `duplicate ghlUserId ${p.ghlUserId}`);
    ids.add(p.ghlUserId);
  }
}

export function headcountFor(cfg, hour) {
  const h = cfg.coverage.headcount || {};
  return h.byHour?.[String(hour)] ?? h.default ?? 1;
}

export function coverageHours(cfg) {
  const out = [];
  for (let h = cfg.coverage.firstHour; h <= cfg.coverage.lastHour; h++) out.push(h);
  return out;
}

// Hours to cover on `day` (YYYY-MM-DD), applying rules: date rule > config holidays and daysOff > weekday rule > config.
// Returns { hours, source } where source is 'date' | 'weekday' | 'default', plus `holiday` (its
// name) when a holiday is what turned the day off.
export function dayCoverage(cfg, day, rules = [], weekday) {
  const find = (kind, key) => rules.find((r) => r.kind === kind && String(r.key) === String(key));
  const dateRule = find('date', day);
  const holiday = dateRule ? null : holidayOn(day, cfg.coverage.holidays);
  if (holiday) return { hours: [], source: 'date', holiday };
  if (!dateRule && (cfg.coverage.daysOff || []).includes(day)) return { hours: [], source: 'date' };
  const rule = dateRule || find('weekday', weekday);
  if (rule) {
    if (rule.mode === 'off') return { hours: [], source: rule.kind, rule };
    const out = [];
    for (let h = rule.first_hour; h <= rule.last_hour; h++) out.push(h);
    return { hours: out, source: rule.kind, rule };
  }
  return { hours: cfg.coverage.days.includes(weekday) ? coverageHours(cfg) : [], source: 'default' };
}
