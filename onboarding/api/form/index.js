// The closer form. GET renders it; the link in Slack carries the signed token (?t=...).
import { deps } from '../../lib/context.js';
import { formState } from '../../lib/service.js';
import { renderForm, renderMessage } from '../../lib/page.js';
import { paymentIdFrom } from './_auth.js';

const html = (body, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' } });

export async function GET(request) {
  const id = paymentIdFrom(request);
  if (!id) return html(renderMessage('Link expired', 'This form link is invalid or has expired. Ask Tyler or David for a new one.'), 403);
  const d = deps();
  const state = await formState(d, id);
  if (!state) return html(renderMessage('Not found', 'This payment is no longer on file.'), 404);
  return html(renderForm(state, { token: new URL(request.url).searchParams.get('t'), timeZone: d.cfg.timezone, brand: d.cfg.displayName }));
}
