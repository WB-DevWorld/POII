import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BrowseResponse, FolderView, Place, SourceFiling } from '@poii/contracts';
import {
  browseWord, groupHits, hitHref, hitLine, hitOpens, jumpRows, nameHolds, nameParts, nameWords, queryOf, quoteFrom, rowPlace, rowQuote, rowSource,
  shortQuote, snippetBeyondTitle, summaryLine, titleParts, unique, withoutQuoteMarks, JUMP_EACH, QUERY_MAX, ROW_QUOTE_CHARS, type Hit,
} from '../src/app/search/logic';
import { headlineParts } from '../src/lib/format';

// The search results page (ADR-0023 §5 and §6): what it works out from the API's answer, without a browser.

const S = '11111111-1111-7111-8111-111111111111';
const R = '22222222-2222-7222-8222-222222222222';
const REV = '33333333-3333-7333-8333-333333333333';
const E = '44444444-4444-7444-8444-444444444444';

const passage = (over: Partial<Hit> = {}): Hit => ({
  type: 'source', id: S, title: 'Delivery planning', headline: 'the weekly <b>delivery</b> stays', rank: 0.2,
  span: { revisionId: REV, startChar: 40, endChar: 48, startLine: 3 }, reviewState: null, kind: null,
  passage: { revisionId: REV, ordinal: 1, startChar: 30, endChar: 90, startLine: 3 }, matchingPassages: 2, ...over,
});
const record = (over: Partial<Hit> = {}): Hit => ({
  type: 'record', id: R, title: 'Weekly delivery on Tuesdays', headline: 'Weekly <b>delivery</b> on Tuesdays', rank: 0.1,
  span: null, reviewState: 'confirmed', kind: 'decision', passage: null, matchingPassages: null, ...over,
});

test('the words to search for are trimmed and cut to what the API takes; nothing typed is nothing searched', () => {
  assert.equal(queryOf(undefined), '');
  assert.equal(queryOf('   '), '');
  assert.equal(queryOf('  kiln  '), 'kiln');
  assert.equal(queryOf('x'.repeat(QUERY_MAX + 20)).length, QUERY_MAX);
});

test('a passage opens at the first word found, else at the whole passage, else at its source; a record opens its page', () => {
  assert.equal(hitHref(passage()), `/sources/${S}/read?revision=${REV}&start=40&end=48#span`);
  // The match was another form of the word: no word is found literally, so the whole passage is the place.
  assert.equal(hitHref(passage({ span: null })), `/sources/${S}/read?revision=${REV}&start=30&end=90#span`);
  // An API older than passage search.
  assert.equal(hitHref(passage({ span: null, passage: undefined })), `/sources/${S}/read`);
  assert.equal(hitHref(passage({ span: null, passage: null })), `/sources/${S}/read`);
  assert.equal(hitHref(record()), `/records/${R}`);
  assert.equal(hitLine(passage()), 3);
  assert.equal(hitLine(passage({ span: null, passage: { revisionId: REV, ordinal: 0, startChar: 0, endChar: 9, startLine: 7 } })), 7);
  assert.equal(hitLine(record()), null);
});

