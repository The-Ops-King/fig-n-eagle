import { neon } from '@neondatabase/serverless';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const SCHEMA = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'db', 'schema.sql'), 'utf8');
let raw;
let ready;

async function ensureSchema() {
  const statements = SCHEMA.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n')
    .split(';').map((s) => s.trim()).filter(Boolean);
  for (const st of statements) await raw.query(st);
}

// Creates the tables once per cold start; every query waits for it.
function schemaReady() {
  ready ??= ensureSchema().catch((e) => { ready = undefined; throw e; });
  return ready;
}

function sql() {
  if (!raw) {
    const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
    if (!url) throw new Error('Missing env DATABASE_URL (connect Neon to this Vercel project)');
    raw = neon(url);
  }
  return async (strings, ...values) => {
    await schemaReady();
    return raw(strings, ...values);
  };
}

const COLUMNS = new Set(['status', 'reason', 'attempts', 'error', 'contact_id', 'deal_id', 'closer_user_id',
  'submitted_at', 'submission', 'program_key', 'agreement_requested_at', 'agreement_error',
  'spouse_status', 'spouse_reason', 'spouse_contact_id', 'spouse_invited_at', 'spouse_claimed_until']);

// The store the service uses. Tests swap in memoryStore() with the same methods.
export function neonStore(client) {
  const q = sql();
  return {
    // false when the payment was already received (Whop delivers at least once).
    async insertPayment(p, rawBody) {
      const rows = await q`
        INSERT INTO payments (id, client, raw, billing_reason, amount_cents, email, name, paid_at)
        VALUES (${p.id}, ${client}, ${rawBody}, ${p.billingReason}, ${p.amountCents}, ${p.email}, ${p.name}, ${p.paidAt})
        ON CONFLICT (id) DO NOTHING RETURNING id`;
      return rows.length > 0;
    },
    async get(id) {
      const rows = await q`SELECT * FROM payments WHERE id = ${id} AND client = ${client}`;
      return rows[0] || null;
    },
    // The latest stored Whop payment on a membership (else by the buyer's Whop user id), so a
    // cancellation can name the buyer. raw may hold the body as a JSON string in older rows.
    async paymentForMembership(membershipId, userId) {
      const rows = await q`
        WITH p AS (
          SELECT *, CASE WHEN jsonb_typeof(raw) = 'string' THEN (raw #>> '{}')::jsonb ELSE raw END AS body
          FROM payments WHERE client = ${client} AND id NOT LIKE 'ghl%')
        SELECT * FROM p
        WHERE (${membershipId}::text IS NOT NULL AND (body #>> '{data,membership,id}' = ${membershipId} OR body #>> '{data,membership_id}' = ${membershipId}))
           OR (${userId}::text IS NOT NULL AND (body #>> '{data,user,id}' = ${userId} OR body #>> '{data,user_id}' = ${userId}))
        ORDER BY (body #>> '{data,membership,id}' = ${membershipId} OR body #>> '{data,membership_id}' = ${membershipId}) DESC NULLS LAST,
                 COALESCE(paid_at, received_at) DESC
        LIMIT 1`;
      return rows[0] || null;
    },
    async update(id, patch) {
      for (const k of Object.keys(patch)) if (!COLUMNS.has(k)) throw new Error(`Unknown column ${k}`);
      const sets = Object.keys(patch);
      if (!sets.length) return;
      await schemaReady();
      // Neon's tagged template can't build dynamic column lists; update one column at a time inside one call.
      const values = sets.map((k) => (k === 'submission' && patch[k] != null ? JSON.stringify(patch[k]) : patch[k]));
      const assignments = sets.map((k, i) => `${k} = $${i + 1}`).join(', ');
      await raw.query(`UPDATE payments SET ${assignments} WHERE id = $${sets.length + 1} AND client = $${sets.length + 2}`, [...values, id, client]);
    },
    // A deposit's balance came in (or more of it): its form opens again. false when the form is done.
    async attachBalance(id, balance) {
      const rows = await q`UPDATE payments SET balance = ${JSON.stringify(balance)}::jsonb, status = 'open'
        WHERE id = ${id} AND client = ${client} AND status IN ('deposit', 'open', 'error') RETURNING id`;
      return rows.length > 0;
    },
    // Forms submitted before deposits were held, filed as paid in full for just the deposit: back to
    // waiting for the balance (config reopenDeposits). Only while the recorded total is still a deposit's.
    async reopenDeposits(ids, programKeys, depositCents) {
      const rows = await q`UPDATE payments SET status = 'deposit', agreement_requested_at = NULL, agreement_error = NULL, spouse_status = NULL, spouse_reason = NULL
        WHERE client = ${client} AND id = ANY(${ids}) AND program_key = ANY(${programKeys}) AND status = 'submitted' AND spouse_contact_id IS NULL
        AND submission ->> 'totalCents' = ${String(depositCents)} RETURNING id`;
      return rows.length;
    },
    // Deposit forms with no balance yet whose client has a later stored payment for the same program.
    async unattachedBalances(programKeys, depositCents) {
      return q`SELECT DISTINCT ON (f.id) f.id AS form_id, b.id AS payment_id FROM payments f
        JOIN payments b ON b.client = f.client AND b.contact_id = f.contact_id AND b.program_key = f.program_key AND b.id <> f.id
        WHERE f.client = ${client} AND f.program_key = ANY(${programKeys}) AND f.balance IS NULL
          AND (f.status = 'deposit' OR (f.status IN ('open', 'error') AND f.amount_cents = ANY(${depositCents}::bigint[])))
          AND b.status IN ('duplicate', 'ignored') AND b.amount_cents <> ALL(${depositCents}::bigint[]) AND b.paid_at > f.paid_at
        ORDER BY f.id, b.paid_at`;
    },
    // Payments stored after a deposit for the same client and program, oldest first.
    async laterPayments(form) {
      return q`SELECT * FROM payments WHERE client = ${client} AND contact_id = ${form.contact_id} AND program_key = ${form.program_key} AND id <> ${form.id}
        AND status IN ('duplicate', 'ignored') AND paid_at > ${form.paid_at} ORDER BY paid_at`;
    },
    // Another payment already holding a form for this deal (open, deposit recorded, or submitted), if any.
    async formForDeal(dealId, exceptId) {
      const rows = await q`SELECT * FROM payments WHERE client = ${client} AND deal_id = ${dealId} AND id <> ${exceptId}
        AND status IN ('open', 'deposit', 'submitted') ORDER BY received_at LIMIT 1`;
      return rows[0] || null;
    },
    // A form (open or submitted) this client already has for this program, from the last 120 days.
    async formForContact(contactId, programKey, exceptId) {
      const rows = await q`SELECT * FROM payments WHERE client = ${client} AND contact_id = ${contactId} AND program_key = ${programKey}
        AND id <> ${exceptId} AND status IN ('open', 'deposit', 'submitted', 'error')
        AND (status = 'deposit' OR COALESCE(paid_at, received_at) > now() - interval '120 days')
        ORDER BY received_at LIMIT 1`;
      return rows[0] || null;
    },
    // Payments that started a sale (form open, waiting, failed or done) since an ISO time. Deposits
    // waiting for their balance, and balances waiting for their form, stay however old the deposit is.
    async recent(since) {
      return q`SELECT * FROM payments WHERE client = ${client} AND status IN ('received', 'error', 'open', 'deposit', 'submitted')
        AND (COALESCE(paid_at, received_at) >= ${since} OR status = 'deposit' OR (status = 'open' AND balance IS NOT NULL)) ORDER BY COALESCE(paid_at, received_at) DESC LIMIT 200`;
    },
    // Whop dispute / refund events (alerts.js). false when this delivery was already received.
    async insertAlertEvent(eventId, type, rawBody) {
      const rows = await q`INSERT INTO alert_events (id, client, type, raw) VALUES (${eventId}, ${client}, ${type}, ${rawBody})
        ON CONFLICT (id) DO NOTHING RETURNING id`;
      return rows.length > 0;
    },
    async alertEvent(id) {
      const rows = await q`SELECT * FROM alert_events WHERE id = ${id} AND client = ${client}`;
      return rows[0] || null;
    },
    async updateAlertEvent(id, { status, error = null, attempts = null }) {
      await q`UPDATE alert_events SET status = ${status}, error = ${error}, attempts = COALESCE(${attempts}::int, attempts)
        WHERE id = ${id} AND client = ${client}`;
    },
    async retryableAlerts(maxAttempts) {
      return q`SELECT id FROM alert_events WHERE client = ${client} AND status IN ('received', 'error')
        AND attempts < ${maxAttempts} AND received_at < now() - interval '5 minutes' ORDER BY received_at`;
    },
    async alertThread(key) {
      const rows = await q`SELECT * FROM alert_threads WHERE client = ${client} AND thread_key = ${key}`;
      return rows[0] || null;
    },
    // true when this caller may post the thread's first message. A claim whose post never finished
    // (crashed function) can be taken over after 2 minutes.
    async claimAlertThread(key, channel) {
      const rows = await q`INSERT INTO alert_threads (client, thread_key, channel) VALUES (${client}, ${key}, ${channel})
        ON CONFLICT (client, thread_key) DO UPDATE SET channel = EXCLUDED.channel, created_at = now()
          WHERE alert_threads.ts IS NULL AND alert_threads.created_at < now() - interval '2 minutes'
        RETURNING thread_key`;
      return rows.length > 0;
    },
    async setAlertThreadTs(key, ts) {
      await q`UPDATE alert_threads SET ts = ${ts} WHERE client = ${client} AND thread_key = ${key}`;
    },
    async releaseAlertThread(key) {
      await q`DELETE FROM alert_threads WHERE client = ${client} AND thread_key = ${key} AND ts IS NULL`;
    },
    // The event's post in a channel, or null when it hasn't gone there yet.
    async alertPost(eventId, channel) {
      const rows = await q`SELECT * FROM alert_posts WHERE client = ${client} AND event_id = ${eventId} AND channel = ${channel}`;
      return rows[0] || null;
    },
    async markAlertPost(eventId, channel, ts) {
      await q`INSERT INTO alert_posts (client, event_id, channel, ts) VALUES (${client}, ${eventId}, ${channel}, ${ts})
        ON CONFLICT (client, event_id, channel) DO NOTHING`;
    },
    // First payments still waiting on their closer form (open, or failed and needing a look), paid at or
    // after an ISO time. Rows still being processed are left out: they may be renewals.
    async openForms(since) {
      return q`SELECT * FROM payments WHERE client = ${client} AND status IN ('error', 'open')
        AND (COALESCE(paid_at, received_at) >= ${since}::timestamptz OR balance IS NOT NULL)
        ORDER BY COALESCE(paid_at, received_at)`;
    },
    // Closes every form still waiting that was paid before an ISO time (the launch wipe). Returns how many.
    async closeBefore(before, reason) {
      const rows = await q`UPDATE payments SET status = 'closed', reason = ${reason}
        WHERE client = ${client} AND status IN ('received', 'error', 'open')
        AND balance IS NULL AND COALESCE(paid_at, received_at) < ${before}::timestamptz RETURNING id`;
      return rows.length;
    },
    // true for the first caller on a day: one daily post per kind.
    async claimDaily(kind, day) {
      const rows = await q`INSERT INTO daily_posts (client, kind, day) VALUES (${client}, ${kind}, ${day})
        ON CONFLICT DO NOTHING RETURNING day`;
      return rows.length > 0;
    },
    async releaseDaily(kind, day) {
      await q`DELETE FROM daily_posts WHERE client = ${client} AND kind = ${kind} AND day = ${day}`;
    },
    // Submitted forms whose agreement webhook call failed, submitted within the last few hours.
    async agreementsToRetry(hours) {
      return q`SELECT id FROM payments WHERE client = ${client} AND status = 'submitted' AND agreement_requested_at IS NULL
        AND submitted_at > now() - make_interval(hours => ${hours}::int) AND submitted_at < now() - interval '5 minutes' ORDER BY submitted_at`;
    },
    // Submitted forms whose second parent is still to be invited (spouse.js), least recently checked first.
    // With a contact id, only that buyer's.
    async spousesToInvite(contactId = null) {
      return q`SELECT id FROM payments WHERE client = ${client} AND status = 'submitted' AND spouse_status IN ('waiting', 'held')
        AND (${contactId}::text IS NULL OR contact_id = ${contactId})
        ORDER BY spouse_checked_at NULLS FIRST, submitted_at`;
    },
    // The row, for the one caller who may invite now; null for everyone else. A claim a crashed run left behind ends after 10 minutes.
    async claimSpouse(id) {
      const rows = await q`UPDATE payments SET spouse_checked_at = now(), spouse_claimed_until = now() + interval '10 minutes'
        WHERE id = ${id} AND client = ${client} AND status = 'submitted' AND spouse_status IN ('waiting', 'held')
        AND (spouse_claimed_until IS NULL OR spouse_claimed_until < now()) RETURNING *`;
      return rows[0] || null;
    },
    // Changes the second parent on a submitted form. false when they were already invited or are being invited right now.
    async saveSpouse(id, submission, spouseStatus) {
      const rows = await q`UPDATE payments SET submission = ${JSON.stringify(submission)}::jsonb, spouse_status = ${spouseStatus}, spouse_reason = NULL
        WHERE id = ${id} AND client = ${client} AND status = 'submitted' AND (spouse_status IS NULL OR spouse_status IN ('waiting', 'held'))
        AND (spouse_claimed_until IS NULL OR spouse_claimed_until < now()) RETURNING id`;
      return rows.length > 0;
    },
    async retryable(maxAttempts) {
      return q`SELECT * FROM payments WHERE client = ${client} AND status IN ('received', 'error')
        AND attempts < ${maxAttempts} AND received_at < now() - interval '5 minutes' ORDER BY received_at`;
    },
  };
}
