// Unit tests of typed drafts (ADR-0015 §10: "typed drafts stay on the device until they can be sent";
// src/lib/offline-drafts.ts): which forms and fields are kept and which never, the person and the bounds, what a failed
// send means, the notes, dropping the drafts of deleted items, and the places drafts must never reach (the service
// worker, the offline copies, URLs and logs). In a browser, against the real app: test/offline-drafts.spec.ts.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { test } from 'node:test';
import {
  DRAFT_PERSON, DRAFT_VERSION, draftBytes, DRAFTS_DB, goneItems, isDraftItem, MAX_DRAFT_AGE_DAYS, MAX_DRAFT_BYTES, MAX_DRAFTS, MAX_DRAFTS_BYTES, planDropAll,
  planDropItems, planItems, planRead, planRemove, planSave, pruneDrafts, type StoredDraft,
} from '../src/lib/offline-drafts';
import {
  DRAFT_FORMS, draftFieldAllowed, draftKey, draftNoteText, draftSpec, makeDraft, sendOutcome, typedValues, usableSpec, type DraftSpec,
} from '../src/lib/offline-drafts-forms';
import { personKey } from '../src/lib/offline-person';
import { itemFromKey, PERSON } from '../src/lib/offline-store';
import { isStaleBuildError } from '../src/lib/update-error';

const web = join(__dirname, '..');
const src = join(web, 'src');
const read = (...parts: string[]) => readFileSync(join(web, ...parts), 'utf8');
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ME = 'a'.repeat(32);
const OTHER = 'b'.repeat(32);
const NOW = Date.parse('2026-12-03T10:00:00Z');
const DAY = 86_400_000;

function spec(over: Partial<DraftSpec> = {}): DraftSpec & { person: string } {
  return { person: ME, form: 'record-edit', at: [id(1)], item: `record:${id(1)}`, neverSend: false, ...over } as DraftSpec & { person: string };
}

function stored(n: number, over: Partial<StoredDraft> = {}): StoredDraft {
  const fields = { note: `note ${n}` };
  return { v: DRAFT_VERSION, key: `record-confirm:${id(n)}`, person: ME, item: `record:${id(n)}`, fields, savedAt: NOW - n * 1000, bytes: draftBytes(fields), reason: 'not_sent', ...over };
}

