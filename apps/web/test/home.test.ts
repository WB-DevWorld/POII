import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BrowseResponse } from '@poii/contracts';
import {
  broughtInWords, foldedHref, HOME_DESCRIPTION, HOME_PATH, LOOK_IN_ALL, lookInFiles, sinceCountWords, stoppedRows, UNFILED_WORDS, waitingTag,
} from '../src/lib/home';
import { KEYBOARD_MIN_PX, keyboardInset } from '../src/lib/home-dock';
import { browseViewTerms, reviewStateTerms, sourceKindTerms } from '../src/lib/labels';

// Home (ADR-0023 §4): the pure parts of the page that replaced Start. The page itself is tested in the browser
// (test/home.spec.ts).

type Item = BrowseResponse['items'][number];
const P = '0b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';
const F = '1b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** One item of `/v1/browse`, with only what Home reads. */
function item(n: number, over: Record<string, unknown> = {}, filing: Partial<Item['filing']> = {}): Item {
  return {
    source: {
      id: id(n), title: `Item ${n}`, kind: 'paste', origin: null, createdAt: `2026-12-0${n}T10:00:00.000Z`, archivedAt: null,
      aiAllowed: true, candidateCount: 0, ...over,
    },
    filing: { sourceId: id(n), projects: [], folders: [], ...filing },
  } as unknown as Item;
}

test('the purpose line is the decided sentence, word for word (ADR-0023 §9)', () => {
  assert.equal(
    HOME_DESCRIPTION,
    'POII keeps what you said, what you decided and where it came from, so you and any AI you use can pick up where you stopped.',
  );
  assert.equal(HOME_PATH, '/home');
});

test('an old address folds into the new one with its whole query (ADR-0023 §5)', () => {
  assert.equal(foldedHref('/home', {}), '/home');
  assert.equal(foldedHref('/home', { notice: 'joined' }), '/home?notice=joined');
  // Every value of every name, in the order it came; nothing is dropped and nothing is added.
  assert.equal(foldedHref('/home', { notice: 'joined', x: ['1', '2'], empty: '' }), '/home?notice=joined&x=1&x=2&empty=');
  assert.equal(foldedHref('/home', { gone: undefined, kept: 'a b&c' }), '/home?kept=a+b%26c');
  // A value cannot become a path or another address: it stays a query value.
  assert.equal(foldedHref('/home', { next: '//evil.example/x?y#z' }), '/home?next=%2F%2Fevil.example%2Fx%3Fy%23z');
});

test('"Where you stopped": the title, then where it is filed and when, then its tags; archived items are left out', () => {
  const rows = stoppedRows(
    [
      item(1, { title: 'ChatGPT · Plant sale', kind: 'import', origin: { provider: 'chatgpt' }, candidateCount: 2 },
        { projects: [{ id: P, name: 'Garden', isHome: true, filedByRule: false }], folders: [{ id: F, name: 'Plans', projectId: P, path: ['Garden', 'Plans'] }] }),
      item(2, { archivedAt: '2026-12-03T00:00:00.000Z' }),
      item(3, { kind: 'chat', title: 'What did we decide about the beds?' }, { projects: [{ id: P, name: 'Garden', isHome: false, filedByRule: false }] }),
      item(4, { kind: 'upload', origin: { platform: 'Slack' } }),
      item(5),
    ],
    3,
  );
  assert.deepEqual(rows, [
    {
      id: id(1), href: `/sources/${id(1)}/read`, title: 'Plant sale', place: 'Garden › Plans', at: '2026-12-01T10:00:00.000Z', atWords: 'brought in',
      origin: { label: 'ChatGPT', code: 'import' }, waiting: 2,
    },
    // A chat opens as the chat, where the next question is asked; its time is when it was started.
    {
      id: id(3), href: `/ask/${id(3)}`, title: 'What did we decide about the beds?', place: 'Garden', at: '2026-12-03T10:00:00.000Z', atWords: 'started',
      origin: { label: sourceKindTerms.chat.label, code: 'chat' }, waiting: 0,
    },
    // Filed nowhere: no place, and the page says so in words.
    {
      id: id(4), href: `/sources/${id(4)}/read`, title: 'Item 4', place: null, at: '2026-12-04T10:00:00.000Z', atWords: 'brought in',
      origin: { label: 'Slack', code: 'upload' }, waiting: 0,
    },
  ]);
  assert.deepEqual(stoppedRows([], 6), []);
});

