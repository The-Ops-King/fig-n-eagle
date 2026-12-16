// Posts a sample alert thread in the alerts channel: GET /api/alerts/test?t=<team link token>&send=1
// Without send=1 it only explains itself, so opening the link by accident posts nothing.
import { deps } from '../../lib/context.js';
import { sendTestAlert } from '../../lib/alerts.js';
import { authorized, json } from '../form/_auth.js';

export async function GET(request) {
  if (!authorized(request)) return json({ error: 'invalid or expired link' }, 403);
  const d = deps();
  if (!d.cfg.alerts) return json({ error: 'alerts are off for this client' }, 400);
  if (new URL(request.url).searchParams.get('send') !== '1') {
    return json({ info: 'Add &send=1 to post a sample dispute/refund alert thread in the alerts channel.' });
  }
  const ts = await sendTestAlert(d);
  return json({ posted: ts, channel: d.cfg.alerts.slackChannel });
}
