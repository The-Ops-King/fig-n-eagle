// Whop webhook: payment.succeeded (closer form) and dispute / refund events (Slack alerts). URL: https://<deployment>/api/whop/webhook
// Whop wants a 2xx within 5 seconds and retries on failure, so the payment is stored first
// (idempotent on the payment id), answered, and then handled in the background. Anything that
// fails later is retried by the hourly cron, not by Whop.
import { waitUntil } from '@vercel/functions';
import { verifyWhopSignature, normalizePayment } from '../../lib/whop.js';
import { deps } from '../../lib/context.js';
import { processPayment } from '../../lib/service.js';
import { ALERT_EVENTS, processAlert } from '../../lib/alerts.js';

export async function POST(request) {
  const rawBody = await request.text();
  const d = deps();
  const ok = verifyWhopSignature({
    rawBody,
    id: request.headers.get('webhook-id'),
    timestamp: request.headers.get('webhook-timestamp'),
    signature: request.headers.get('webhook-signature'),
    secret: process.env[d.cfg.whop.webhookSecretEnv],
  });
  if (!ok) {
    console.warn(`whop webhook ${d.cfg.client}: invalid signature (webhook-id ${request.headers.get('webhook-id')})`);
    return new Response('invalid signature', { status: 401 });
  }

  let event;
  try { event = JSON.parse(rawBody); } catch { return new Response('bad json', { status: 400 }); }
  console.log(`whop webhook ${d.cfg.client}: ${event.type} ${event.id || ''}`);
  if (ALERT_EVENTS.has(event.type) && d.cfg.alerts) {
    const eventId = event.id || request.headers.get('webhook-id');
    const isNew = await d.store.insertAlertEvent(eventId, event.type, rawBody);
    if (isNew) waitUntil(processAlert(d, eventId).catch((e) => console.error(e)));
    return Response.json({ received: eventId, duplicate: !isNew });
  }
  if (event.type !== 'payment.succeeded') return Response.json({ ignored: event.type });

  const payment = normalizePayment(event);
  if (!payment.id) return new Response('no payment id', { status: 400 });
  const isNew = await d.store.insertPayment(payment, rawBody);
  if (isNew) waitUntil(processPayment(d, payment.id).catch((e) => console.error(e)));
  return Response.json({ received: payment.id, duplicate: !isNew });
}
