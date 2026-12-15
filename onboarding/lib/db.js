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

const COLUMNS = new Set(['status', 'reason', 'attempts', 'error', 'contact_id', 'deal_id', 'closer_user_id', 'notify_slack_id',
  'form_sent_at', 'nudged_at', 'escalated_at', 'submitted_at', 'submission', 'program_key']);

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
    // Another payment already holding a form for this deal (sent or submitted), if any.
    async formForDeal(dealId, exceptId) {
      const rows = await q`SELECT * FROM payments WHERE client = ${client} AND deal_id = ${dealId} AND id <> ${exceptId}
        AND status IN ('sent', 'submitted') ORDER BY received_at LIMIT 1`;
      return rows[0] || null;
    },
    // Payments that started a sale (form sent, waiting, failed or done) since an ISO time.
    async recent(since) {
      return q`SELECT * FROM payments WHERE client = ${client} AND status IN ('received', 'error', 'sent', 'submitted')
        AND COALESCE(paid_at, received_at) >= ${since} ORDER BY COALESCE(paid_at, received_at) DESC LIMIT 200`;
    },
    async openForms() {
      return q`SELECT * FROM payments WHERE client = ${client} AND status = 'sent' ORDER BY form_sent_at`;
    },
    async retryable(maxAttempts) {
      return q`SELECT * FROM payments WHERE client = ${client} AND status IN ('received', 'error')
        AND attempts < ${maxAttempts} AND received_at < now() - interval '5 minutes' ORDER BY received_at`;
    },
  };
}
