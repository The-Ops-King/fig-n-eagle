// A client picked on the form: live deals in the sales pipeline and their saved partner. ?t=<token>&contactId=<id>
import { deps } from '../../lib/context.js';
import { clientDetails } from '../../lib/service.js';
import { paymentIdFrom, json } from './_auth.js';

export async function GET(request) {
  if (!paymentIdFrom(request)) return json({ error: 'Link expired' }, 403);
  const contactId = new URL(request.url).searchParams.get('contactId');
  if (!contactId) return json({ error: 'contactId required' }, 400);
  return json(await clientDetails(deps(), contactId));
}
