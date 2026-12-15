// The closer form. No ?p= shows the payment list; ?p=<payment id> or ?p=new shows the form.
import { deps } from '../../lib/context.js';
import { homeState, formState, newFormState } from '../../lib/service.js';
import { renderHome, renderForm, renderMessage } from '../../lib/page.js';
import { authorized, paymentParam } from './_auth.js';

const html = (body, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' } });

export async function GET(request) {
  if (!authorized(request)) return html(renderMessage('Link expired', 'This link is invalid or has expired. Ask Tyler or David for the current one.'), 403);
  const d = deps();
  const token = new URL(request.url).searchParams.get('t');
  const p = paymentParam(request);
  if (!p) return html(renderHome(await homeState(d), { token, timeZone: d.cfg.timezone }));
  const state = p === 'new' ? await newFormState(d) : await formState(d, p);
  if (!state) return html(renderMessage('Not found', 'This payment is no longer on file.'), 404);
  return html(renderForm(state, { token, paymentId: p, timeZone: d.cfg.timezone }));
}
