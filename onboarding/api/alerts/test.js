// Posts a sample alert thread: GET /api/alerts/test?t=<team link token>&send=1
// &business=<key> for another business (default: this client), &channel=<id> for only one of its channels.
// Without send=1 it only says where it would post, so opening the link by accident posts nothing.
import { deps } from '../../lib/context.js';
import { alertSources, sourceDeps, sendTestAlert } from '../../lib/alerts.js';
import { authorized, json } from '../form/_auth.js';

export async function GET(request) {
  if (!authorized(request)) return json({ error: 'invalid or expired link' }, 403);
  const d = deps();
  const sources = alertSources(d.cfg);
  if (!sources.length) return json({ error: 'alerts are off for this client' }, 400);
  const params = new URL(request.url).searchParams;
  const key = params.get('business');
  const source = key ? sources.find((s) => s.key === key) : sources[0];
  if (!source) return json({ error: `unknown business ${key}`, businesses: sources.map((s) => s.key) }, 404);
  const channel = params.get('channel');
  if (channel && !source.channels.includes(channel)) return json({ error: `${channel} isn't one of ${source.key}'s channels`, channels: source.channels }, 400);
  if (params.get('send') !== '1') {
    return json({ info: 'Add &send=1 to post a sample dispute/refund alert thread.', business: source.key, channels: channel ? [channel] : source.channels });
  }
  return json({ business: source.key, posted: await sendTestAlert(sourceDeps(d, source), channel) });
}