test('no row leads with a kind, a state or an id: the title is the source\'s own, without its origin in front', () => {
  const kinds = Object.values(sourceKindTerms).map(t => t.label);
  const states = Object.values(reviewStateTerms).map(t => t.label);
  for (const row of stoppedRows([item(1, { title: 'Claude · Roof repair', origin: { provider: 'claude' } }), item(2, { kind: 'upload' })], 6)) {
    for (const word of [...kinds, ...states, 'ChatGPT', 'Claude']) assert.equal(row.title.startsWith(`${word} ·`), false, `${row.title} leads with ${word}`);
    assert.doesNotMatch(row.title, /[0-9a-f]{8}-[0-9a-f]{4}-/);
  }
});

test('the words for filed nowhere and for what waits are the glossary\'s', () => {
  assert.equal(UNFILED_WORDS, browseViewTerms.unfiled.label);
  assert.equal(waitingTag(1), '1 awaiting review');
  assert.equal(waitingTag(12), '12 awaiting review');
});

test('"Look in" offers the whole workspace and the files Ask POII may draw on: no chat, nothing archived, nothing marked never send', () => {
  assert.equal(LOOK_IN_ALL, 'All of my workspace');
  const files = lookInFiles(
    [
      item(1, { title: 'ChatGPT · Plant sale', origin: { provider: 'chatgpt' } }),
      item(2, { kind: 'chat' }),
      item(3, { aiAllowed: false }),
      item(4, { archivedAt: '2026-12-03T00:00:00.000Z' }),
      item(5),
      item(6),
    ],
    2,
  );
  assert.deepEqual(files, [{ value: id(1), label: 'Plant sale' }, { value: id(5), label: 'Item 5' }]);
  assert.deepEqual(lookInFiles([item(2, { kind: 'chat' })], 12), []);
});

test('"Since your last visit" counts what it read, says "+" at a limit, and is silent when nothing changed', () => {
  const none = { changed: 0, changedLimit: 100, broughtIn: 0, broughtInLimit: 50, checks: 0 };
  assert.equal(sinceCountWords(none), null);
  assert.equal(sinceCountWords({ ...none, changed: 1 }), '1 record changed.');
  assert.equal(sinceCountWords({ ...none, broughtIn: 1 }), '1 source was brought in.');
  assert.equal(sinceCountWords({ ...none, checks: 1 }), '1 decision is worth a check.');
  assert.equal(sinceCountWords({ ...none, changed: 3, broughtIn: 2 }), '3 records changed and 2 sources were brought in.');
  assert.equal(sinceCountWords({ changed: 100, changedLimit: 100, broughtIn: 50, broughtInLimit: 50, checks: 2 }),
    '100+ records changed, 50+ sources were brought in and 2 decisions are worth a check.');
});

test('what was brought in is named by kind: conversations and files', () => {
  assert.equal(broughtInWords(['import', 'import', 'chat'], 50), '3 conversations');
  assert.equal(broughtInWords(['upload'], 50), '1 file');
  assert.equal(broughtInWords(['paste', 'import', 'upload'], 50), '2 conversations and 1 file');
  assert.equal(broughtInWords(['paste'], 50), '1 conversation');
  assert.equal(broughtInWords(Array.from({ length: 50 }, () => 'upload' as const), 50), '50+ conversations and files');
});

test('the on-screen keyboard\'s height comes from the visual viewport, and only a keyboard counts', () => {
  const open = { layoutHeight: 812, height: 476, offsetTop: 0, scale: 1 };
  assert.equal(keyboardInset(open), 336);
  // No keyboard: the visual viewport is the window.
  assert.equal(keyboardInset({ ...open, height: 812 }), 0);
  // The page scrolled under the keyboard (iOS moves the visual viewport down): what is still covered at the foot.
  assert.equal(keyboardInset({ ...open, offsetTop: 100 }), 236);
  // A browser bar sliding in is not a keyboard.
  assert.equal(keyboardInset({ ...open, height: 812 - (KEYBOARD_MIN_PX - 1) }), 0);
  assert.equal(keyboardInset({ ...open, height: 812 - KEYBOARD_MIN_PX }), KEYBOARD_MIN_PX);
  // Pinch-zoomed: the visual viewport is smaller for another reason, so the box stays where it is.
  assert.equal(keyboardInset({ ...open, scale: 2 }), 0);
  // Never a negative or a broken figure.
  assert.equal(keyboardInset({ ...open, height: 900 }), 0);
  assert.equal(keyboardInset({ ...open, height: Number.NaN }), 0);
});