test('a passage of a text source opens at its line, exactly as before; one of a file names its place in the Reader\'s words', () => {
  // A text source: the API sends no place, and the row reads as it always did.
  assert.equal(hitOpens(passage()), 'at line 3');
  assert.equal(hitOpens(passage({ span: null, passage: { revisionId: REV, ordinal: 0, startChar: 0, endChar: 9, startLine: 7 } })), 'at line 7');
  assert.equal(hitOpens(passage({ span: null, passage: null })), null);
  assert.equal(hitOpens(record()), null);
  // ADR-0025 §3: a file names where the word found lies, never a line of the text POII read from it.
  const inFile = (spanPlace: Place | undefined, passagePlace: Place | undefined) => passage({
    span: { revisionId: REV, startChar: 40, endChar: 48, startLine: 3, ...(spanPlace ? { place: spanPlace } : {}) },
    passage: { revisionId: REV, ordinal: 1, startChar: 30, endChar: 90, startLine: 3, ...(passagePlace ? { place: passagePlace } : {}) },
  });
  assert.equal(hitOpens(inFile({ kind: 'page', from: 4, to: 4 }, { kind: 'page', from: 4, to: 5 })), 'on page 4');
  assert.equal(hitOpens(inFile({ kind: 'sheet', sheet: 'Prices', range: 'C3' }, { kind: 'sheet', sheet: 'Prices', range: 'B1:D9' })), 'on sheet Prices, C3');
  assert.equal(hitOpens(inFile({ kind: 'slide', from: 7, to: 7, notes: true }, undefined)), 'on slide 7, notes');
  assert.equal(hitOpens(inFile({ kind: 'paragraph', from: 12, to: 12, heading: 'Pricing' }, undefined)), "on paragraph 12, under 'Pricing'");
  // The match was another form of the word: the whole passage is where it opens, and names its place.
  assert.equal(hitOpens(passage({ span: null, passage: { revisionId: REV, ordinal: 1, startChar: 30, endChar: 90, startLine: 3, place: { kind: 'page', from: 4, to: 5 } } })), 'on pages 4 to 5');
  assert.equal(hitOpens(inFile(undefined, { kind: 'page', from: 2, to: 2 })), 'on page 2');
});

test('results are grouped into what was said and records, each in the order the API gave', () => {
  const second = passage({ id: E, title: 'Later' });
  const { said, records } = groupHits([record(), passage(), second]);
  assert.deepEqual(said.map(h => h.id), [S, E]);
  assert.deepEqual(records.map(h => h.id), [R]);
  assert.deepEqual(groupHits([]), { said: [], records: [] });
});

test('the summary counts both groups in plain words, and never gives a total it does not know', () => {
  assert.equal(summaryLine('kiln', 1, 0), '1 result for “kiln”: 1 passage.');
  assert.equal(summaryLine('kiln', 2, 1), '3 results for “kiln”: 2 passages and 1 record.');
  assert.equal(summaryLine('kiln', 0, 4), '4 results for “kiln”: 4 records.');
  assert.equal(summaryLine('kiln', 30, 20), 'The 50 best results for “kiln”: 30 passages and 20 records. There may be more; add a word to narrow the search.');
  // Only names were found, under "Jump to".
  assert.equal(summaryLine('kiln', 0, 0), 'No passage or record holds “kiln”, but the names below do.');
});

test('the words the search marked are marked in a record’s title as whole words, in any case, and nothing else is', () => {
  const marked = headlineParts('Weekly <b>delivery</b> on Tuesdays. The <b>Delivery</b> note');
  assert.deepEqual(titleParts('Delivery: weekly delivery, not deliveryman', marked), [
    { text: 'Delivery', hit: true },
    { text: ': weekly ', hit: false },
    { text: 'delivery', hit: true },
    { text: ', not deliveryman', hit: false },
  ]);
  // A title the search words are not in, and a snippet with nothing marked, stay as they are.
  assert.deepEqual(titleParts('The kiln is fired on Fridays', marked), [{ text: 'The kiln is fired on Fridays', hit: false }]);
  assert.deepEqual(titleParts('Weekly delivery', headlineParts('Weekly delivery')), [{ text: 'Weekly delivery', hit: false }]);
  // Characters a pattern would read as its own are matched as they are written, and the text is never lost.
  const odd = titleParts('Is c++ (the old one) kept?', headlineParts('<b>c++</b> and <b>(the</b>'));
  assert.equal(odd.map(p => p.text).join(''), 'Is c++ (the old one) kept?');
  assert.deepEqual(odd.filter(p => p.hit).map(p => p.text), ['c++', '(the']);
});

