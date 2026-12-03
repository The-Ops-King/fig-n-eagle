import { neon } from '@neondatabase/serverless';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const SCHEMA = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'db', 'schema.sql'), 'utf8');
let sql;

// Splits schema.sql into statements. Comments are removed first (whole-line and trailing), so a
// semicolon inside a comment can't split a statement. The schema has no string literals.
export function schemaStatements(text) {
  return text.split('\n').map((l) => l.replace(/--.*$/, '')).join('\n')
    .split(';').map((s) => s.trim()).filter(Boolean);
}
let ready;

function conn() {
  if (!sql) {
    const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
    if (!url) throw new Error('Missing env DATABASE_URL (connect the Neon store to this Vercel project)');
    sql = neon(url);
  }
  ready ??= (async () => {
    for (const st of schemaStatements(SCHEMA)) await sql.query(st);
  })().catch((e) => { ready = undefined; throw e; });
  return ready.then(() => sql);
}

export async function loadRows(business) {
  const db = await conn();
  const rows = await db`SELECT * FROM availability_calendars WHERE business = ${business}`;
  return new Map(rows.map((r) => [r.calendar_id, r]));
}

export async function saveRow(calendarId, business, r) {
  const db = await conn();
  await db`
    INSERT INTO availability_calendars
      (calendar_id, business, status, pending_status, pending_count, window_days, long_since, long_alerted,
       error_count, error_alerted, last_calls, last_calls_short, checked_at, last_posted_at, last_tighten_at, low_window, fast_until, last_low_at, status_window)
    VALUES (${calendarId}, ${business}, ${r.status}, ${r.pending_status}, ${r.pending_count}, ${r.window_days},
       ${r.long_since}, ${r.long_alerted}, ${r.error_count}, ${r.error_alerted}, ${r.last_calls},
       ${r.last_calls_short}, ${r.checked_at}, ${r.last_posted_at}, ${r.last_tighten_at}, ${r.low_window}, ${r.fast_until}, ${r.last_low_at}, ${r.status_window})
    ON CONFLICT (calendar_id) DO UPDATE SET
      business = EXCLUDED.business, status = EXCLUDED.status, pending_status = EXCLUDED.pending_status,
      pending_count = EXCLUDED.pending_count, window_days = EXCLUDED.window_days, long_since = EXCLUDED.long_since,
      long_alerted = EXCLUDED.long_alerted, error_count = EXCLUDED.error_count, error_alerted = EXCLUDED.error_alerted,
      last_calls = EXCLUDED.last_calls, last_calls_short = EXCLUDED.last_calls_short, checked_at = EXCLUDED.checked_at,
      last_posted_at = EXCLUDED.last_posted_at, last_tighten_at = EXCLUDED.last_tighten_at, low_window = EXCLUDED.low_window, fast_until = EXCLUDED.fast_until, last_low_at = EXCLUDED.last_low_at, status_window = EXCLUDED.status_window`;
}
