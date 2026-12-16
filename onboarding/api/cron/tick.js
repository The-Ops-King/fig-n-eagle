// Hourly (vercel.json): retries payments whose handling failed and dispute/refund alerts that didn't post.
// Manual run: GET /api/cron/tick with header Authorization: Bearer $CRON_SECRET
import { deps } from '../../lib/context.js';
import { runCron } from '../../lib/service.js';

export async function GET(request) {
  if (request.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    return new Response('unauthorized', { status: 401 });
  }
  return Response.json(await runCron(deps()));
}