function files(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

test('the database is named so that every sign-out clears it, and the sign-in page deletes it by name too', () => {
  assert.ok(DRAFTS_DB.startsWith('poii'));
  const device = read('src', 'lib', 'offline-device.ts');
  assert.match(device, /indexedDB\.deleteDatabase\(DRAFTS_DB\)/);
  assert.match(device, /name\?\.startsWith\('poii'\)/);
});

test('the forms kept: free text only, never a credential, a link or a hidden value', () => {
  assert.deepEqual(Object.keys(DRAFT_FORMS).sort(), [
    'ask-message', 'record-confirm', 'record-edit', 'record-reject', 'record-replace', 'record-stage', 'record-supersede', 'source-mark', 'source-new', 'source-record',
    'source-revision',
  ]);
  const fields = new Set(Object.values(DRAFT_FORMS).flat());
  assert.deepEqual([...fields].sort(), ['body', 'content', 'message', 'note', 'reason', 'title']);
  for (const name of fields) assert.doesNotMatch(name, /pass|token|secret|key|url|mail|code|login/i);
});

test('only text inputs and textareas are kept: never a password, hidden, file, URL or e-mail field, nor a credential the browser fills', () => {
  assert.equal(draftFieldAllowed({ tagName: 'TEXTAREA', type: 'textarea' }), true);
  assert.equal(draftFieldAllowed({ tagName: 'INPUT', type: 'text' }), true);
  assert.equal(draftFieldAllowed({ tagName: 'input' }), true);
  for (const type of ['password', 'hidden', 'file', 'url', 'email', 'search', 'checkbox', 'radio', 'number', 'datetime-local', 'tel']) {
    assert.equal(draftFieldAllowed({ tagName: 'INPUT', type }), false, type);
  }
  assert.equal(draftFieldAllowed({ tagName: 'SELECT', type: 'select-one' }), false);
  assert.equal(draftFieldAllowed({ tagName: 'INPUT', type: 'text', autocomplete: 'current-password' }), false);
  assert.equal(draftFieldAllowed({ tagName: 'INPUT', type: 'text', autocomplete: 'one-time-code' }), false);
  assert.equal(draftFieldAllowed({ tagName: 'INPUT', type: 'text', autocomplete: 'cc-number' }), false);
});

test('a form with drafts is used only on the pages chosen, never on sign-in, account, invitations, tokens, settings, the connector or sharing', () => {
  const app = join(src, 'app');
  const using = files(src)
    .filter(path => /\.tsx$/.test(path) && !path.endsWith(`${sep}DraftForm.tsx`))
    .filter(path => /<DraftForm\b/.test(readFileSync(path, 'utf8')))
    .map(path => relative(src, path).split(sep).join('/'))
    .sort();
  assert.deepEqual(using, [
    // Ask POII (ADR-0020 §9): the question on /ask and Home, and a chat's message box.
    'app/ask/[id]/page.tsx',
    'app/ask/page.tsx',
    'app/home/HomeScreen.tsx',
    'app/records/[id]/page.tsx',
    'app/records/[id]/supersede/page.tsx',
    'app/sources/[id]/read/page.tsx',
    'app/sources/new/page.tsx',
    'components/CandidateForm.tsx',
    // The Reader's "Details" (ADR-0023 §5): "Add a version", the details page's form, folded into the Reader.
    'components/ReaderDetails.tsx',
    // "Does it replace an earlier decision?" (first-use findings): the reading view's and the record page's own forms.
    'components/ReplaceChoice.tsx',
  ]);
  for (const path of files(app)) {
    const rel = relative(app, path).split(sep).join('/');
    if (!/^(signin|account|invitations|tokens|settings|connector|sharing|s|backup|imports)\//.test(rel)) continue;
    const text = readFileSync(path, 'utf8');
    assert.doesNotMatch(text, /DraftForm|offline-drafts|CandidateForm/, rel);
  }
  // The candidate form is a draft form only where the Reader says so, and never for a never-send source.
  assert.match(read('src', 'app', 'sources', '[id]', 'read', 'page.tsx'), /draftSpec\(person, 'source-record', .*neverSendSource\)/);
});

test('the service worker and the offline copies never see drafts', () => {
  const worker = read('public', 'sw.js');
  assert.doesNotMatch(worker, /indexedDB|IDB|draft/i);
  // The copies, the offline page and its frame are made by the server and kept by the worker: no draft code in them.
  const offlineDir = join(src, 'app', 'offline');
  for (const path of files(offlineDir)) {
    const rel = relative(offlineDir, path).split(sep).join('/');
    if (!/^(source|record)\/|^(page|OfflineFrame|CopyParts|OfflineList)\.tsx$/.test(rel)) continue;
    assert.doesNotMatch(readFileSync(path, 'utf8'), /DraftForm|offline-drafts/, rel);
  }
});

test('draft text is data: the draft code logs nothing and never touches a URL or the history', () => {
  for (const path of ['src/lib/offline-drafts.ts', 'src/lib/offline-drafts-forms.ts', 'src/lib/offline-drafts-device.ts', 'src/app/offline/DraftForm.tsx']) {
    const text = read(...path.split('/'));
    assert.doesNotMatch(text, /console\.|location\.|history\.|URLSearchParams|searchParams|reportError|new Error\(`/, path);
  }
  // The check sends item ids, never the fields.
  const device = read('src', 'lib', 'offline-drafts-device.ts');
  assert.match(device, /items: items\.map\(item => \(\{ item, digest: '', records: \[\], sources: \[\] \}\)\)/);
});

test("nothing is sent on its own: Next's automatic replay of server actions after a reconnection stays off", () => {
  assert.doesNotMatch(read('next.config.ts'), /useOffline/);
  const form = read('src', 'app', 'offline', 'DraftForm.tsx');
  assert.doesNotMatch(form, /requestSubmit|\.submit\(|startTransition|fetch\(/);
});

test('a form key names the form and what tells it apart; anything else keeps nothing', () => {
  assert.equal(draftKey(spec()), `record-edit:${id(1)}`);
  assert.equal(draftKey(spec({ form: 'source-mark', at: [id(2), '120-180'] })), `source-mark:${id(2)}:120-180`);
  assert.equal(draftKey(spec({ form: 'source-new', at: [] })), 'source-new');
  assert.equal(draftKey(spec({ form: 'nope' as never })), null);
  assert.equal(draftKey(spec({ form: 'toString' as never })), null);
  assert.equal(draftKey(spec({ at: ['../x'] })), null);
  assert.equal(draftKey(spec({ at: ['typed text'] })), null);
  assert.equal(draftKey(spec({ at: [id(1), id(2), id(3), id(4)] })), null);

  assert.equal(usableSpec(spec()), true);
  assert.equal(usableSpec(spec({ item: null })), true);
  assert.equal(usableSpec(undefined), false);
  assert.equal(usableSpec(spec({ person: undefined })), false);
  assert.equal(usableSpec(spec({ person: 'owner@example' })), false);
  assert.equal(usableSpec(spec({ item: 'source:nope' })), false);
  assert.equal(draftSpec(undefined, 'record-edit', [id(1)], null, false), undefined);
  assert.deepEqual(draftSpec(ME, 'source-new', [], null, false, 'neverSendToAi'), {
    person: ME, form: 'source-new', at: [], item: null, neverSend: false, neverSendField: 'neverSendToAi',
  });
  // The person key is #186's: a hash of workspace and actor, never a name or an address. The drafts' own checks of a
  // person key and an item agree with offline reading's.
  assert.match(personKey(id(7), id(8)), PERSON);
  assert.equal(DRAFT_PERSON.source, PERSON.source);
  for (const item of [`record:${id(1)}`, `source:${id(2)}`, `records:${id(1)}`, 'record:x', `record:${id(1)}:x`, `RECORD:${id(1)}`, '']) {
    assert.equal(isDraftItem(item), itemFromKey(item) !== null, item);
  }
});

test('only what was typed is kept: nothing when every field is empty or as the page gave it', () => {
  assert.equal(typedValues({ title: '', body: '  ' }, null), null);
  assert.equal(typedValues({ title: 'A', body: 'B' }, { title: 'A', body: 'B' }), null);
  assert.deepEqual(typedValues({ title: 'A', body: 'B2' }, { title: 'A', body: 'B' }), { title: 'A', body: 'B2' });
  assert.deepEqual(typedValues({ note: 'why' }, null), { note: 'why' });
});

test('one person at a time, and the bounds: count, size, total and age; the newest stay', () => {
  const mine = Array.from({ length: MAX_DRAFTS + 3 }, (_, i) => stored(i + 1));
  const theirs = stored(99, { person: OTHER });
  const old = stored(98, { savedAt: NOW - (MAX_DRAFT_AGE_DAYS + 1) * DAY });
  const huge = stored(97, { bytes: MAX_DRAFT_BYTES + 1 });
  const odd = { key: 'record-confirm:x', v: 0 };
  const { keep, drop } = pruneDrafts([...mine, theirs, old, huge, odd, null, 'text'], ME, NOW);
  assert.equal(keep.length, MAX_DRAFTS);
  assert.deepEqual(keep.map(d => d.key), mine.slice(0, MAX_DRAFTS).map(d => d.key), 'newest first');
  assert.deepEqual(drop.sort(), [...mine.slice(MAX_DRAFTS).map(d => d.key), theirs.key, old.key, huge.key, odd.key].sort());

  const big = Math.floor(MAX_DRAFT_BYTES * 0.9);
  const heavy = Array.from({ length: 7 }, (_, i) => stored(i + 1, { bytes: big }));
  const bounded = pruneDrafts(heavy, ME, NOW);
  assert.equal(bounded.keep.length, Math.floor(MAX_DRAFTS_BYTES / big));
  assert.ok(bounded.keep.reduce((sum, d) => sum + d.bytes, 0) <= MAX_DRAFTS_BYTES);
});

test('keeping a draft replaces the form’s earlier one; another person’s go first; one too large is not kept and its older one goes', () => {
  const earlier = stored(1);
  const theirs = stored(2, { person: OTHER });
  const next = makeDraft(spec({ form: 'record-confirm', item: `record:${id(1)}` }), { note: 'again' }, 'not_sent', NOW);
  assert.equal(next.key, earlier.key);
  const plan = planSave([earlier, theirs], ME, next, NOW);
  assert.equal(plan.result, true);
  assert.equal(plan.put, next);
  assert.deepEqual(plan.remove, [theirs.key]);

  const tooLarge = makeDraft(spec({ form: 'record-confirm' }), { note: 'x'.repeat(MAX_DRAFT_BYTES) }, 'not_sent', NOW);
  const refused = planSave([earlier], ME, tooLarge, NOW);
  assert.equal(refused.result, false);
  assert.equal(refused.put, undefined);
  assert.deepEqual(refused.remove, [earlier.key]);
  assert.equal(planSave([], ME, { ...next, person: OTHER }, NOW).result, false);
});

test('reading, removing, and the drafts of deleted or never-send items', () => {
  const a = stored(1);
  const b = stored(2, { item: `source:${id(5)}`, key: `source-revision:${id(5)}` });
  const loose = stored(3, { item: null, key: 'source-new' });
  const theirs = stored(4, { person: OTHER });
  assert.deepEqual(planRead([a, theirs], ME, a.key, NOW), { remove: [theirs.key], result: a });
  assert.equal(planRead([theirs], ME, theirs.key, NOW).result, null, "another person's draft is never shown");
  assert.deepEqual(planRemove([a, b], ME, a.key, NOW).remove, [a.key]);
  assert.deepEqual(planItems([a, b, loose], ME, NOW).result, [`record:${id(1)}`, `source:${id(5)}`]);
  assert.deepEqual(planDropItems([a, b, loose], ME, [`source:${id(5)}`], NOW), { remove: [b.key], result: 1 });
  assert.deepEqual(planDropAll([a, b, null]).remove, [a.key, b.key]);
  assert.deepEqual(
    goneItems({ results: [
      { item: `record:${id(1)}`, status: 'gone' },
      { item: `source:${id(5)}`, status: 'withheld' },
      { item: `record:${id(6)}`, status: 'changed' },
      { item: `record:${id(7)}`, status: 'unknown' },
      { item: 7, status: 'gone' },
    ] }),
    [`record:${id(1)}`, `source:${id(5)}`],
  );
  assert.deepEqual(goneItems(null), []);
});

test('what a failed send means: sent (a redirect), not sent (the fetch failed, or POII was updated), or not known', () => {
  const redirect = Object.assign(new Error('NEXT_REDIRECT'), { digest: 'NEXT_REDIRECT;push;/records/x?notice=edited;307;' });
  assert.equal(sendOutcome(redirect, isStaleBuildError), 'sent');
  assert.equal(sendOutcome(new TypeError('Failed to fetch'), isStaleBuildError), 'not_sent');
  assert.equal(sendOutcome(new TypeError('Load failed'), isStaleBuildError), 'not_sent');
  assert.equal(sendOutcome(Object.assign(new Error('x'), { name: 'UnrecognizedActionError' }), isStaleBuildError), 'stale');
  assert.equal(sendOutcome(Object.assign(new Error('An unexpected response was received from the server.'), {}), isStaleBuildError), 'unknown');
  assert.equal(sendOutcome(Object.assign(new Error('boom'), { digest: '1234567' }), isStaleBuildError), 'unknown');
  assert.equal(sendOutcome(new DOMException('aborted', 'AbortError'), isStaleBuildError), 'unknown');
  assert.equal(sendOutcome(null, isStaleBuildError), 'unknown');
});

test('the notes say plainly that the text is kept on this device and not sent yet, or why it is not kept', () => {
  assert.equal(draftNoteText({ cause: 'offline', kept: 'kept' }), 'Not sent: this device is offline. What you typed is kept on this device until you send it.');
  assert.equal(draftNoteText({ cause: 'unreachable', kept: 'kept' }), 'Not confirmed: POII did not answer, so this may or may not have been saved. What you typed is kept on this device: check before you send it again.');
  assert.equal(draftNoteText({ cause: 'earlier', kept: 'kept' }), 'Not sent yet: what you typed here earlier is kept on this device until you send it.');
  assert.match(draftNoteText({ cause: 'earlier_unconfirmed', kept: 'kept' }), /did not confirm/);
  assert.match(draftNoteText({ cause: 'offline', kept: 'never_send' }), /not kept on this device, because it is never sent to AI/);
  assert.match(draftNoteText({ cause: 'unreachable', kept: 'too_long' }), /too long to keep on this device/);
  assert.match(draftNoteText({ cause: 'offline', kept: 'not_stored' }), /could not keep/);
  assert.match(draftNoteText({ cause: 'earlier', kept: 'never_send' }), /no longer kept on this device/);
  assert.equal(draftNoteText({ cause: 'unreachable_nothing' }), 'Not confirmed: POII did not answer, so this may or may not have been saved. Check before you send it again.');
  assert.equal(draftNoteText({ cause: 'removed' }), 'Removed from this device.');
});
