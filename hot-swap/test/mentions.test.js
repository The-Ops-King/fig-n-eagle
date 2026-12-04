import { test } from 'node:test';
import assert from 'node:assert/strict';
import { typedName, matchUser, resolveUser, AS_EMAIL } from '../lib/mentions.js';

const users = [
  { id: 'U1', name: 'khaled', real_name: 'Khaled Haddad', profile: { display_name: 'Khaled', real_name: 'Khaled Haddad' } },
  { id: 'U2', name: 'tyler', real_name: 'Tyler Ray', profile: { display_name: 'Tyler', real_name: 'Tyler Ray' } },
  { id: 'U3', name: 'sam.a', real_name: 'Sam Adams', profile: { display_name: '', real_name: 'Sam Adams' } },
  { id: 'U4', name: 'sam.b', real_name: 'Sam Brown', profile: { display_name: '', real_name: 'Sam Brown' } },
  { id: 'U5', name: 'old', real_name: 'Gone Person', deleted: true, profile: { display_name: 'gone' } },
  { id: 'B1', name: 'hotswap', is_bot: true, profile: { display_name: 'Khaled' } },
];
const slack = { listUsers: async () => users };

test('typedName strips the subcommand, @ and command words', () => {
  assert.equal(typedName('remove @khaled'), 'khaled');
  assert.equal(typedName('remove   @Khaled Haddad '), 'Khaled Haddad');
  assert.equal(typedName('assign @tyler 3pm tomorrow', [/\btomorrow\b/gi, /\b\d{1,2}(?::00)?\s*(?:am|pm)?\b/gi]), 'tyler');
  assert.equal(typedName('remove'), '');
});

test('matchUser: handle, display name, full name, first name, case-insensitive', () => {
  assert.deepEqual(matchUser(users, 'khaled'), { id: 'U1' });
  assert.deepEqual(matchUser(users, 'KHALED HADDAD'), { id: 'U1' });
  assert.deepEqual(matchUser(users, 'Tyler'), { id: 'U2' });
  assert.deepEqual(matchUser(users, 'sam.b'), { id: 'U4' });
  assert.deepEqual(matchUser(users, 'Sam Adams'), { id: 'U3' });
});

test('matchUser: ambiguous first name, unknown, deleted users and bots', () => {
  assert.equal(matchUser(users, 'sam').error, 'ambiguous');
  assert.deepEqual(matchUser(users, 'sam').names.sort(), ['Sam Adams', 'Sam Brown']);
  assert.equal(matchUser(users, 'nobody').error, 'not_found');
  assert.equal(matchUser(users, 'gone').error, 'not_found');
});

test('resolveUser prefers an escaped mention and skips the user lookup', async () => {
  const noLookup = { listUsers: async () => { throw new Error('should not call'); } };
  assert.deepEqual(await resolveUser('remove <@U9ZZ|khaled>', noLookup, 'usage'), { id: 'U9ZZ' });
  assert.deepEqual(await resolveUser('remove <@W123>', noLookup, 'usage'), { id: 'W123' });
});

test('resolveUser falls back to the plain @name and explains failures', async () => {
  assert.deepEqual(await resolveUser('remove @khaled', slack, 'usage'), { id: 'U1' });
  assert.equal((await resolveUser('remove', slack, 'usage')).message, 'usage');
  assert.match((await resolveUser('remove @sam', slack, 'usage')).message, /More than one person matches "@sam": @sam.a \(Sam Adams\), @sam.b \(Sam Brown\)/);
  assert.match((await resolveUser('remove @zed', slack, 'usage')).message, /No one in Slack matches "@zed"/);
});

test('resolveUser narrows an ambiguous name with prefer()', async () => {
  assert.deepEqual(await resolveUser('add @sam', slack, 'usage', { prefer: async (u) => u.id === 'U4' }), { id: 'U4' });
  assert.match((await resolveUser('add @sam', slack, 'usage', { prefer: () => true })).message, /More than one person/);
  assert.match((await resolveUser('add @sam', slack, 'usage', { prefer: () => false })).message, /More than one person/);
});

test('an exact Slack handle beats another person whose display name is the same word', () => {
  const vinces = [
    { id: 'UV1', name: 'vince', real_name: 'Vince Snyder', profile: { display_name: 'Vince Snyder', real_name: 'Vince Snyder' } },
    { id: 'UV2', name: 'vince939', real_name: 'Vince', profile: { display_name: 'Vince', real_name: 'Vince' } },
  ];
  assert.deepEqual(matchUser(vinces, 'vince'), { id: 'UV1' });
  assert.deepEqual(matchUser(vinces, 'vince939'), { id: 'UV2' });
});

test('"add @name as email" leaves only the name to match', async () => {
  for (const text of ['add @vince as vince@figandeagle.com', 'add @vince as <mailto:vince@figandeagle.com|vince@figandeagle.com>']) {
    assert.equal(text.match(AS_EMAIL)[1], 'vince@figandeagle.com');
    assert.equal(typedName(text, [AS_EMAIL]), 'vince');
  }
});