test('a record’s snippet is shown only for what it says beyond the title, which is taken off its front', () => {
  const title = 'Weekly delivery on Tuesdays';
  assert.deepEqual(snippetBeyondTitle(title, headlineParts('Weekly <b>delivery</b> on Tuesdays')), []);
  assert.deepEqual(snippetBeyondTitle(title, headlineParts('Weekly  <b>delivery</b> on Tuesdays ')), []);
  assert.deepEqual(snippetBeyondTitle(title, headlineParts('')), []);
  assert.deepEqual(snippetBeyondTitle(title, headlineParts('Weekly <b>delivery</b> on Tuesdays The depot agreed to the <b>delivery</b> day')), [
    { text: 'The depot agreed to the ', hit: false },
    { text: 'delivery', hit: true },
    { text: ' day', hit: false },
  ]);
  // A snippet from further on in the text, or one the title is not the start of, is shown as it is.
  const later = headlineParts('agreed to the <b>delivery</b> day');
  assert.deepEqual(snippetBeyondTitle(title, later), later);
  const other = headlineParts('Weekly <b>delivery</b> on Tuesday mornings');
  assert.deepEqual(snippetBeyondTitle(title, other), other);
});

test('a quote for a row is on one line and cut at a word, with an ellipsis only when something was left out', () => {
  assert.equal(shortQuote('  We keep\n the weekly   delivery. '), 'We keep the weekly delivery.');
  const long = shortQuote(`${'word '.repeat(80)}end`);
  assert.ok(long.length <= ROW_QUOTE_CHARS + 1);
  assert.ok(long.endsWith('word…'));
  assert.equal(shortQuote('x'.repeat(300)).length, ROW_QUOTE_CHARS + 1);
});

const evidence = (over: Record<string, unknown> = {}) => ({
  id: E, sourceId: S, sourceTitle: 'Delivery planning', revisionId: REV, available: true, role: 'supporting' as const,
  locator: { revisionId: REV, excerpt: 'We keep the weekly delivery on Tuesdays.' } as never,
  ...over,
});

test('a record’s row quotes its main evidence, with the way back to where it was said in the reading view', () => {
  const main = evidence({ id: R, role: 'primary', locator: { revisionId: REV, excerpt: 'The main words.' } });
  assert.deepEqual(rowQuote([evidence(), main]), {
    text: 'The main words.', sourceTitle: 'Delivery planning', sourceId: S, href: `/sources/${S}/read?revision=${REV}&mark=${R}#mark-${R}`,
  });
  // No evidence marked as the main one: the first it has. The revision comes from the locator when the evidence names none.
  assert.equal(rowQuote([evidence({ revisionId: null })])?.href, `/sources/${S}/read?revision=${REV}&mark=${E}#mark-${E}`);
  // A deleted source's words are shown nowhere: the row says where it was said is gone, and links nowhere.
  assert.deepEqual(rowQuote([evidence({ available: false, sourceId: null })]), { text: null, sourceTitle: 'Delivery planning', sourceId: null, href: null });
  assert.equal(rowQuote([]), null);
  assert.equal(rowQuote(null), null);
  // A text source: where it is from is its title alone, exactly as before.
  assert.equal(quoteFrom(rowQuote([main])!), 'In “Delivery planning”');
  assert.equal(quoteFrom(rowQuote([evidence({ available: false, sourceId: null })])!), 'In “Delivery planning”');
  assert.equal(quoteFrom({ sourceTitle: null }), '');
});

