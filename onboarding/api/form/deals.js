// A client's live deals in the sales pipeline: ?t=<token>&contactId=<id>
import { deps } from '../../lib/context.js';
import { dealsForClient } from '../../lib/service.js';
import { paymentIdFrom, json } from './_auth.js';

export async function GET(request) {
  if (!paymentIdFrom(request)) return json({ error: 'Link expired' }, 403);
  const contactId = new URL(request.url).searchParams.get('contactId');
  if (!contactId) return json({ error: 'contactId required' }, 400);
  return json({ deals: await dealsForClient(deps(), contactId) });
}
