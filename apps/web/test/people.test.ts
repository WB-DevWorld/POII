import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MemberView } from '@poii/contracts';
import { initials, invitationLink, invitationRefusal, isInvitationSecret, joinProblem, orderMembers } from '../src/lib/people';

// People and invitations (ADR-0016 slice 1): the rules the People page and the invitation page share. The journey in a
// browser, under local-signin: people.signin.spec.ts; the API's own rules: apps/api/test/people.api.test.ts.

const SECRET = `poii_inv_${'Ab9_-'.repeat(8)}xyz`; // 43 characters after the prefix, as the API makes them

test('an invitation secret is poii_inv_ and 43 base64url characters, nothing else', () => {
  assert.equal(SECRET.length, 'poii_inv_'.length + 43);
  assert.equal(isInvitationSecret(SECRET), true);
  for (const wrong of [undefined, '', 'poii_inv_', `${SECRET}a`, SECRET.slice(0, -1), SECRET.replace('poii_inv_', 'poii_tok_'), `${SECRET.slice(0, -1)}=`, `${SECRET.slice(0, -1)}/`]) {
    assert.equal(isInvitationSecret(wrong), false, String(wrong));
  }
});

test('the link to send is the web address and the path the API returned, and only that shape', () => {
  assert.equal(invitationLink(`/invitations/${SECRET}`, 'https://poii.example.test'), `https://poii.example.test/invitations/${SECRET}`);
  assert.equal(invitationLink(`/invitations/${SECRET}`, 'http://127.0.0.1:3000/'), `http://127.0.0.1:3000/invitations/${SECRET}`);
  for (const path of [`/invitations/${SECRET}?x=1`, `/invitations/${SECRET}/accept`, `//elsewhere.example/invitations/${SECRET}`, `https://elsewhere.example/invitations/${SECRET}`, '/invitations/not-a-secret', `/settings/${SECRET}`]) {
    assert.equal(invitationLink(path, 'https://poii.example.test'), null, path);
  }
  assert.equal(invitationLink(`/invitations/${SECRET}`, 'not an origin'), null);
});

test('joining: a name, a login by the owner’s rule, a password of 12 to 128 characters typed twice', () => {
  const ok = { displayName: 'Ada Example', login: 'ada.example_1', password: 'twelve chars', again: 'twelve chars' };
  assert.equal(joinProblem(ok), null);
  assert.match(joinProblem({ ...ok, displayName: '   ' }) ?? '', /Enter your name/);
  assert.match(joinProblem({ ...ok, displayName: 'x'.repeat(201) }) ?? '', /at most 200/);
  for (const login of ['ab', 'x'.repeat(31), 'ada example', 'ada@example', 'ádá']) {
    assert.match(joinProblem({ ...ok, login }) ?? '', /3 to 30 letters/, login);
  }
  assert.equal(joinProblem({ ...ok, login: 'abc' }), null);
  assert.equal(joinProblem({ ...ok, login: 'x'.repeat(30) }), null);
  assert.match(joinProblem({ ...ok, password: 'eleven char', again: 'eleven char' }) ?? '', /at least 12/);
  const long = 'p'.repeat(129);
  assert.match(joinProblem({ ...ok, password: long, again: long }) ?? '', /at most 128/);
  assert.match(joinProblem({ ...ok, again: 'twelve chars!' }) ?? '', /not the same/);
});

test('every refusal of a link has a title and plain words; only a used link offers to sign in', () => {
  for (const code of ['invitation_not_found', 'invitation_used', 'invitation_expired', 'invitation_revoked', 'invitations_need_local_signin']) {
    const refusal = invitationRefusal(code);
    assert.ok(refusal, code);
    assert.ok(refusal.title && refusal.message, code);
    assert.doesNotMatch(`${refusal.title} ${refusal.message}`, /invitation_|_signin|\b4\d\d\b/, `${code}: no codes or statuses in the words`);
    assert.equal(refusal.signIn ?? false, code === 'invitation_used', code);
  }
  assert.equal(invitationRefusal('login_taken'), null);
  assert.equal(invitationRefusal('api_unreachable'), null);
});

test('who is in: the owner first, then people still here by when they joined, then those removed, latest first', () => {
  const member = (actorId: string, role: MemberView['role'], joinedAt: string, removedAt: string | null = null): MemberView => ({
    actorId, displayName: actorId, role, invitedByActorId: role === 'owner' ? null : 'owner', joinedAt, removedAt, aiAllowance: null,
  });
  const members = [
    member('gone-early', 'viewer', '2026-01-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z'),
    member('second', 'viewer', '2026-03-01T00:00:00.000Z'),
    member('gone-late', 'approver', '2026-01-02T00:00:00.000Z', '2026-04-01T00:00:00.000Z'),
    member('owner', 'owner', '2026-05-01T00:00:00.000Z'),
    member('first', 'approver', '2026-02-01T00:00:00.000Z'),
  ];
  assert.deepEqual(orderMembers(members).map(m => m.actorId), ['owner', 'first', 'second', 'gone-late', 'gone-early']);
  assert.equal(members[0]!.actorId, 'gone-early', 'the list given is not changed');
});

test('a person\'s round mark: the first letters of the first two words of their name, never empty', () => {
  assert.equal(initials('Ada Lovelace'), 'AL');
  assert.equal(initials('ada  byron lovelace'), 'AB');
  assert.equal(initials('Owner'), 'O');
  assert.equal(initials('  Émile Zola '), 'ÉZ');
  assert.equal(initials('(Ama) K.'), 'AK', 'the first letter of a word, not its punctuation');
  assert.equal(initials('   '), '?');
});
