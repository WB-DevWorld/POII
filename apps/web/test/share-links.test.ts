// Share links (ADR-0016 slice 2): the web app's rules around a link. The API's own checks (who may share, what may
// leave, the secret, the limits) are tested in apps/api/test/share-links.api.test.ts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { markedRuns } from '../src/lib/offsets';
import {
  createBody, EXPIRY_CHOICES, expiryFor, expiryWords, isLinkFor, isShareSecret, itemHref, linkName, SHARED_PAGE_HEADERS, sharedRefusal,
  shareLinkUrl, shareProblemMessage, shareTarget, sharingHref,
} from '../src/lib/share-links';

const SECRET = `poii_shr_${'Ab9_-'.repeat(8)}xyz`;
const ID = '0b7a6c1e-2f3d-4a5b-8c9d-0e1f2a3b4c5d';
const PROJECT = '9d8c7b6a-5f4e-4d3c-9b2a-1f0e9d8c7b6a';

test('a share secret is exactly poii_shr_ and 43 base64url characters', () => {
  assert.equal(SECRET.length, 'poii_shr_'.length + 43);
  assert.ok(isShareSecret(SECRET));
  for (const bad of ['', 'poii_shr_', `${SECRET}x`, SECRET.slice(0, -1), SECRET.replace('poii_shr_', 'poii_inv_'), `${SECRET.slice(0, -1)}=`, `${SECRET.slice(0, -1)}/`]) {
    assert.equal(isShareSecret(bad), false, bad);
  }
});

test('a new link is shown only as /s/<secret> on the web app’s own origin', () => {
  assert.equal(shareLinkUrl(`/s/${SECRET}`, 'https://poii.example'), `https://poii.example/s/${SECRET}`);
  assert.equal(shareLinkUrl(`/s/${SECRET}`, 'https://poii.example/some/path'), `https://poii.example/s/${SECRET}`);
  for (const path of [`/s/${SECRET}?x=1`, `/s/${SECRET}/more`, `//evil.example/s/${SECRET}`, `https://evil.example/s/${SECRET}`, '/s/not-a-secret', `/invitations/${SECRET}`]) {
    assert.equal(shareLinkUrl(path, 'https://poii.example'), null, path);
  }
  assert.equal(shareLinkUrl(`/s/${SECRET}`, 'javascript:alert(1)'), null);
  assert.equal(shareLinkUrl(`/s/${SECRET}`, 'not a url'), null);
});

test('a link works for one of the offered times, the longest kept just inside the API’s year', () => {
  const now = new Date('2026-12-03T12:00:00.000Z');
  assert.equal(expiryFor(30, now), '2027-01-02T12:00:00.000Z');
  assert.equal(expiryFor(1, now), '2026-12-04T12:00:00.000Z');
  const year = new Date(expiryFor(365, now) ?? '');
  assert.ok(year.getTime() < now.getTime() + 365 * 24 * 60 * 60 * 1000);
  assert.ok(year.getTime() > now.getTime() + 364 * 24 * 60 * 60 * 1000);
  for (const days of [0, 2, 366, Number.NaN, -1]) assert.equal(expiryFor(days, now), null, String(days));
  assert.deepEqual(EXPIRY_CHOICES.map(expiryWords), ['1 day', '7 days', '30 days', '90 days', '1 year']);
});

test('the Shared links page names one target, or none', () => {
  assert.deepEqual(shareTarget('story', ID, undefined), { kind: 'story', targetId: ID });
  assert.deepEqual(shareTarget('conversation', ID.toUpperCase(), undefined), { kind: 'conversation', targetId: ID });
  assert.deepEqual(shareTarget('context_pack', ID, undefined), { kind: 'context_pack', targetId: ID });
  assert.deepEqual(shareTarget('picture', undefined, undefined), { kind: 'picture', projectId: null });
  assert.deepEqual(shareTarget('picture', undefined, PROJECT), { kind: 'picture', projectId: PROJECT });
  // A picture has no item of its own; the others have no project; ids are ids.
  assert.equal(shareTarget('picture', ID, undefined), null);
  assert.equal(shareTarget('story', ID, PROJECT), null);
  assert.equal(shareTarget('story', undefined, undefined), null);
  assert.equal(shareTarget('story', '../people', undefined), null);
  assert.equal(shareTarget('picture', undefined, 'x'), null);
  assert.equal(shareTarget('backup', ID, undefined), null);
});

test('a target leads to its Shared links page, its request body and the links about it', () => {
  const story = { kind: 'story' as const, targetId: ID };
  const area = { kind: 'picture' as const, projectId: PROJECT };
  const all = { kind: 'picture' as const, projectId: null };
  assert.equal(sharingHref(story), `/sharing?kind=story&target=${ID}`);
  assert.equal(sharingHref(area), `/sharing?kind=picture&project=${PROJECT}`);
  assert.equal(sharingHref(all), '/sharing?kind=picture');
  const at = '2027-01-02T12:00:00.000Z';
  assert.deepEqual(createBody(story, at, false), { kind: 'story', targetId: ID, expiresAt: at, includeNeverSend: false });
  assert.deepEqual(createBody(area, at, true), { kind: 'picture', projectId: PROJECT, expiresAt: at, includeNeverSend: true });
  assert.deepEqual(createBody(all, at, false), { kind: 'picture', expiresAt: at, includeNeverSend: false });
  assert.ok(isLinkFor({ kind: 'story', targetId: ID, projectId: null }, story));
  assert.equal(isLinkFor({ kind: 'conversation', targetId: ID, projectId: null }, story), false);
  assert.ok(isLinkFor({ kind: 'picture', targetId: null, projectId: PROJECT }, area));
  assert.equal(isLinkFor({ kind: 'picture', targetId: null, projectId: PROJECT }, all), false);
  assert.equal(isLinkFor({ kind: 'picture', targetId: null, projectId: null }, area), false);
});

