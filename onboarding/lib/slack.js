// Minimal Slack Web API client: post to a channel, DM a person, find a person by email.
const FORM_METHODS = new Set(['users.lookupByEmail']);

// The token is checked on first use, not here: the closer form never calls Slack, so it works
// before the Slack app is set up.
export function slackClient({ token = process.env.SLACK_BOT_TOKEN, fetchImpl = fetch } = {}) {
  const emailCache = new Map();

  // Slack reads JSON only on write methods; read methods must be form-encoded.
  async function api(method, body) {
    if (!token) throw new Error('Missing env SLACK_BOT_TOKEN');
    const form = FORM_METHODS.has(method);
    for (let attempt = 0; ; attempt++) {
      const res = await fetchImpl(`https://slack.com/api/${method}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json; charset=utf-8',
        },
        body: form ? new URLSearchParams(body).toString() : JSON.stringify(body),
      });
      if (res.status === 429 && attempt < 3) {
        await new Promise((r) => setTimeout(r, Number(res.headers.get('retry-after') || 1) * 1000));
        continue;
      }
      const json = await res.json();
      if (!json.ok) {
        const err = new Error(`Slack ${method}: ${json.error}`);
        err.slackError = json.error;
        throw err;
      }
      return json;
    }
  }

  return {
    post: (channel, text, blocks) => api('chat.postMessage', { channel, text, blocks, unfurl_links: false }),
    async dm(userId, text, blocks) {
      const { channel } = await api('conversations.open', { users: userId });
      return api('chat.postMessage', { channel: channel.id, text, blocks, unfurl_links: false });
    },
    async userIdByEmail(email) {
      if (!email) return null;
      const key = email.toLowerCase();
      if (!emailCache.has(key)) {
        try {
          const { user } = await api('users.lookupByEmail', { email: key });
          emailCache.set(key, user.id);
        } catch (e) {
          if (e.slackError !== 'users_not_found') throw e;
          emailCache.set(key, null);
        }
      }
      return emailCache.get(key);
    },
  };
}

// A message with one "Open form" button.
export function formBlocks(text, url) {
  return [
    { type: 'section', text: { type: 'mrkdwn', text } },
    { type: 'actions', elements: [{ type: 'button', style: 'primary', text: { type: 'plain_text', text: 'Open form' }, url }] },
  ];
}
