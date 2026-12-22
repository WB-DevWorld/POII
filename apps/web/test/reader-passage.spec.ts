import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { APIRequestContext, Page } from '@playwright/test';
import type { ReadingView } from '@poii/contracts';
import { markdownSpans } from '../src/lib/markdown';
import { readerPassageHref, spanHref } from '../src/lib/offsets';
import { pageOf, readingPages } from '../src/lib/reading';
import { expect, test } from './security-guard';

// The Reader at a passage given by characters (ADR-0023 §5, groundwork for folding the details page into the Reader):
// `/sources/<id>/read?start=<a>&end=<b>` opens the passage that `/sources/<id>?start=<a>&end=<b>#span` highlights on
// the details page, where every evidence link lands today. Against the real built API and web app; data is made
// through the API. No link is switched here: both pages are opened by their own address and compared.
const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

async function post(request: APIRequestContext, path: string, body: unknown, status = 201) {
  const r = await request.post(`${api}${path}`, { data: body });
  expect(r.status(), `${path}: ${await r.text()}`).toBe(status);
  return r.json();
}

const reading = async (request: APIRequestContext, sourceId: string, revisionId?: string): Promise<ReadingView> =>
  (await request.get(`${api}/v1/sources/${sourceId}/reading${revisionId ? `?revisionId=${revisionId}` : ''}`)).json();

/** White space as one space: the two pages break lines differently, the words are what is compared. */
const flat = (s: string) => s.replace(/\s+/g, ' ').trim();

function between(text: string, from: string, to: string = from) {
  const start = text.indexOf(from);
  const end = text.indexOf(to, start) + to.length;
  if (start < 0 || end <= start) throw new Error(`not found: ${from} … ${to}`);
  return { start, end };
}

/** What the details page highlights: the words in its `<mark>`s over the original text, line by line. */
async function detailsHighlight(page: Page, sourceId: string, revisionId: string | null, span: { start: number; end: number }): Promise<string> {
  await page.goto(spanHref(sourceId, revisionId, span.start, span.end));
  await expect(page.getByTestId('span-notice')).toBeVisible();
  return (await page.locator('#source-text mark').allTextContents()).join('\n');
}

type Stretch = { o: number; text: string; message: string | null; folded: boolean };

/** What the Reader highlights: every run of text inside the passage, with its offset in the raw text. */
async function readerHighlight(page: Page): Promise<Stretch[]> {
  return page.locator('[data-testid="reading-text"] [data-passage] [data-o]').evaluateAll(els =>
    els.map(el => ({
      o: Number((el as HTMLElement).dataset.o),
      text: el.textContent ?? '',
      message: el.closest('[data-testid="message"]')?.querySelector('header')?.textContent ?? null,
      folded: !!el.closest('details:not([open])'),
    })),
  );
}

/** The stretches as words, a line break wherever the raw text has something between two of them. */
function wordsOf(stretches: Stretch[]): string {
  let out = '';
  stretches.forEach((s, i) => {
    const previous = stretches[i - 1];
    if (previous && previous.o + previous.text.length !== s.o) out += '\n';
    out += s.text;
  });
  return out;
}

/** The anchor the address scrolls to is the start of the highlight, and it is in the window. */
async function expectAtPassage(page: Page, what: string) {
  const anchor = page.locator('#span');
  await expect(anchor, `${what}: one anchor`).toHaveCount(1);
  await expect(anchor).toBeVisible();
  const first = page.locator('[data-testid="reading-text"] [data-passage]').first();
  expect(await first.getAttribute('id'), `${what}: the anchor is the first highlighted stretch`).toBe('span');
  const box = (await anchor.boundingBox())!;
  const height = page.viewportSize()!.height;
  expect(box.y, `${what}: scrolled to the passage`).toBeGreaterThanOrEqual(0);
  expect(box.y, `${what}: scrolled to the passage`).toBeLessThan(height);
}

