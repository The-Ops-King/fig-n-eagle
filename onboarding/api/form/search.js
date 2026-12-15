// "Wrong client?" search: ?t=<token>&q=<GHL link, email or name>
import { deps } from '../../lib/context.js';
import { searchClients } from '../../lib/service.js';
import { paymentIdFrom, json } from './_auth.js';

export async function GET(request) {
  if (!paymentIdFrom(request)) return json({ error: 'Link expired' }, 403);
  const q = new URL(request.url).searchParams.get('q');
  return json({ results: await searchClients(deps(), q) });
}
