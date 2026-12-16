// Minimal Slack Web API client: post a message to a channel or into a thread.
// The token is checked on first use, so the form and payment handling work without Slack set up.
export function slackClient({ token = process.env.SLACK_BOT_TOKEN, fetchImpl = fetch } = {}) {
  async function api(method, body) {
    if (!token) throw new Error('Missing env SLACK_BOT_TOKEN');
    for (let attempt = 0; ; attempt++) {
      const res = await fetchImpl(`https://slack.com/api/${method}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify(body),
      });
      if (res.status === 429 && attempt < 3) {
        await new Promise((r) => setTimeout(r, Number(res.headers.get('retry-after') || 1) * 1000));
        continue;
      }
      const json = await res.json();
      if (!json.ok) throw new Error(`Slack ${method}: ${json.error}`);
      return json;
    }
  }

  return {
    // Returns the message ts (the thread id for replies).
    async post({ channel, text, threadTs }) {
      const json = await api('chat.postMessage', { channel, text, thread_ts: threadTs || undefined, unfurl_links: false, unfurl_media: false });
      return json.ts;
    },
  };
}
