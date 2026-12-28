// A buyer signed their agreement: invites the second parent right away (lib/spouse.js).
// POST ?k=<key>: called by the GHL workflow AGREEMENT SIGNED, after it adds the signed tag. Needs only the
//   contact id. The tag is still checked in GHL, so a ping for someone who hasn't signed does nothing.
// GET ?t=<team link token>: shows the URL to paste into that GHL webhook action.
import { waitUntil } from '@vercel/functions';
import { deps } from '../../lib/context.js';
import { readToken } from '../../lib/token.js';
import { SIGNED_WEBHOOK, signedWebhookToken, inviteOnSign } from '../../lib/spouse.js';
import { authorized, json } from '../form/_auth.js';
import { pingedContact } from './_ping.js';

export async function GET(request) {
  if (!authorized(request)) return json({ error: 'invalid or expired link' }, 403);
  const url = new URL('/api/ghl/signed', request.url);
  url.searchParams.set('k', signedWebhookToken(deps()));
  return json({ webhookUrl: url.toString(), info: 'GHL workflow AGREEMENT SIGNED: action Webhook (POST) to this URL, after the signed tags are added.' });
}

export async function POST(request) {
  if (readToken(new URL(request.url).searchParams.get('k')) !== SIGNED_WEBHOOK) return json({ error: 'bad key' }, 401);
  const contactId = await pingedContact(request);
  if (!contactId) return json({ error: 'no contact id' }, 400);
  waitUntil(inviteOnSign(deps(), contactId)
    .then((r) => console.log('agreement signed', contactId, JSON.stringify(r)))
    .catch((e) => console.error('agreement signed ping failed', contactId, e)));
  return json({ received: contactId });
}