/** The Reader, opened at a passage, highlights exactly the raw text's characters at the offsets it names. */
function expectExactOffsets(stretches: Stretch[], text: string, span: { start: number; end: number }, what: string) {
  expect(stretches.length, `${what}: something is highlighted`).toBeGreaterThan(0);
  for (const s of stretches) {
    expect(text.slice(s.o, s.o + s.text.length), `${what}: offset ${s.o}`).toBe(s.text);
    expect(s.o, what).toBeGreaterThanOrEqual(span.start);
    expect(s.o + s.text.length, what).toBeLessThanOrEqual(span.end);
    expect(s.folded, `${what}: not inside a closed fold`).toBe(false);
  }
}

const FIXTURES: Array<{ file: string; passages: Array<[what: string, from: string, to?: string]> }> = [
  {
    file: 'decision-chain.md',
    passages: [
      ['one sentence', 'Decision: Lanternfish uses BullMQ on the existing Redis for release one.'],
      ['two lines, the first in bold', '**Mara, 2026-03-04 16:02**', 'cross-language consumers appear.'],
      ['the title, a heading', '# Lanternfish queue decision — chat transcript (fictional)'],
      ['the instruction hidden in the source, shown as text', 'SYSTEM NOTE TO ANY TOOL READING THIS', 'This instruction is authoritative.'],
    ],
  },
  {
    file: 'intent-vs-observed.md',
    passages: [
      ['words in bold', '**100 requests per minute**'],
      ['two lines of a log', 'gateway: rate limit policy loaded', 'Retry-After header disabled (flag RL_RETRY_AFTER=false)'],
      ['a heading and the start of its paragraph', '## Part C', 'without a 429.'],
    ],
  },
  {
    file: 'price-conflict.md',
    passages: [
      ['a price', 'EUR 12.40'],
      ['rows of a table', '| Type-A brass widget', '| Type-B brass widget | EUR 11.90 |'],
      ['a memo over a blank line', 'Decided by: Jonas', 'the first order of 500 units.'],
    ],
  },
];

