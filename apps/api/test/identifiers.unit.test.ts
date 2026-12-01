// Recognition level 5 (ADR-0015 §6): what identifies a source. Pure.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanUrl, findDois, findIsbns, foldWords, identifiersOf, normaliseIsbn } from '../src/domain/identifiers.js';

test('links are cleaned down to what identifies the page', () => {
  const same = [
    'https://www.Example.org/papers/harbour/?utm_source=mail&id=7&fbclid=x#section-2',
    'http://example.org:80/papers/harbour?id=7',
    'https://example.org/papers/harbour/?id=7&utm_campaign=autumn',
  ].map(cleanUrl);
  assert.deepEqual(new Set(same).size, 1);
  assert.equal(same[0], 'example.org/papers/harbour?id=7');
  assert.equal(cleanUrl('https://example.org/a?b=2&a=1'), 'example.org/a?a=1&b=2', 'the rest of the query is sorted');
  assert.equal(cleanUrl('https://example.org/Case'), 'example.org/Case', 'the path keeps its case');
  assert.equal(cleanUrl('mailto:someone@example.org'), null);
  assert.equal(cleanUrl('not a link'), null);
});

test('DOIs are found, lowercased and trimmed of trailing punctuation', () => {
  assert.deepEqual(findDois('See doi:10.1000/XYZ.123. Also https://doi.org/10.5555/abc-def).'), ['10.1000/xyz.123', '10.5555/abc-def']);
  assert.deepEqual(findDois('version 10.1 of the plan'), []);
});

test('ISBNs count only with a valid check digit, and ISBN-10s become ISBN-13s', () => {
  assert.equal(normaliseIsbn('0-306-40615-2'), '9780306406157');
  assert.equal(normaliseIsbn('978-0-306-40615-7'), '9780306406157');
  assert.equal(normaliseIsbn('978-0-306-40615-8'), null);
  assert.equal(normaliseIsbn('0-306-40615-3'), null);
  assert.deepEqual(findIsbns('Printed book. ISBN-10: 0-306-40615-2 and ISBN 978-0-306-40615-7; ISBN 123'), ['9780306406157']);
  assert.deepEqual(findIsbns('order number 9780306406157'), [], 'only numbers named as ISBNs');
});

test('identifiers come from the origin, and from the start of a document but never from a conversation', () => {
  const text = `Harbour study\n\nDOI: 10.1000/harbour.2026\nISBN 0-306-40615-2\n`;
  const doc = identifiersOf({
    title: 'Harbour study', text, conversation: false,
    origin: { url: 'https://www.example.org/harbour?utm_medium=x', author: ['Ada Lovelace', 'Someone Else'], title: 'Harbour Study!' },
  });
  assert.deepEqual(doc.map(i => `${i.kind}=${i.value}`).sort(), [
    'doi=10.1000/harbour.2026', 'isbn=9780306406157', 'title_author=harbour study|ada lovelace', 'url=example.org/harbour',
  ]);
  const chat = identifiersOf({ title: 'Chat', text, conversation: true, origin: { provider: 'chatgpt' } });
  assert.deepEqual(chat, [], 'a DOI pasted into a chat mentions a paper; it is not that paper');
  const late = identifiersOf({ title: 'Long', text: `${'x'.repeat(4000)}\nDOI 10.1000/late`, conversation: false, origin: {} });
  assert.deepEqual(late, [], 'only the front matter is read');
  assert.equal(foldWords('Ünïcode — Café, Déjà vu'), 'unicode cafe deja vu');
});
