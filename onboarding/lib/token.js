import { createHmac, timingSafeEqual } from 'node:crypto';

// A form link names one payment and expires. Only someone holding the link can open the form
// or use its search: the link goes only to the closer's Slack DM or the team's channel.
const DAY = 86_400_000;

const sign = (body, secret) => createHmac('sha256', secret).update(body).digest('base64url');

export function makeToken(paymentId, { secret = process.env.FORM_SECRET, now = Date.now(), days = 30 } = {}) {
  if (!secret) throw new Error('Missing env FORM_SECRET');
  const body = `${Buffer.from(paymentId).toString('base64url')}.${Math.floor((now + days * DAY) / 1000)}`;
  return `${body}.${sign(body, secret)}`;
}

// The payment id, or null when the token is malformed, forged or expired.
export function readToken(token, { secret = process.env.FORM_SECRET, now = Date.now() } = {}) {
  if (!secret || typeof token !== 'string') return null;
  const [id, exp, sig] = token.split('.');
  if (!id || !exp || !sig) return null;
  const want = Buffer.from(sign(`${id}.${exp}`, secret));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  if (Number(exp) * 1000 < now) return null;
  return Buffer.from(id, 'base64url').toString();
}
