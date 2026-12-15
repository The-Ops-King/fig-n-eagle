// Form submission: POST ?t=<token> with a JSON body.
import { deps } from '../../lib/context.js';
import { submitForm, FormError } from '../../lib/service.js';
import { paymentIdFrom, json } from './_auth.js';

export async function POST(request) {
  const id = paymentIdFrom(request);
  if (!id) return json({ errors: ['This form link is invalid or has expired.'] }, 403);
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
