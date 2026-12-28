// Invites the second parent from the closer form, once the buyer has signed the agreement.
// When a buyer signs, the GHL workflow AGREEMENT SIGNED adds the program's signed tag to their contact and
// then pings the app (api/ghl/signed.js). The second parent's own contact is found by email or created, and
// gets the program's spouse tag. That tag starts the GHL workflow that sends their login and welcome.
// The hourly cron makes the same check for every form still waiting, in case a ping was missed.
// The buyer's contact is only ever read here. GHL's upsert is never used: this location matches
// contacts by phone first, so an upsert with a phone the couple shares would overwrite the buyer.
// Each program is off until the time in its spouse.from (the env var named in spouse.fromEnv), so one can
// go live before the other's GHL workflow exists. The form marks each second parent it
// will invite (spouse_status 'waiting'), so forms submitted before then, and programs without a spouse
// workflow, are never picked up later.
import { contactName, GhlError } from './ghl.js';
import { makeToken } from './token.js';

const HOUR = 3_600_000;
export const SPOUSE_WATCH_DAYS = 90; // how long after the form a signature still starts the invite
const BUDGET_MS = 20_000;

export const SIGNED_WEBHOOK = 'ghl-signed';
// The secret part of the webhook URL, like the payment ping's (ghlpay.js).
export const signedWebhookToken = (deps) => makeToken(SIGNED_WEBHOOK, { secret: deps.secret, now: now(deps), days: 3650 });

const now = (deps) => (deps.now ? deps.now() : Date.now());
const lower = (s) => String(s || '').trim().toLowerCase();
const tagsOf = (c) => (c?.tags || []).map(lower);
const hasTag = (c, tags) => { const has = tagsOf(c); return tags.some((t) => has.includes(lower(t))); };

export const spouseInvitesOn = (program, nowMs) => Boolean(program?.spouse?.from && nowMs >= Date.parse(program.spouse.from));
export const submissionOf = (row) => (typeof row.submission === 'string' ? JSON.parse(row.submission) : row.submission) || {};
// The tags on a contact that match, spelled as GHL has them.
export const matchingTags = (c, tags) => (c?.tags || []).filter((t) => tags.some((x) => lower(x) === lower(t)));

// What the form page says about the second parent of a submitted form, and whether it can still be changed.
export function spouseView(cfg, row, nowMs) {
  const program = cfg.programs.find((p) => p.key === row.program_key);
  const partner = submissionOf(row).partner || null;
  const on = cfg.programs.some((p) => spouseInvitesOn(p, nowMs));
  const covered = spouseInvitesOn(program, nowMs) && Date.parse(row.submitted_at) >= Date.parse(program.spouse.from);
  return {
    on, covered, partner, programName: program?.name || null,
    status: row.spouse_status || null, reason: row.spouse_reason || null, invitedAt: row.spouse_invited_at || null,
    canEdit: covered && [null, 'waiting', 'held'].includes(row.spouse_status || null)
      && nowMs - Date.parse(row.submitted_at) < SPOUSE_WATCH_DAYS * 24 * HOUR,
  };
}

