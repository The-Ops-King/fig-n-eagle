// Hourly (vercel.json). Manual run: GET /api/cron/check with header Authorization: Bearer $CRON_SECRET
import { loadConfig } from '../../lib/config.js';
import { ghlClient } from '../../lib/ghl.js';
import { loadRows, saveRow } from '../../lib/db.js';
import { postWebhook } from '../../lib/slack.js';
import { checkBusiness } from '../../lib/run.js';

export async function GET(request) {
  if (!process.env.CRON_SECRET || request.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    return new Response('unauthorized', { status: 401 });
  }
  const config = loadConfig();
  const now = Date.now();
  const out = {};
  let failed = false;
  for (const biz of config.businesses) {
    try {
      out[biz.key] = await checkBusiness(biz, config.rules, {
        now,
        ghl: ghlClient(process.env[biz.tokenEnv]),
        loadRows,
        saveRow,
        post: (payload) => postWebhook(process.env[biz.webhookEnv], payload),
      });
    } catch (e) {
      failed = true;
      console.error(`check failed for ${biz.key}`, e);
      out[biz.key] = { error: e.message };
    }
  }
  return Response.json(out, { status: failed ? 500 : 200 });
}
