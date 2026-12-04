// Work out which Slack user a slash command names.
//
// Slack only sends an escaped mention (<@U123|name>) when the slash command has
// "Escape channels, users, and links" turned on AND the person picked the name
// from the @ menu. Otherwise the text is plain ("@khaled", "@Khaled Ali"), so
// plain names are matched against the workspace's people.

const ESCAPED = /<@([UW][A-Z0-9]+)(?:\|[^>]*)?>/;

// "/hotswap add @name [as] their-ghl@email.com": split the email off the name. Handles what
// Slack actually sends: plain text, an escaped <mailto:a@b.com|a@b.com>, an escaped
// <@U123|name> mention, "as" left out, and "@vince@figandeagle.com" typed as one word
// (name = the part before the email). Returns { text, email } with the email removed from text.
const EMAIL = /<mailto:([^|>\s]+@[^|>\s]+)(?:\|[^>]*)?>|([A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/;
export function splitEmail(text) {
  const m = String(text).match(EMAIL);
  if (!m) return { text: String(text), email: undefined };
  const email = (m[1] || m[2]).toLowerCase();
  const before = text.slice(0, m.index);
  const after = text.slice(m.index + m[0].length);
  // "@vince@figandeagle.com": the "@" right before the email starts a name, and that name is
  // the email's local part.
  const fused = /(^|\s)@$/.test(before) && !m[1];
  const name = fused ? `@${email.split('@')[0]}` : '';
  const head = fused ? before.replace(/@$/, '') : before.replace(/\s+as\s*$/i, ' ');
  return { text: `${head}${name}${after}`.replace(/\s+/g, ' ').trim(), email };
}

const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();

// The name the person typed, with the leading "@" and any extra words removed.
// `strip` takes out words that belong to the command (e.g. "3pm", "tomorrow").
export function typedName(text, strip = []) {
  let rest = String(text).trim().split(/\s+/).slice(1).join(' ');
  for (const re of strip) rest = rest.replace(re, ' ');
  return rest.replace(/\s+/g, ' ').trim().replace(/^@/, '').trim();
}

const labels = (u) => {
  const p = u.profile || {};
  return [u.name, p.display_name, p.display_name_normalized, u.real_name, p.real_name, p.real_name_normalized]
    .map(norm).filter(Boolean);
};

const firstWords = (u) => {
  const p = u.profile || {};
  return [p.display_name, u.real_name, p.real_name].map((s) => norm(s).split(' ')[0]).filter(Boolean);
};

const describe = (u) => u.real_name || u.profile?.real_name || u.profile?.display_name || u.name;

// Match a typed name against Slack users. Exact handle first, then exact display or full
// name, then first name. Returns { id }, { error: 'none' | 'not_found' }
// or { error: 'ambiguous', candidates }.
export function matchUser(users, typed) {
  const q = norm(typed);
  if (!q) return { error: 'none' };
  const people = users.filter((u) => !u.deleted && !u.is_bot && u.id !== 'USLACKBOT');
  const pick = (hits) => {
    const unique = hits.filter((u, i) => hits.findIndex((x) => x.id === u.id) === i);
    if (unique.length === 1) return { id: unique[0].id };
    if (unique.length > 1) return { error: 'ambiguous', candidates: unique, names: unique.map(describe) };
    return null;
  };
  // A Slack handle is unique, so typing someone's exact handle picks them even when another
  // person's display name is the same word (@vince vs. "Vince" whose handle is vince939).
  return pick(people.filter((u) => norm(u.name) === q))
    || pick(people.filter((u) => labels(u).includes(q)))
    || pick(people.filter((u) => firstWords(u).includes(q)))
    || { error: 'not_found' };
}

// Returns { id } or { message } explaining what went wrong.
// `prefer(user)` (optional, may be async) narrows an ambiguous name to the people
// who make sense for the command, e.g. pool members or people with a GHL user.
export async function resolveUser(text, slack, usage, { strip = [], prefer } = {}) {
  const escaped = text.match(ESCAPED)?.[1];
  if (escaped) return { id: escaped };
  const typed = typedName(text, strip);
  if (!typed) return { message: usage };
  const r = matchUser(await slack.listUsers(), typed);
  if (r.id) return r;
  if (r.error === 'ambiguous') {
    if (prefer) {
      const keep = [];
      for (const u of r.candidates) if (await prefer(u)) keep.push(u);
      if (keep.length === 1) return { id: keep[0].id };
    }
    const options = r.candidates.map((u) => `@${u.name} (${describe(u)})`).join(', ');
    return { message: `More than one person matches "@${typed}": ${options}. Type their handle, or pick them from the @ menu.` };
  }
  return { message: `No one in Slack matches "@${typed}". ${usage}` };
}