// +15551234567, or null when the number can't be read safely (the contact is then made without it).
export function e164(phone) {
  const s = String(phone || '').replace(/(ext|x|#).*$/i, '').trim(); // without an extension
  const d = s.replace(/\D/g, '');
  if (s.startsWith('+')) return d.length >= 8 && d.length <= 15 ? `+${d}` : null;
  if (d.length === 10) return `+1${d}`;
  return d.length === 11 && d.startsWith('1') ? `+${d}` : null;
}

// Opted out of anything. The spouse workflow clears opt-outs, so these need a person.
const optedOut = (c) => c.dnd === true || Object.values(c.dndSettings || {}).some((s) => ['active', 'permanent'].includes(lower(s?.status)));

const hold = (reason) => ({ status: 'held', reason });

// Finds or creates the second parent's contact. Never returns the buyer's, never edits an existing one.
async function spouseContact(ghl, buyerId, partner, alreadyTags) {
  const byEmail = async () => {
    const found = await ghl.contactByEmail(partner.email);
    if (!found) return null;
    if (found.id === buyerId) return hold("their email is on the buyer's own contact in GHL");
    const contact = await ghl.contact(found.id);
    // Matched on an extra email: the login would go to the contact's main one.
    if (contact && lower(contact.email) !== partner.email) return hold('their email is only an extra email on another contact');
    return { contact, created: false };
  };
  const existing = await byEmail();
  if (existing) return existing;

  let phone = e164(partner.phone);
  if (phone) {
    const other = await ghl.contactByPhone(phone);
    // Same phone, another email, already invited: most likely the same person, so a second login would be wrong.
    if (other && other.id !== buyerId && hasTag(await ghl.contact(other.id), alreadyTags)) {
      return hold('their phone is on a contact that already has access under a different email');
    }
    if (other) phone = null;
  }
  const fields = { firstName: partner.firstName, lastName: partner.lastName, email: partner.email, source: 'Closer form (second parent)' };
  try {
    return { contact: await ghl.createContact({ ...fields, phone }), created: true };
  } catch (e) {
    if (!(e instanceof GhlError) || e.status !== 400) throw e;
    // GHL refuses a phone that is on another contact, including as an extra number the lookup can miss.
    if (phone) {
      try { return { contact: await ghl.createContact(fields), created: true }; } catch (e2) {
        if (!(e2 instanceof GhlError) || e2.status !== 400) throw e2;
      }
    }
    return (await byEmail()) || hold("GHL wouldn't create a contact for them");
  }
}

// One submitted form. Returns null while there is nothing to do yet, else { status, reason?, contactId? }.
async function inviteFor(deps, row, sub, program) {
  const { cfg, ghl, store } = deps;
  const buyer = await ghl.contact(row.contact_id);
  if (!buyer) return hold("the buyer's contact is gone from GHL");
  if (!hasTag(buyer, [program.signedTag])) {
    // The signed tag is only added while the deal waits in Won Pending Contract. A deal moved to the Won
    // stage by hand never gets it, and would leave the second parent waiting with nobody told. (Status Won
    // alone says nothing: closers mark deals Won on the call.)
    const deal = await ghl.opportunity(row.deal_id);
    const at = Date.parse(deal?.lastStageChangeAt || row.submitted_at);
    if (deal?.pipelineStageId === cfg.ghl.stages.won && now(deps) - at > HOUR) return hold("the deal is Won but the buyer isn't tagged as signed, so the app can't tell if the agreement was signed");
    return null;
  }
  const partner = sub.partner;
  // A buyer who signed for themselves gets their own onboarding.
  const alreadyTags = [...program.spouse.alreadyTags, program.signedTag];
  if (!partner.email) return hold('the form has no email for them. Open the submitted form and add it');
  const found = await spouseContact(ghl, row.contact_id, partner, alreadyTags);
  if (found.status) return found;
  const { contact } = found;
  if (!contact?.id) return hold("their contact couldn't be read back from GHL");
  if (hasTag(contact, alreadyTags)) return { status: 'already', contactId: contact.id };
  if (!found.created && optedOut(contact)) return hold('they opted out of messages, and the welcome would turn messages back on');
  // Saved before the tag, so a crash in between still leaves a trace of which contact it was.
  await store.update(row.id, { spouse_contact_id: contact.id });
  await ghl.addTags(contact.id, [program.spouse.tag]);
  await ghl.addNote(contact.id, `Second parent of ${contactName(buyer)}, from the closer form. Invited after the agreement was signed.\n${ghl.contactUrl(buyer.id)}`)
    .catch((e) => console.error('spouse note failed', e));
  return { status: 'invited', contactId: contact.id };
}

const slackSafe = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function heldText(cfg, row, sub, r, ghl) {
  const mention = cfg.missingForms?.mention ? `<@${cfg.missingForms.mention}> ` : '';
  const name = slackSafe([sub.partner.firstName, sub.partner.lastName].filter(Boolean).join(' ') || sub.partner.email || 'The second parent');
  const buyer = slackSafe(row.name || row.email || 'this buyer').replace(/\|/g, ' ');
  const next = r.status === 'expired' ? 'The app has stopped checking.' : 'The app checks again every hour.';
  return `${mention}*${name}* (second parent of <${ghl.contactUrl(row.contact_id)}|${buyer}>) hasn't been invited to ${cfg.programs.find((p) => p.key === row.program_key)?.name}: ${r.reason}. ${next}`;
}

const PERMANENT = (e) => e instanceof GhlError && e.status >= 400 && e.status < 500 && ![401, 403, 408, 429].includes(e.status);

// Called by the hourly cron for every waiting form, and for one buyer (contactId) when they sign.
// A held form is checked again each hour, and posted about once per reason.
// Least recently checked first, and it stops after BUDGET_MS so a slow GHL can't use up the whole run.
export async function inviteSpouses(deps, contactId = null) {
  const { cfg, ghl, store } = deps;
  if (!cfg.programs.some((p) => spouseInvitesOn(p, now(deps)))) return 'off';
  const out = { invited: 0, already: 0, held: 0, waiting: 0, expired: 0, failed: 0 };
  const started = Date.now();
  for (const { id } of await store.spousesToInvite(contactId)) {
    if (Date.now() - started > BUDGET_MS) { out.stoppedEarly = true; break; }
    let row = null;
    try {
      // null when another run has it, or it was invited or removed since the list was read.
      row = await store.claimSpouse(id);
      if (!row) continue;
      const sub = submissionOf(row);
      const program = cfg.programs.find((p) => p.key === row.program_key);
      if (!sub.partner || !spouseInvitesOn(program, now(deps))) continue;
      let r;
      try { r = await inviteFor(deps, row, sub, program); } catch (e) {
        // GHL refused for good (a bad email, a deleted deal): retrying can't fix it, so a person is told.
        if (!PERMANENT(e)) throw e;
        console.error('spouse invite refused', id, e);
        r = hold(`GHL refused it (error ${e.status})`);
      }
      const late = now(deps) - Date.parse(row.submitted_at) > SPOUSE_WATCH_DAYS * 24 * HOUR;
      if (late && (!r || r.status === 'held')) {
        r = { status: 'expired', reason: r?.reason || `the buyer hadn't signed ${SPOUSE_WATCH_DAYS} days after the form` };
      }
      if (!r) { out.waiting++; continue; }
      out[r.status]++;
      if (r.status === 'held' || r.status === 'expired') {
        if (row.spouse_status === r.status && row.spouse_reason === r.reason) continue;
        if (cfg.missingForms?.slackChannel) await deps.slack.post({ channel: cfg.missingForms.slackChannel, text: heldText(cfg, row, sub, r, ghl) });
        await store.update(id, { spouse_status: r.status, spouse_reason: r.reason });
        continue;
      }
      await store.update(id, { spouse_status: r.status, spouse_reason: null, spouse_contact_id: r.contactId, spouse_invited_at: new Date(now(deps)).toISOString() });
    } catch (e) {
      // GHL or Slack down: the next hourly run tries this one again; the others still go.
      out.failed++;
      console.error('spouse invite failed', id, e);
    } finally {
      // If this fails too, the claim runs out by itself (db.js).
      if (row) await store.update(id, { spouse_claimed_until: null }).catch((e) => console.error('spouse claim not released', id, e));
    }
  }
  return out;
}

// A buyer just signed. GHL can ping before the signed tag shows on the contact, or while the hourly run
// holds the form, so look again shortly while the form is still waiting. The hourly run has the rest.
export const SIGNED_WAITS_MS = [0, 5_000, 15_000];

export async function inviteOnSign(deps, contactId, { waits = SIGNED_WAITS_MS, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  let out;
  for (const wait of waits) {
    if (wait) await sleep(wait);
    out = await inviteSpouses(deps, contactId);
    if (out === 'off' || !(await deps.store.spousesToInvite(contactId)).length || out.held) break;
  }
  return out;
}
