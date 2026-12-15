import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'config');
const cache = new Map();

export function loadConfig(client = process.env.ONBOARDING_CLIENT) {
  if (!client) throw new Error('ONBOARDING_CLIENT is not set');
  if (!/^[a-z0-9-]+$/.test(client)) throw new Error(`Invalid client name: ${client}`);
  if (cache.has(client)) return cache.get(client);
  const cfg = JSON.parse(readFileSync(path.join(dir, `${client}.json`), 'utf8'));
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
    need(p.key && p.name && Array.isArray(p.whopProductIds) && Array.isArray(p.presets), `program incomplete: ${JSON.stringify(p)}`);
    need(!keys.has(p.key), `duplicate program key ${p.key}`);
    keys.add(p.key);
    for (const id of p.whopProductIds) { need(!products.has(id), `Whop product ${id} is in two programs`); products.add(id); }
    for (const preset of p.presets) {
      need(Array.isArray(preset.rows) && preset.rows.length, `preset without rows in ${p.key}`);
      need(preset.paymentType == null || cfg.paymentTypes?.includes(preset.paymentType), `preset payment type ${preset.paymentType} isn't in paymentTypes`);
    }
  }
  need(Array.isArray(cfg.paymentTypes) && cfg.paymentTypes.length, 'paymentTypes required');
  const pay = cfg.payment || {};
  for (const t of [...(pay.financing || []), pay.deposit?.paymentType, ...Object.values(pay.paymentTypeByCount || {})].filter(Boolean)) {
    need(cfg.paymentTypes.includes(t), `payment type ${t} isn't in paymentTypes (the GHL Payment Type options)`);
  }
  need(Array.isArray(cfg.whop?.firstPaymentReasons) && cfg.whop.firstPaymentReasons.length, 'whop.firstPaymentReasons required');
  need(cfg.slack?.manager?.slackUserId, 'slack.manager.slackUserId required');
  const bh = cfg.businessHours;
  need(bh && Array.isArray(bh.days) && Number.isInteger(bh.start) && Number.isInteger(bh.end) && bh.start < bh.end, 'businessHours invalid');
}

// The settings paymentOptions() in terms.js takes (amounts in cents).
export function paymentSettings(cfg) {
  const p = cfg.payment || {};
  return {
    financing: p.financing || [],
    deposit: p.deposit ? { amountCents: Math.round(p.deposit.amount * 100), paymentType: p.deposit.paymentType ?? null } : null,
    paymentTypeByCount: p.paymentTypeByCount || {},
  };
}
