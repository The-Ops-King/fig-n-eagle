// Whop webhook for another business's dispute / refund alerts (alerts.businesses in the config).
// URL: https://<deployment>/api/whop/alerts?business=<key>, signed with that business's own webhook
// secret (env named in alerts.businesses[].webhookSecretEnv). Only alert events are stored; anything
// else is answered and ignored. Posting happens in the background, like api/whop/webhook.
import { waitUntil } from '@vercel/functions';
import { verifyWhopSignature } from '../../lib/whop.js';
import { deps } from '../../lib/context.js';
import { ALERT_EVENTS, alertSources, sourceDeps, processAlert } from '../../lib/alerts.js';

export async function POST(request) {
  const d = deps();
  const key = new URL(request.url).searchParams.get('business');
  const source = alertSources(d.cfg).find((s) => !s.own && s.key === key);
  if (!source) return new Response('unknown business', { status: 404 });
  const secret = process.env[source.secretEnv];
  if (!secret) return new Response(`${source.secretEnv} is not set`, { status: 503 });

  const rawBody = await request.text();
  const ok = verifyWhopSignature({
    rawBody,
    id: request.headers.get('webhook-id'),
    timestamp: request.headers.get('webhook-timestamp'),
    signature: request.headers.get('webhook-signature'),
    secret,
  });
  if (!ok) {
    console.warn(`whop alerts ${source.key}: invalid signature (webhook-id ${request.headers.get('webhook-id')})`);
    return new Response('invalid signature', { status: 401 });
  }

  let event;
  try { event = JSON.parse(rawBody); } catch { return new Response('bad json', { status: 400 }); }
  console.log(`whop alerts ${source.key}: ${event.type} ${event.id || ''}`);
  if (!ALERT_EVENTS.has(event.type)) return Response.json({ ignored: event.type });

  const sd = sourceDeps(d, source);
  const eventId = event.id || request.headers.get('webhook-id');
  const isNew = await sd.store.insertAlertEvent(eventId, event.type, rawBody);
  if (isNew) waitUntil(processAlert(sd, eventId).catch((e) => console.error(e)));
  return Response.json({ received: eventId, business: source.key, duplicate: !isNew });
}
