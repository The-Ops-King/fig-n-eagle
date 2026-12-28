// Second parent on a submitted form: POST ?t=<token>&p=<payment id> with the four partner fields.
import { waitUntil } from '@vercel/functions';
import { deps } from '../../lib/context.js';
import { saveSpouse, FormError } from '../../lib/service.js';
import { inviteSpouses } from '../../lib/spouse.js';
import { authorized, paymentParam, json } from './_auth.js';

export async function POST(request) {
  if (!authorized(request)) return json({ errors: ['This link is invalid or has expired.'] }, 403);
  const id = paymentParam(request);
  if (!id) return json({ errors: ['Pick a payment first.'] }, 400);
  let body;
  try { body = await request.json(); } catch { return json({ errors: ['Bad request.'] }, 400); }
  try {
    const d = deps();
    const result = await saveSpouse(d, id, body);
    // The buyer may have signed already: then this second parent is invited now.
    waitUntil(d.store.get(id).then((row) => inviteSpouses(d, row.contact_id)).catch((e) => console.error('second parent invite failed', id, e)));
    return json(result);
  } catch (e) {
    if (e instanceof FormError) return json({ errors: e.errors }, e.status);
    console.error('second parent save failed', id, e);
    return json({ errors: ['Saving failed. Try again in a minute.'] }, 502);
  }
}
