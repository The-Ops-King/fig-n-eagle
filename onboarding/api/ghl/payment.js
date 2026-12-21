// GHL checkout payments (lib/ghlpay.js).
// POST ?k=<key>: called by the GHL workflow "Payment Received -> Webhook". Needs only the contact id
//   (contact_id, contactId or contact.id in the body; GHL's standard webhook payload has contact_id).
// GET ?t=<team link token>: shows the URL to paste into that GHL webhook action.
import { waitUntil } from '@vercel/functions';
import { deps } from '../../lib/context.js';
import { readToken } from '../../lib/token.js';
import { GHL_WEBHOOK, ghlWebhookToken, ingestContact } from '../../lib/ghlpay.js';
import { authorized, json } from '../form/_auth.js';

export async function GET(request) {
  if (!authorized(request)) return json({ error: 'invalid or expired link' }, 403);
  const d = deps();
  const url = new URL('/api/ghl/payment', request.url);
  url.searchParams.set('k', ghlWebhookToken(d));
  return json({ webhookUrl: url.toString(), info: 'GHL workflow: trigger Payment Received, action Webhook (POST) to this URL.' });
}

export async function POST(request) {
  if (readToken(new URL(request.url).searchParams.get('k')) !== GHL_WEBHOOK) return json({ error: 'bad key' }, 401);
  let body = {};
  try { body = await request.json(); } catch { /* GHL can send an empty body; the id may be in the query */ }
  const contactId = body.contact_id || body.contactId || body.contact?.id || new URL(request.url).searchParams.get('contact_id');
  if (!contactId || !/^[A-Za-z0-9]{10,40}$/.test(contactId)) return json({ error: 'no contact id' }, 400);
  const d = deps();
  // GHL can fire before the transaction is listed: look again shortly; the hourly sweep is the backstop.
  waitUntil((async () => {
    for (const wait of [0, 15_000, 45_000]) {
      if (wait) await new Promise((r) => setTimeout(r, wait));
      if (await ingestContact(d, contactId)) return;
    }
  })().catch((e) => console.error('GHL payment ping failed', contactId, e)));
  return json({ received: contactId });
}