test('ADR-0025 §3: a record’s row names where in a file its quote is, in the Reader’s words; a deleted file’s evidence keeps it', () => {
  const inFile = (place: Place, over: Record<string, unknown> = {}) =>
    rowQuote([evidence({ role: 'primary', sourceTitle: 'Harbour report', locator: { revisionId: REV, excerpt: 'The quillon order is signed.', place }, ...over })])!;
  const page = inFile({ kind: 'page', from: 4, to: 4 });
  assert.deepEqual(page, {
    text: 'The quillon order is signed.', sourceTitle: 'Harbour report', sourceId: S, href: `/sources/${S}/read?revision=${REV}&mark=${E}#mark-${E}`,
    place: { kind: 'page', from: 4, to: 4 },
  });
  assert.equal(quoteFrom(page), 'In “Harbour report”, page 4');
  assert.equal(quoteFrom(inFile({ kind: 'page', from: 4, to: 5 })), 'In “Harbour report”, pages 4 to 5');
  assert.equal(quoteFrom(inFile({ kind: 'sheet', sheet: 'Prices', range: 'B2:D9' })), 'In “Harbour report”, sheet Prices, B2:D9');
  assert.equal(quoteFrom(inFile({ kind: 'slide', from: 7, to: 7, notes: true })), 'In “Harbour report”, slide 7, notes');
  assert.equal(quoteFrom(inFile({ kind: 'paragraph', from: 12, to: 12, heading: 'Pricing' })), "In “Harbour report”, paragraph 12, under 'Pricing'");
  const gone = inFile({ kind: 'page', from: 4, to: 4 }, { available: false, sourceId: null });
  assert.equal(gone.href, null);
  assert.equal(quoteFrom(gone), 'In “Harbour report”, page 4');
});

test('a row names the home project of a source and its folder there, or says nothing when it is filed nowhere', () => {
  const filing: SourceFiling = {
    sourceId: S,
    projects: [{ id: 'p-other', name: 'Other', isHome: false, filedByRule: false }, { id: 'p-home', name: 'Deliveries', isHome: true, filedByRule: false }],
    folders: [{ id: 'f-1', name: 'Planning', projectId: 'p-home', path: ['Deliveries', 'Planning'] }],
  };
  assert.deepEqual(rowPlace(filing), { name: 'Deliveries › Planning', href: '/files?project=p-home&folder=f-1' });
  assert.deepEqual(rowPlace({ ...filing, folders: [] }), { name: 'Deliveries', href: '/files?project=p-home' });
  assert.equal(rowPlace({ sourceId: S, projects: [], folders: [] }), null);
});

test('unique keeps each value once, in the order first seen', () => {
  assert.deepEqual(unique(['b', 'a', 'b', 'c', 'a']), ['b', 'a', 'c']);
});

test('a passage row gives the day of its source’s newest version and whether it is never sent to AI', () => {
  assert.deepEqual(rowSource({ aiAllowed: false, createdAt: '2026-03-01T10:00:00Z', revisionCreatedAt: '2026-03-12T10:00:00Z' }), {
    day: '12 Mar 2026', dayIso: '2026-03-12T10:00:00Z', aiAllowed: false,
  });
  assert.equal(rowSource({ aiAllowed: true, createdAt: '2026-03-01T10:00:00Z', revisionCreatedAt: null }).dayIso, '2026-03-01T10:00:00Z', 'no revision: the day the source came in');
  assert.equal(rowSource({ aiAllowed: true, createdAt: '2026-03-01T10:00:00Z', revisionCreatedAt: '2026-03-01T10:00:00Z' }).aiAllowed, true);
});

test('"Jump to" reads the words a name must hold from the query: a phrase’s words each, a minus word left out, no single letters', () => {
  assert.deepEqual(nameWords('Kiln  "Evening classes" -old a'), { words: ['kiln', 'evening', 'classes'], without: ['old'] });
  assert.deepEqual(nameWords('“price list”'), { words: ['price', 'list'], without: [] });
  assert.deepEqual(nameWords('- a -'), { words: [], without: [] });
  assert.equal(nameHolds('Evening classes 2026', nameWords('classes evening')), true);
  assert.equal(nameHolds('Evening classes, old', nameWords('classes -old')), false);
  assert.equal(nameHolds('Evening', nameWords('evening classes')), false);
  assert.equal(nameHolds('Anything', nameWords('-old')), false);
  assert.deepEqual(nameParts('Kiln Street Studio', ['street', 'kiln']), [
    { text: 'Kiln', hit: true }, { text: ' ', hit: false }, { text: 'Street', hit: true }, { text: ' Studio', hit: false },
  ]);
  assert.deepEqual(nameParts('Prices (2026)', ['(2026)']), [{ text: 'Prices ', hit: false }, { text: '(2026)', hit: true }]);
  // The browse API takes one title filter of at most 200 characters: the longest word, the rest checked by the page.
  assert.equal(browseWord(['kiln', 'evening']), 'evening');
  assert.equal(browseWord(['x'.repeat(300)])!.length, 200);
  assert.equal(browseWord([]), null);
});