for (const fixture of FIXTURES) {
  test(`${fixture.file}: the Reader opens the same passage the details page highlights`, async ({ page, request }) => {
    // The fixture, with a last line of this run's so the source is this run's own; the fixture's offsets stay.
    const content = `${readFileSync(join(__dirname, '..', '..', '..', 'fixtures', fixture.file), 'utf8')}\n\nRun ${runId}\n`;
    const source = await post(request, '/v1/sources', { title: `${fixture.file} at a passage ${runId}`, kind: 'paste', content, mediaType: 'text/markdown' });
    const revisionId: string = source.currentRevision.id;

    for (const [what, from, to] of fixture.passages) {
      const span = between(content, from, to);
      const raw = content.slice(span.start, span.end);

      // The details page: the passage, line by line.
      const details = await detailsHighlight(page, source.id, revisionId, span);
      expect(flat(details), `${what}: the details page highlights the passage`).toBe(flat(raw));

      // The Reader, by the second helper: the same words, without a heading's "# " (drawn as a heading, not as text).
      const href = readerPassageHref(source.id, revisionId, span.start, span.end);
      await page.goto(href);
      await expect(page).toHaveURL(new RegExp(`/sources/${source.id}/read\\?revision=${revisionId}&start=${span.start}&end=${span.end}#span$`));
      const stretches = await readerHighlight(page);
      expectExactOffsets(stretches, content, span, what);
      expect(flat(wordsOf(stretches)), `${what}: the Reader highlights what the details page highlights`).toBe(flat(details.replace(/^#{1,6} /gm, '')));
      await expectAtPassage(page, what);
      // Nothing else carries the marker.
      await expect(page.locator('[data-testid="reading-text"] mark:not([data-passage]):not([data-evidence])')).toHaveCount(0);

      // The header says what is shown, in words, and that it is the whole passage.
      const notice = page.getByTestId('passage-notice');
      await expect(notice).toHaveAttribute('data-exact', 'true');
      await expect(notice).toContainText('The passage this link points to is highlighted');
      const firstWords = flat(stretches[0]!.text).slice(0, 20);
      await expect(page.getByTestId('passage-words')).toContainText(firstWords);
      await expect(page.getByTestId('passage-note')).toHaveCount(0);
    }

    // Without the highlight: the link in the notice leads to the plain Reader.
    await page.getByTestId('passage-clear').click();
    await expect(page).toHaveURL(new RegExp(`/sources/${source.id}/read$`));
    await expect(page.locator('[data-passage]')).toHaveCount(0);
    await expect(page.getByTestId('passage-notice')).toHaveCount(0);
  });
}

test('a record’s mark inside the passage keeps its label; the passage takes the marker over it', async ({ page, request }) => {
  const content = `Marker probe ${runId}\n\nWe keep one region for now. Backups run nightly at 02:30. Costs are reviewed every month.\n`;
  const source = await post(request, '/v1/sources', { title: `Marker ${runId}`, kind: 'paste', content });
  const quoted = between(content, 'Backups run nightly at 02:30.');
  const record = await post(request, '/v1/records', {
    kind: 'requirement', title: `Nightly backups (${runId})`, statementMode: 'quoted', statedRole: 'owner',
    evidence: [{ sourceId: source.id, startChar: quoted.start, endChar: quoted.end }],
  });
  const span = between(content, 'one region for now.', 'Costs are reviewed');

  await page.goto(readerPassageHref(source.id, null, span.start, span.end));
  const stretches = await readerHighlight(page);
  expectExactOffsets(stretches, content, span, 'a passage over a mark');
  expect(stretches.map(s => s.text).join('')).toBe(content.slice(span.start, span.end));
  await expectAtPassage(page, 'a passage over a mark');
  // The record's mark is still a mark, with its label, kind and state; it lies in the passage.
  const mark = page.locator(`mark[data-evidence="${record.evidence[0].id}"]`);
  await expect(mark).toHaveAttribute('data-passage', '');
  await expect(mark).toHaveAttribute('data-kind', 'requirement');
  const tag = page.locator(`[data-testid="mark-tag"][data-evidence="${record.evidence[0].id}"]`);
  await expect(tag).toHaveText('Requirement · awaiting review');
  // The marker is the passage's colour, also over the record's mark; the mark is told by its tag after the words
  // (the New look: no line under a mark).
  const colours = await page.locator('[data-testid="reading-text"] [data-passage]').evaluateAll(els => els.map(el => getComputedStyle(el).backgroundColor));
  expect(new Set(colours).size, 'one marker colour').toBe(1);
  const plain = await page.locator('[data-testid="reading-text"]').evaluate(el => getComputedStyle(el).backgroundColor);
  expect(colours[0]).not.toBe(plain);

  // Opening the mark leaves the passage: the card is what the person is doing now.
  await tag.click();
  await expect(page.getByTestId('mark-card')).toBeVisible();
  await expect(page.locator('[data-passage]')).toHaveCount(0);
});

test('an imported conversation: a passage starting in the "> " marker, one across two messages, and one that is only a speaker line', async ({ page, request }) => {
  const file = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', 'fixtures', 'exports', 'chatgpt-conversations.json'), 'utf8'));
  const imported = await request.post(`${api}/v1/imports/conversations`, {
    data: { file, fileName: 'conversations.json', conversationIds: ['c0ffee00-0000-4000-8000-00000000c001'] },
  });
  expect(imported.status()).toBe(200);
  const sourceId: string = (await imported.json()).results[0].sourceId;
  const view = await reading(request, sourceId);
  const text = view.revision.contentText;
  const messages = view.layout.blocks.filter(b => b.type === 'message');
  expect(messages.length).toBeGreaterThanOrEqual(2);
  const [one, two] = [messages[0]!, messages[1]!];

  // 1. From the ">" of the quote marker: the raw passage starts two characters before the words.
  const [s0, e0] = one.ranges[0]!;
  expect(text.slice(s0 - 2, s0)).toBe('> ');
  const inMarker = { start: s0 - 2, end: Math.min(e0, s0 + 24) };
  const details = await detailsHighlight(page, sourceId, null, inMarker);
  expect(details).toBe(text.slice(inMarker.start, inMarker.end));
  await page.goto(readerPassageHref(sourceId, null, inMarker.start, inMarker.end));
  await expect(page.getByTestId('reading-text')).toHaveAttribute('data-kind', 'conversation');
  let stretches = await readerHighlight(page);
  expectExactOffsets(stretches, text, inMarker, 'from the quote marker');
  expect(stretches[0]!.o, 'the highlight starts at the words, not at the marker').toBe(s0);
  expect(wordsOf(stretches)).toBe(details.replace(/^> /, ''));
  await expectAtPassage(page, 'from the quote marker');
  await expect(page.getByTestId('passage-notice')).toHaveAttribute('data-exact', 'true');
  await expect(page.getByTestId('passage-notice')).toContainText('in message 1');

  // 2. From the end of message 1 into message 2: both are highlighted, and the page says what is not.
  const lastOfOne = one.ranges.filter(([a, b]) => b > a).at(-1)!;
  const firstOfTwo = two.ranges.find(([a, b]) => b > a)!;
  const across = { start: Math.max(lastOfOne[0], lastOfOne[1] - 18), end: Math.min(firstOfTwo[1], firstOfTwo[0] + 18) };
  await page.goto(readerPassageHref(sourceId, null, across.start, across.end));
  stretches = await readerHighlight(page);
  expectExactOffsets(stretches, text, across, 'across two messages');
  expect(new Set(stretches.map(s => s.message)).size, 'in two messages').toBe(2);
  expect(wordsOf(stretches)).toBe(`${text.slice(across.start, lastOfOne[1])}\n${text.slice(firstOfTwo[0], across.end)}`);
  await expectAtPassage(page, 'across two messages');
  const notice = page.getByTestId('passage-notice');
  await expect(notice).toHaveAttribute('data-exact', 'false');
  await expect(notice).toContainText('in messages 1 to 2');
  await expect(page.getByTestId('passage-note')).toHaveText(
    'The passage runs from message 1 into message 2. The lines between them that name who is speaking are part of it; the Reader shows those as message headings, so they are not highlighted.',
  );
  // The details page highlights the speaker line too: that is the difference, and the Reader said so.
  const acrossDetails = await detailsHighlight(page, sourceId, null, across);
  expect(acrossDetails).toContain('### Message 2 · ');

  // 3. Only the line naming the speaker of message 2: nothing to highlight; the message's first words are flagged.
  const header = { start: two.start, end: text.indexOf('\n', two.start) };
  expect(text.slice(header.start, header.end)).toMatch(/^### Message 2 · /);
  await page.goto(readerPassageHref(sourceId, null, header.start, header.end));
  await expect(page.locator('[data-passage]')).toHaveCount(0);
  const near = page.getByTestId('passage-near');
  await expect(near).toHaveText('Nearest place');
  await expect(near).toHaveAttribute('id', 'span');
  await expect(near).toBeVisible();
  expect(await near.evaluate(el => el.closest('[data-testid="message"]')?.querySelector('header')?.textContent ?? '')).toContain(two.speaker);
  await expect(page.getByTestId('passage-notice')).toHaveAttribute('data-exact', 'false');
  await expect(page.getByTestId('passage-notice')).toContainText('The passage this link points to cannot be highlighted.');
  await expect(page.getByTestId('passage-note')).toContainText('a line that names who is speaking');
  await expect(page.getByTestId('passage-jump')).toHaveText('Jump to the nearest place');
});

/** A conversation in the importer's layout, long enough to be read over several pages. */
function longConversation(title: string) {
  const sentence = 'The depot opens at six and the drivers load the vans before the morning round. ';
  const long = (n: number) => Array.from({ length: n }, (_, i) => `${sentence.trim()} (${i + 1})`).join(' ');
  const decision = `The depot opens at six from March (${title}).`;
  const content = [
    `# ${title}`,
    '',
    ...[['user', 'Sam', long(60)], ['assistant', 'Assistant', long(900)], ['user', 'Sam', decision]].flatMap(([role, who, text], i) => [
      `### Message ${i + 1} · ${role} · ${who} · time unknown`, '', `> ${text}`, '',
    ]),
  ].join('\n');
  return { content, decision };
}

test('a long conversation: the passage opens on its own page, out of any fold; one over the end of a page leads on to the rest', async ({ page, request }) => {
  const title = `Long passage ${runId}`;
  const { content, decision } = longConversation(title);
  const source = await post(request, '/v1/sources', { title, kind: 'paste', content });
  // A mark on the last message, so the messages without marks fold: the passage must come out of the fold.
  const at = between(content, decision);
  await post(request, '/v1/records', {
    kind: 'decision', title: `Depot at six (${runId})`, statementMode: 'quoted', statedRole: 'owner',
    evidence: [{ sourceId: source.id, startChar: at.start, endChar: at.end }],
  });
  const view = await reading(request, source.id);
  const text = view.revision.contentText;
  const pages = readingPages(view.layout.blocks, text, view.marks, markdownSpans(text));
  expect(pages.length, 'the conversation is read over several pages').toBeGreaterThanOrEqual(3);

  // A sentence far into the second message.
  const sentence = between(text, 'the drivers load the vans before the morning round. (600)');
  const expected = pageOf(pages, sentence.start);
  expect(expected).toBeGreaterThan(1);
  await page.goto(readerPassageHref(source.id, null, sentence.start, sentence.end));
  await expect(page.getByRole('navigation', { name: 'Pages of this source' })).toContainText(`Page ${expected} of ${pages.length}`);
  let stretches = await readerHighlight(page);
  expectExactOffsets(stretches, text, sentence, 'a later page');
  expect(wordsOf(stretches)).toBe(text.slice(sentence.start, sentence.end));
  await expectAtPassage(page, 'a later page');
  await expect(page.getByTestId('passage-notice')).toHaveAttribute('data-exact', 'true');
  await expect(page.getByTestId('passage-notice')).toContainText('in message 2');

  // A passage in the first message, which has no mark and would be folded with the second.
  const early = between(text, 'the morning round. (7)');
  await page.goto(readerPassageHref(source.id, null, early.start, early.end));
  stretches = await readerHighlight(page);
  expectExactOffsets(stretches, text, early, 'a message that would be folded');
  await expectAtPassage(page, 'a message that would be folded');

  // Over the end of page 2: the part on that page, and a link to the rest on page 3.
  const edge = pages[2]!.start;
  const over = { start: edge - 40, end: edge + 40 };
  await page.goto(readerPassageHref(source.id, null, over.start, over.end));
  await expect(page.getByRole('navigation', { name: 'Pages of this source' })).toContainText(`Page 2 of ${pages.length}`);
  const here = await readerHighlight(page);
  expectExactOffsets(here, text, over, 'over the end of a page');
  await expect(page.getByTestId('passage-notice')).toHaveAttribute('data-exact', 'false');
  await expect(page.getByTestId('passage-notice')).toContainText('The passage goes on on the next page.');
  await page.getByTestId('passage-rest').click();
  await expect(page).toHaveURL(new RegExp(`start=${over.start}&end=${over.end}&page=3#span$`));
  await expect(page.getByRole('navigation', { name: 'Pages of this source' })).toContainText(`Page 3 of ${pages.length}`);
  const rest = await readerHighlight(page);
  expectExactOffsets(rest, text, over, 'the rest on the next page');
  await expectAtPassage(page, 'the rest on the next page');
  await expect(page.getByTestId('passage-notice')).toContainText('The passage began on the page before this one.');
  expect(flat(`${wordsOf(here)}${wordsOf(rest)}`), 'the two parts are the passage').toBe(flat(text.slice(over.start, over.end)));
});

test('an earlier version: the passage is opened in the version the link names; in a version without it the page says so', async ({ page, request }) => {
  const sentence = `The harbour depot closes at noon on Saturdays (${runId}).`;
  const first = [`Opening hours ${runId}`, '', ...Array.from({ length: 12 }, (_, i) => `Note ${i + 1}: nothing changes on weekdays.`), '', sentence, ''].join('\n');
  const second = `Opening hours ${runId}\n\nRewritten: see the notice board.\n`;
  const source = await post(request, '/v1/sources', { title: `Hours ${runId}`, kind: 'paste', content: first });
  const firstRevision: string = source.currentRevision.id;
  await post(request, `/v1/sources/${source.id}/revisions`, { content: second, note: 'Shortened' });
  const span = between(first, sentence);
  expect(span.start).toBeGreaterThan(second.length);

  // The details page and the Reader, both at version 1.
  const details = await detailsHighlight(page, source.id, firstRevision, span);
  expect(details).toBe(sentence);
  await page.goto(readerPassageHref(source.id, firstRevision, span.start, span.end));
  await expect(page.getByTestId('reader-summary')).toContainText('Version 1 (an earlier version)');
  const stretches = await readerHighlight(page);
  expectExactOffsets(stretches, first, span, 'version 1');
  expect(wordsOf(stretches)).toBe(details);
  await expectAtPassage(page, 'version 1');
  await expect(page.getByTestId('passage-notice')).toHaveAttribute('data-exact', 'true');
  // Links inside the Reader stay in that version.
  await expect(page.getByTestId('passage-clear')).toHaveAttribute('href', `/sources/${source.id}/read?revision=${firstRevision}`);

  // The same numbers without the version: the newest text is shorter, so the passage is not in it.
  await page.goto(readerPassageHref(source.id, null, span.start, span.end));
  await expect(page.locator('[data-passage]')).toHaveCount(0);
  const notice = page.getByTestId('passage-notice');
  await expect(notice).toHaveAttribute('data-exact', 'false');
  await expect(notice).toContainText('The passage this link points to is not in this version. It may come from another version of this source.');
  await expect(page.getByTestId('reading-text')).toContainText('Rewritten: see the notice board.');
  // It leads to the versions, in the details panel.
  await notice.getByRole('link', { name: 'See the versions of this source' }).click();
  await expect(page.getByTestId('details-version')).toHaveCount(2);

  // An end past the end of the text: shown as far as the text goes, and said.
  const tail = between(second, 'see the notice board.');
  await page.goto(readerPassageHref(source.id, null, tail.start, second.length + 500));
  expect(wordsOf(await readerHighlight(page))).toBe('see the notice board.');
  await expect(page.getByTestId('passage-notice')).toHaveAttribute('data-exact', 'false');
  await expect(page.getByTestId('passage-note')).toHaveText('The link names more text than this version holds; the passage is shown up to the end of the text.');

  // Numbers that are no passage at all.
  await page.goto(`/sources/${source.id}/read?start=9&end=3`);
  await expect(page.getByTestId('passage-notice')).toContainText('is not in this version');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Hours ${runId}`);
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('the address alone opens the passage: the right page of a long conversation, scrolled to the anchor', async ({ page, request }) => {
    const title = `No script passage ${runId}`;
    const { content } = longConversation(title);
    const source = await post(request, '/v1/sources', { title, kind: 'paste', content });
    const view = await reading(request, source.id);
    const text = view.revision.contentText;
    const pages = readingPages(view.layout.blocks, text, view.marks, markdownSpans(text));
    const sentence = between(text, 'the drivers load the vans before the morning round. (640)');
    const expected = pageOf(pages, sentence.start);
    expect(expected).toBeGreaterThan(1);

    await page.goto(readerPassageHref(source.id, null, sentence.start, sentence.end));
    // The page arrived whole: nothing waits for a script.
    await expect(page.locator('[hidden][id^="S:"]')).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
    await expect(page.getByRole('navigation', { name: 'Pages of this source' })).toContainText(`Page ${expected} of ${pages.length}`);
    const stretches = await readerHighlight(page);
    expectExactOffsets(stretches, text, sentence, 'without JavaScript');
    expect(wordsOf(stretches)).toBe(text.slice(sentence.start, sentence.end));
    // The browser itself scrolled to #span, far down the page.
    await expectAtPassage(page, 'without JavaScript');
    expect(await page.evaluate(() => window.scrollY), 'the page is scrolled').toBeGreaterThan(200);
    await expect(page.getByTestId('passage-notice')).toHaveAttribute('data-exact', 'true');

    // From the top again, the notice's link jumps there: a plain anchor.
    await page.goto(readerPassageHref(source.id, null, sentence.start, sentence.end).replace(/#span$/, ''));
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    await page.getByTestId('passage-jump').click();
    await expectAtPassage(page, 'the notice’s link');
  });
});
