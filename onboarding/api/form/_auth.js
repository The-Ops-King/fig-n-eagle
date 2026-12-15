import { readToken } from '../../lib/token.js';

// Payment id from the form link's token, or null.
export function paymentIdFrom(request) {
  const t = new URL(request.url).searchParams.get('t');
  return readToken(t);
}

export const json = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
