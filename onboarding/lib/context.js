import { loadConfig } from './config.js';
import { ghlClient } from './ghl.js';
import { neonStore } from './db.js';

export function deps() {
  const cfg = loadConfig();
  return { cfg, ghl: ghlClient(cfg), store: neonStore(cfg.client), secret: process.env.FORM_SECRET };
}
