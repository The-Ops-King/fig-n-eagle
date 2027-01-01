import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { toCents } from './terms.js';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'config');
const cache = new Map();

export function loadConfig(client = process.env.ONBOARDING_CLIENT) {
  if (!client) throw new Error('ONBOARDING_CLIENT is not set');
  if (!/^[a-z0-9-]+$/.test(client)) throw new Error(`Invalid client name: ${client}`);
  if (cache.has(client)) return cache.get(client);
  const cfg = JSON.parse(readFileSync(path.join(dir, `${client}.json`), 'utf8'));
  // Go-live is an env var (Vercel LAUNCHED_AT, then redeploy), so launching needs no code change.
  if (process.env.LAUNCHED_AT) cfg.launchedAt = process.env.LAUNCHED_AT.trim();
  // Second-parent invites are switched on the same way, per program (the Vercel env var in spouse.fromEnv, then redeploy).
  for (const { spouse } of cfg.programs || []) if (spouse?.fromEnv && process.env[spouse.fromEnv]) spouse.from = process.env[spouse.fromEnv].trim();
  validate(cfg);
  cache.set(client, cfg);
  return cfg;
}

export function validate(cfg) {
  const need = (cond, msg) => { if (!cond) throw new Error(`Config ${cfg.client}: ${msg}`); };
  need(cfg.timezone, 'timezone required');
  need(cfg.ghl?.locationId && cfg.ghl?.tokenEnv, 'ghl.locationId and ghl.tokenEnv required');
  need(cfg.ghl.salesPipelineId && cfg.ghl.stages?.wonPendingContract, 'ghl.salesPipelineId and ghl.stages.wonPendingContract required');
  need(Array.isArray(cfg.programs) && cfg.programs.length, 'programs required');
  const keys = new Set();
  const products = new Set();
  for (const p of cfg.programs) {
    need(p.key && p.name && p.tag && Array.isArray(p.whopProductIds) && Array.isArray(p.match), `program incomplete: ${JSON.stringify(p)}`);
    need(p.whopProductIds.length || p.match.length, `program ${p.key} needs whopProductIds or match (words in the Whop product name)`);
    need(!keys.has(p.key) && !keys.has(p.tag), `duplicate program key or tag ${p.key}`);
    keys.add(p.key);
    keys.add(p.tag);
    need(!p.spouse || (p.signedTag && p.spouse.tag && Array.isArray(p.spouse.alreadyTags) && p.spouse.alreadyTags.includes(p.spouse.tag)),
      `program ${p.key}: spouse needs a tag, alreadyTags (including that tag) and the program's signedTag`);
    const from = p.spouse?.from;
    need(from == null || (/^\d{4}-\d{2}-\d{2}T/.test(from) && Number.isFinite(Date.parse(from))),
      `program ${p.key}: spouse.from (${p.spouse?.fromEnv}) must be an ISO date and time (2026-12-29T18:00:00Z)`);
    for (const id of p.whopProductIds) { need(!products.has(id), `Whop product ${id} is in two programs`); products.add(id); }
  }
  need(Array.isArray(cfg.paymentTypes) && cfg.paymentTypes.length, 'paymentTypes required');
  const pay = cfg.payment || {};
  for (const t of [...(pay.financing || []), pay.deposit?.paymentType, ...Object.values(pay.paymentTypeByCount || {})].filter(Boolean)) {
    need(cfg.paymentTypes.includes(t), `payment type ${t} isn't in paymentTypes (the GHL Payment Type options)`);
  }
  need(!cfg.programs.some((p) => p.holdDeposits) || toCents(pay.deposit?.amount) > 0, 'a program with holdDeposits needs payment.deposit.amount');
  need((pay.deposit?.otherAmounts || []).every((a) => toCents(a) > 0), 'payment.deposit.otherAmounts must be amounts');
  need((pay.planCounts || []).every((n) => Number.isInteger(n) && n >= 2 && n <= 24), 'payment.planCounts must be whole numbers from 2 to 24');
  need(!pay.planInterval || (cfg.intervals || []).includes(pay.planInterval), 'payment.planInterval must be one of intervals');
  const cc = cfg.ghl.closerCalendars;
  need(!cc || (Array.isArray(cc.groupIds || []) && Array.isArray(cc.names || [])), 'ghl.closerCalendars takes groupIds and names arrays');
  for (const [key, list] of [['ghl.closerCalendars.except', cc?.except], ['ghl.postSaleCalendars', cfg.ghl.postSaleCalendars]]) {
    need(list == null || (Array.isArray(list) && list.every((c) => /^[A-Za-z0-9_]+$/.test(c?.id || ''))), `${key} takes a list of { id, name } calendars`);
  }
  validateAlerts(cfg, need);
  for (const c of cfg.ghl.checkouts || []) {
    need(/^\/[\w-]/.test(c.path || '') && cfg.programs.some((p) => p.key === c.program), `ghl.checkouts entry needs a /path and a program key: ${JSON.stringify(c)}`);
  }
  need(cfg.launchedAt == null || (/^\d{4}-\d{2}-\d{2}T/.test(cfg.launchedAt) && Number.isFinite(Date.parse(cfg.launchedAt))),
    'launchedAt must be an ISO date and time (2026-12-22T18:00:00Z)');
  const mf = cfg.missingForms;
  need(!mf || /^[CG][A-Z0-9]+$/.test(mf.slackChannel || ''), 'missingForms.slackChannel must be a Slack channel id (C...)');
  need(!mf?.from, 'missingForms.from was replaced by launchedAt');
  need(!mf || mf.hour == null || (Number.isInteger(mf.hour) && mf.hour >= 0 && mf.hour <= 23), 'missingForms.hour must be 0-23');
  need(!mf?.mention || /^[UW][A-Z0-9]+$/.test(mf.mention), 'missingForms.mention must be a Slack user id (U...)');
  need(Array.isArray(cfg.whop?.firstPaymentReasons) && cfg.whop.firstPaymentReasons.length, 'whop.firstPaymentReasons required');
}

