// Second parent on a submitted form: POST ?t=<token>&p=<payment id> with the four partner fields.
import { deps } from '../../lib/context.js';
import { saveSpouse, FormError } from '../../lib/service.js';
import { authorized, paymentParam, json } from './_auth.js';

export async function POST(request) {
  if (!authorized(request)) return json({ errors: ['This link is invalid or has expired.'] }, 403);
  const id = paymentParam(request);
  if (!id) return json({ errors: ['Pick a payment first.'] }, 400);
  let body;
  try { body = await request.json(); } catch { return json({ errors: ['Bad request.'] }, 400); }
  try {
    return json(await saveSpouse(deps(), id, body));
  } catch (e) {
    if (e instanceof FormError) return json({ errors: e.errors }, e.status);
    console.error('second parent save failed', id, e);
    return json({ errors: ['Saving failed. Try again in a minute.'] }, 502);
  }
}