test('"Jump to" lists projects, folders, then files and chats whose names hold the words, the first four of each', () => {
  const P1 = '55555555-5555-7555-8555-555555555555';
  const P2 = '66666666-6666-7666-8666-666666666666';
  const projects = [
    { id: P1, name: 'Kiln Street Studio', archivedAt: null },
    { id: P2, name: 'Old kiln', archivedAt: '2026-01-01T00:00:00Z' },
    { id: E, name: 'Shop', archivedAt: null },
  ];
  const folder = (id: string, name: string, parentFolderId: string | null = null): FolderView => ({ id, projectId: P1, parentFolderId, name, sourceCount: 0, createdAt: '2026-01-01T00:00:00Z' });
  const folders = new Map([[P1, [folder('f-1', 'Plans'), folder('f-2', 'Kiln repairs', 'f-1')]]]);
  const source = (id: string, title: string, kind: 'paste' | 'chat' | 'import', filing: Partial<SourceFiling> = {}): BrowseResponse['items'][number] => ({
    source: { id, title, kind, createdAt: '2026-03-12T10:00:00Z' } as BrowseResponse['items'][number]['source'],
    filing: { sourceId: id, projects: [], folders: [], ...filing },
  });
  const items = [
    source('s-1', 'Kiln notes', 'paste', { projects: [{ id: P1, name: 'Kiln Street Studio', isHome: true, filedByRule: false }] }),
    source('s-2', 'Talking about the kiln', 'chat'),
    source('s-3', 'Kiln export', 'import'),
    source('s-4', 'Notes', 'paste'),
  ];
  const rows = jumpRows('kiln', projects, folders, items);
  assert.deepEqual(rows.map(r => [r.kind, r.name, r.what, r.href]), [
    ['project', 'Kiln Street Studio', 'Project', `/projects/${P1}`],
    ['project', 'Old kiln', 'Project, archived', `/projects/${P2}`],
    ['folder', 'Kiln repairs', 'Folder in Kiln Street Studio › Plans', `/files?project=${P1}&folder=f-2`],
    ['file', 'Kiln notes', 'File · Kiln Street Studio · 12 Mar 2026', '/sources/s-1/read'],
    ['chat', 'Talking about the kiln', 'Chat · Not filed in a project · 12 Mar 2026', '/ask/s-2'],
    ['chat', 'Kiln export', 'Chat · Not filed in a project · 12 Mar 2026', '/sources/s-3/read'],
  ]);
  const many = Array.from({ length: 6 }, (_, i) => source(`m-${i}`, `Kiln ${i}`, 'paste'));
  assert.equal(jumpRows('kiln', [], new Map(), many).length, JUMP_EACH);
  assert.deepEqual(jumpRows('-kiln', projects, folders, items), []);
  assert.deepEqual(jumpRows('studio -street', projects, folders, items), []);
});

test('a passage snippet loses the quote marks at the start of its lines, and nothing else', () => {
  assert.equal(withoutQuoteMarks('why each <b>price</b> was chosen.\n&gt;\n&gt; When someone opens it'), 'why each <b>price</b> was chosen.\n\nWhen someone opens it');
  assert.equal(withoutQuoteMarks('&gt; &gt; the <b>price</b>'), 'the <b>price</b>');
  assert.equal(withoutQuoteMarks('a &gt; b, and <b>price</b> &gt; 4'), 'a &gt; b, and <b>price</b> &gt; 4');
});
