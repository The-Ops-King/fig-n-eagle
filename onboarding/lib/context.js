import { loadConfig } from './config.js';
import { ghlClient } from './ghl.js';
import { slackClient } from './slack.js';
import { neonStore } from './db.js';

// Public base URL of this deployment, for form links. Set APP_BASE_URL to the production domain;
// Vercel's own URL is only a fallback (preview URLs change on every deploy).
export function baseUrl() {
  if (process.env.APP_BASE_URL) return process.env.APP_BASE_URL.replace(/\/$/, '');
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
  throw new Error('Missing env APP_BASE_URL');
}

export function deps() {
  const cfg = loadConfig();
  return { cfg, ghl: ghlClient(cfg), slack: slackClient(), store: neonStore(cfg.client), baseUrl: baseUrl(), secret: process.env.FORM_SECRET };
}
