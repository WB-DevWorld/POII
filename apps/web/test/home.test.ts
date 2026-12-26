import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BrowseResponse } from '@poii/contracts';
import {
  broughtInWords, foldedHref, HOME_DESCRIPTION, HOME_PATH, LOOK_IN_ALL, lookInFiles, sinceCountWords, UNFILED_WORDS, waitingTag,
} from '../src/lib/home';
import { KEYBOARD_MIN_PX, keyboardInset } from '../src/lib/home-dock';
import { browseViewTerms } from '../src/lib/labels';
import { BACKUP_SAMPLE, PLANT_SALE_SAMPLE, sampleSpan } from '../src/lib/sample';
import { PLANT_SALE_CHAT, SATURDAY } from './first-use-sample';

// Home (ADR-0023 §4): the pure parts of the page that replaced Start. The page itself is tested in the browser
// (test/home.spec.ts).

type Item = BrowseResponse['items'][number];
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

test('the samples: the plant sale is the first-use chat but for its opening line, and each suggestion quotes its decision', () => {
  const words = (chat: string) => chat.split('\n').filter((_, line) => line !== 2).join('\n');
  assert.equal(words(PLANT_SALE_SAMPLE.content), words(PLANT_SALE_CHAT));
  // Not the same text, so a participant's own copy of the test's chat is never taken for the sample.
  assert.notEqual(PLANT_SALE_SAMPLE.content, PLANT_SALE_CHAT);
  // The Saturday date: the Sunday one, later in the chat, is then the person's next step.
  assert.equal(PLANT_SALE_SAMPLE.decision, SATURDAY);
  for (const sample of [PLANT_SALE_SAMPLE, BACKUP_SAMPLE]) {
    const { startChar, endChar } = sampleSpan(sample);
    assert.equal(sample.content.slice(startChar, endChar), sample.decision);
    assert.equal(sample.content.split(sample.decision).length, 2, 'said once');
    assert.match(sample.title, /^Sample: /);
  }
});
