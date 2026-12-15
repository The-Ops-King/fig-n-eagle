import { readToken } from '../../lib/token.js';
import { TEAM } from '../../lib/service.js';

// Every form page and call carries the signed team link token (?t=...). Rotating FORM_SECRET revokes it.
export const authorized = (request) => readToken(new URL(request.url).searchParams.get('t')) === TEAM;

// ?p=<payment id>, or 'new' for a form with no payment on file. null = the payment list.
export const paymentParam = (request) => new URL(request.url).searchParams.get('p') || null;

export const json = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