const CHANNEL = /^[CG][A-Z0-9]+$/;

// alerts: this client's channels, plus other businesses whose Whop accounts send alerts here.
function validateAlerts(cfg, need) {
  const a = cfg.alerts;
  if (!a) return;
  need(a.slackChannel == null, 'alerts.slackChannel was replaced by alerts.slackChannels (a list)');
  const channels = (list, where) => need(Array.isArray(list) && list.length && list.every((c) => CHANNEL.test(c)) && new Set(list).size === list.length,
    `${where}.slackChannels must be a list of different Slack channel ids (C...)`);
  channels(a.slackChannels, 'alerts');
  const keys = new Set([cfg.client]);
  for (const b of a.businesses || []) {
    need(/^[a-z0-9-]+$/.test(b.key || '') && !keys.has(b.key), `alerts.businesses: key must be lowercase-with-dashes and unique (not the client): ${b.key}`);
    keys.add(b.key);
    need(b.name, `alerts.businesses ${b.key}: name required (shown on every alert)`);
    need(/^[A-Z][A-Z0-9_]*$/.test(b.webhookSecretEnv || '') && b.webhookSecretEnv !== cfg.whop?.webhookSecretEnv,
      `alerts.businesses ${b.key}: webhookSecretEnv must be its own env var name`);
    channels(b.slackChannels, `alerts.businesses ${b.key}`);
  }
}

// The settings paymentOptions() in terms.js takes (amounts in cents).
export function paymentSettings(cfg) {
  const p = cfg.payment || {};
  return {
    financing: p.financing || [],
    deposit: p.deposit ? { amountCents: toCents(p.deposit.amount), otherCents: (p.deposit.otherAmounts || []).map(toCents), paymentType: p.deposit.paymentType ?? null } : null,
    planCounts: p.planCounts || [],
    planInterval: p.planInterval || 'month',
    paymentTypeByCount: p.paymentTypeByCount || {},
  };
}
