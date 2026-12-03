import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schemaStatements } from '../lib/db.js';

test('schema.sql splits into clean statements, even with semicolons in comments', () => {
  const sts = schemaStatements(readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8'));
  assert.ok(sts[0].startsWith('CREATE TABLE IF NOT EXISTS availability_calendars'));
  for (const st of sts) {
    assert.doesNotMatch(st, /--/);
    assert.match(st, /^(CREATE TABLE|ALTER TABLE)/);
  }
  assert.deepEqual(schemaStatements('SELECT 1; -- a; b\nSELECT 2;'), ['SELECT 1', 'SELECT 2']);
});