test('the owner is led back to the shared item in POII', () => {
  assert.equal(itemHref({ kind: 'conversation', targetId: ID, projectId: null }), `/sources/${ID}/read`);
  assert.equal(itemHref({ kind: 'story', targetId: ID, projectId: null }), `/records/${ID}`);
  assert.equal(itemHref({ kind: 'picture', targetId: null, projectId: PROJECT }), `/picture?area=${PROJECT}`);
  assert.equal(itemHref({ kind: 'picture', targetId: null, projectId: null }), '/picture');
  assert.equal(itemHref({ kind: 'context_pack', targetId: ID, projectId: null }), `/export?run=${ID}`);
});

test('a link names its item as the API names it now, or by its kind once the item is gone', () => {
  const name = (kind: 'conversation' | 'story' | 'picture' | 'context_pack', fields: { projectId?: string; targetTitle?: string; targetMadeAt?: string } = {}) =>
    linkName({ kind, projectId: fields.projectId ?? null, targetTitle: fields.targetTitle ?? null, targetMadeAt: fields.targetMadeAt ?? null });
  assert.equal(name('conversation', { targetTitle: 'Planning call' }), 'Planning call');
  assert.equal(name('story', { targetTitle: 'Keep one region' }), 'Keep one region');
  assert.equal(name('picture'), 'The current picture, every project');
  assert.equal(name('picture', { projectId: PROJECT, targetTitle: 'Lanternfish' }), 'The current picture of Lanternfish');
  assert.equal(name('context_pack', { targetMadeAt: '2026-11-26T10:38:12.000Z' }), 'Context pack made 26 Nov 2026, 10:38 UTC');
  // Gone: no name from the API.
  assert.equal(name('conversation'), 'A conversation');
  assert.equal(name('story'), 'A record');
  assert.equal(name('picture', { projectId: PROJECT }), 'The current picture of an area');
  assert.equal(name('context_pack'), 'A context pack');
});

test('refusals are plain words, never codes', () => {
  const owner = [
    shareProblemMessage('share_never_send', { reason: 'never_send_source' }),
    shareProblemMessage('share_never_send', { reason: 'derived_record' }),
    shareProblemMessage('share_never_send', { reason: 'pack_touches_never_send' }),
    shareProblemMessage('share_never_send'),
    shareProblemMessage('not_confirmed'),
    shareProblemMessage('not_a_context_pack'),
    shareProblemMessage('invalid_expiry'),
    shareProblemMessage('role_not_allowed'),
  ];
  assert.match(owner[0] ?? '', /conversation is never sent/);
  assert.match(owner[1] ?? '', /record comes from/);
  assert.match(owner[2] ?? '', /pack holds/);
  assert.equal(shareProblemMessage('something_else'), null);
  const guest = ['share_link_not_found', 'share_link_revoked', 'share_link_expired', 'share_link_target_gone', 'share_link_withheld', 'rate_limited'].map(code => {
    const refusal = sharedRefusal(code);
    assert.ok(refusal, code);
    return `${refusal.title} ${refusal.message}`;
  });
  assert.equal(sharedRefusal('invitation_not_found'), null);
  for (const words of [...owner, ...guest]) {
    assert.ok(words);
    assert.doesNotMatch(words, /[a-z]+_[a-z_]+/, `a code in "${words}"`);
  }
  // A guest is never told why a link was withheld beyond "kept inside POII": not which rule, not "never send".
  for (const words of guest) assert.doesNotMatch(words, /never.send/i);
});

test('a shared page is never indexed and never sends its address as a referrer', () => {
  // Only POII's origin (not no-referrer: a form the page sends without JavaScript must still say it comes from POII).
  assert.equal(SHARED_PAGE_HEADERS['referrer-policy'], 'strict-origin');
  assert.match(SHARED_PAGE_HEADERS['x-robots-tag'], /noindex/);
  assert.match(SHARED_PAGE_HEADERS['x-robots-tag'], /nofollow/);
});

test('marked text is cut where marks begin and end, and covers the slice exactly', () => {
  // "Hello brave new world": mark 1 over "brave new", mark 2 over "new world", one empty and one outside.
  const marks = [{ start: 6, end: 15, n: 1 }, { start: 12, end: 21, n: 2 }, { start: 3, end: 3, n: 3 }, { start: 30, end: 40, n: 4 }];
  assert.deepEqual(markedRuns(0, 21, marks), [
    { start: 0, end: 6, marks: [] },
    { start: 6, end: 12, marks: [1] },
    { start: 12, end: 15, marks: [1, 2] },
    { start: 15, end: 21, marks: [2] },
  ]);
  // A slice inside a mark: one piece, marked.
  assert.deepEqual(markedRuns(7, 10, marks), [{ start: 7, end: 10, marks: [1] }]);
  // No marks, or an empty slice.
  assert.deepEqual(markedRuns(0, 5, []), [{ start: 0, end: 5, marks: [] }]);
  assert.deepEqual(markedRuns(5, 5, marks), []);
});
