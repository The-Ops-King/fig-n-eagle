import { loadConfig } from './config.js';
import { ghlClient } from './ghl.js';
import { neonStore } from './db.js';
import { slackClient } from './slack.js';

export function deps() {
  const cfg = loadConfig();
  return { cfg, ghl: ghlClient(cfg), slack: slackClient(), store: neonStore(cfg.client), storeFor: (client) => neonStore(client), secret: process.env.FORM_SECRET,
    agreementWebhookUrl: process.env.GHL_AGREEMENT_WEBHOOK_URL || null };
}
