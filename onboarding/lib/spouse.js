// Invites the second parent from the closer form, once the buyer has signed the agreement.
// The hourly cron looks at submitted forms with a second parent. When the buyer's contact carries the
// program's signed tag (added by the GHL workflow AGREEMENT SIGNED), the second parent's own contact is
// found by email or created, and gets the program's spouse tag. That tag starts the GHL workflow that
// sends their login and welcome.
// The buyer's contact is only ever read here. GHL's upsert is never used: this location matches
// contacts by phone first, so an upsert with a phone the couple shares would overwrite the buyer.
// Off until spouseInvitesFrom is set (env SPOUSE_INVITES_FROM); forms submitted before it are left alone.
import { contactName, GhlError } from './ghl.js';

const HOUR = 3_600_000;
export const SPOUSE_WATCH_DAYS = 90; // how long after the form a signature still starts the invite

const now = (deps) => (deps.now ? deps.now() : Date.now());
const lower = (s) => String(s || '').trim().toLowerCase();
const tagsOf = (c) => (c?.tags || []).map(lower);
const hasTag = (c, tags) => { const has = tagsOf(c); return tags.some((t) => has.includes(lower(t))); };

export const spouseInvitesOn = (cfg) => Boolean(cfg.spouseInvitesFrom);

// +15551234567, or null when the number can't be read safely (the contact is then made without it).
export function e164(phone) {
  const s = String(phone || '').trim();
  const d = s.replace(/\D/g, '');
  if (s.startsWith('+')) return d.length >= 8 && d.length <= 15 ? `+${d}` : null;
  if (d.length === 10) return `+1${d}`;
  return d.length === 11 && d.startsWith('1') ? `+${d}` : null;
}

// Opted out of anything. The spouse workflow clears opt-outs, so these need a person.
const optedOut = (c) => c.dnd === true || Object.values(c.dndSettings || {}).some((s) => ['active', 'permanent'].includes(lower(s?.status)));

const hold = (reason) => ({ status: 'held', reason });

// Finds or creates the second parent's contact. Never returns the buyer's, never edits an existing one.
async function spouseContact(ghl, buyerId, partner, spouse) {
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
    if (other && other.id !== buyerId && hasTag(await ghl.contact(other.id), spouse.alreadyTags)) {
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
    // The signed tag is only added while the deal waits in Won Pending Contract. A deal moved to Won by
    // hand never gets it, and would leave the second parent waiting with nobody told.
    const deal = await ghl.opportunity(row.deal_id);
    const won = deal && (deal.status === 'won' || deal.pipelineStageId === cfg.ghl.stages.won);
    const at = Date.parse(deal?.lastStageChangeAt || deal?.lastStatusChangeAt || '');
    if (won && now(deps) - at > HOUR) return hold("the deal is Won but the buyer isn't tagged as signed, so the app can't tell if the agreement was signed");
    return null;
  }
  const partner = sub.partner;
  if (!partner.email) return hold('the form has no email for them');
  const found = await spouseContact(ghl, row.contact_id, partner, program.spouse);
  if (found.status) return found;
  const { contact } = found;
  if (!contact?.id) return hold("their contact couldn't be read back from GHL");
  if (hasTag(contact, program.spouse.alreadyTags)) return { status: 'already', contactId: contact.id };
  if (!found.created && optedOut(contact)) return hold('they opted out of messages, and the welcome would turn messages back on');
  // Saved before the tag, so a crash in between still leaves a trace of which contact it was.
  await store.update(row.id, { spouse_contact_id: contact.id });
  await ghl.addTags(contact.id, [program.spouse.tag]);
  await ghl.addNote(contact.id, `Second parent of ${contactName(buyer)}, from the closer form. Invited after the agreement was signed.\n${ghl.contactUrl(buyer.id)}`)
    .catch((e) => console.error('spouse note failed', e));
  return { status: 'invited', contactId: contact.id };
}

function heldText(cfg, row, sub, reason, ghl) {
  const mention = cfg.missingForms?.mention ? `<@${cfg.missingForms.mention}> ` : '';
  const name = [sub.partner.firstName, sub.partner.lastName].filter(Boolean).join(' ') || sub.partner.email || 'The second parent';
  return `${mention}*${name}* (second parent of <${ghl.contactUrl(row.contact_id)}|${row.name || row.email || 'this buyer'}>) hasn't been invited to ${cfg.programs.find((p) => p.key === row.program_key)?.name}: ${reason}. The app checks again every hour.`;
}

// Called by the hourly cron. A held form is checked again each hour, and posted about once per reason.
export async function inviteSpouses(deps) {
  const { cfg, ghl, store } = deps;
  if (!spouseInvitesOn(cfg)) return 'off';
  const out = { invited: 0, already: 0, held: 0, waiting: 0, failed: 0 };
  const watchFrom = new Date(Math.max(Date.parse(cfg.spouseInvitesFrom), now(deps) - SPOUSE_WATCH_DAYS * 24 * HOUR)).toISOString();
  for (const row of await store.spousesToInvite(watchFrom)) {
    try {
      const sub = typeof row.submission === 'string' ? JSON.parse(row.submission) : row.submission || {};
      const program = cfg.programs.find((p) => p.key === row.program_key);
      if (!sub.partner || !program?.spouse) continue;
      const r = await inviteFor(deps, row, sub, program);
      if (!r) { out.waiting++; continue; }
      if (r.status === 'held') {
        out.held++;
        if (row.spouse_status === 'held' && row.spouse_reason === r.reason) continue;
        if (cfg.missingForms?.slackChannel) await deps.slack.post({ channel: cfg.missingForms.slackChannel, text: heldText(cfg, row, sub, r.reason, ghl) });
        await store.update(row.id, { spouse_status: 'held', spouse_reason: r.reason });
        continue;
      }
      out[r.status]++;
      await store.update(row.id, { spouse_status: r.status, spouse_reason: null, spouse_contact_id: r.contactId, spouse_invited_at: new Date(now(deps)).toISOString() });
    } catch (e) {
      // GHL or Slack down: the next hourly run tries this one again; the others still go.
      out.failed++;
      console.error('spouse invite failed', row.id, e);
    }
  }
  return out;
}
