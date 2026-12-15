// Form submission: POST ?t=<token>&p=<payment id or new> with a JSON body.
import { deps } from '../../lib/context.js';
import { submitForm, FormError } from '../../lib/service.js';
import { authorized, paymentParam, json } from './_auth.js';

export async function POST(request) {
  if (!authorized(request)) return json({ errors: ['This link is invalid or has expired.'] }, 403);
  const id = paymentParam(request);
  if (!id) return json({ errors: ['Pick a payment first.'] }, 400);
  let body;
  try { body = await request.json(); } catch { return json({ errors: ['Bad request.'] }, 400); }
  try {
    return json(await submitForm(deps(), id, body));
  } catch (e) {
    if (e instanceof FormError) return json({ errors: e.errors }, e.status);
    console.error('submit failed', id, e);
    return json({ errors: [`Saving to GHL failed: ${e.message}. Nothing was submitted; try again in a minute.`] }, 502);
  }
}
