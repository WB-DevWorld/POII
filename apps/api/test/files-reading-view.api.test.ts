// ADR-0025 §4 and §11 PR 5: the reading view of a file that is not text carries its map, so the Reader shows the text
// layer part by part and says which parts held no text. Through the real HTTP API on a fresh, migrated database, with
// the real job and the real reading child; every file is invented by test/file-reading/pdf-fixtures.ts.
// A file's layout is made from its map, so its text is never read as Markdown or as a conversation: in the reading
// view, in its passages (and again when they are rebuilt), in a share link and in a span pinned for Ask POII. A text or
// Markdown source keeps its headings.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { AI_CONTEXT_HEADER, CreatedShareLinkResponse, ReadingPageView, ReadingView, SharedItem, type ReadingLayout } from '@poii/contracts';
import { asc, eq } from 'drizzle-orm';
import { source, sourceIdentifier, sourcePassage, sourceRevision } from '../src/db/schema/index.js';
import { pinnedPassage } from '../src/modules/chats/retrieval.js';
import { backfillPassages } from '../src/modules/sources/passages.js';
import { makePdf, READABLE, NOT_READ } from './file-reading/pdf-fixtures.js';
import { bringIn, type Install } from './files-helpers.js';
import { client, createFreshDatabase, skipIntegration, startApi, type TestApi } from './helpers.js';

describe('the reading view of a file (integration, fresh database)', { skip: skipIntegration }, () => {
  let one: Install;
  let api: TestApi;
  let drop: () => Promise<void>;
  before(async () => {
    const fresh = await createFreshDatabase();
    drop = fresh.drop;
    api = await startApi(fresh.url, { POII_UPLOAD_CHUNK_BYTES: String(64 * 1024) });
    one = { api, c: client(api.base) };
  });
  after(async () => {
    await api?.close();
    await drop?.();
  });

  const reading = async (id: string, query = '') => {
    const r = await one.c.get(`/v1/sources/${id}/reading${query}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return ReadingView.parse(r.body);
  };

  test('a PDF read in part: every page in order, the two picture pages empty where they sit', async () => {
    const { result } = await bringIn(one, 'ten.pdf', READABLE['two-picture-pages-of-ten']!());
    const view = await reading(result!.sourceId);
    assert.ok(view.parts, 'a file carries its map');
    assert.deepEqual(view.parts.map(p => [p.kind, p.number, p.state]), Array.from({ length: 10 }, (_, i) => ['page', i + 1, i === 2 || i === 6 ? 'no_text' : 'read']));
    const text = view.revision.contentText;
    for (const p of view.parts) {
      assert.deepEqual([p.name, p.level, p.hidden, p.lineRuns], [null, null, false, null]);
      if (p.state === 'no_text') assert.equal(p.startChar, p.endChar, `page ${p.number} has an empty range`);
      else assert.match(text.slice(p.startChar, p.endChar), new RegExp(`^Invented page ${p.number}, line 1:`));
    }
    // In order, and not overlapping.
    for (let i = 1; i < view.parts.length; i++) assert.ok(view.parts[i]!.startChar >= view.parts[i - 1]!.endChar);
    // The same map for the revision asked for by its id.
    assert.deepEqual((await reading(result!.sourceId, `?revisionId=${view.revision.id}`)).parts, view.parts);
    assert.deepEqual([view.revision.reading?.state, view.revision.reading?.reason], ['read_in_part', null]);
  });

  test('one page at a time (ADR-0025 §9): a long PDF\'s page is a small part of the whole, the same text at the same offsets', async () => {
    const pages = Array.from({ length: 120 }, (_, n) => ({ lines: Array.from({ length: 40 }, (_, k) => `Invented page ${n + 1}, line ${k + 1}: the ferry leaves at noon.`) }));
    const { result } = await bringIn(one, 'long.pdf', makePdf({ pages }), { aiAllowed: true });
    const whole = await reading(result!.sourceId);
    const text = whole.revision.contentText;
    const page = async (query = '', headers: Record<string, string> = {}) => {
      const r = await one.c.get(`/v1/sources/${result!.sourceId}/reading/page${query}`, headers);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      return { view: ReadingPageView.parse(r.body), bytes: Buffer.byteLength(JSON.stringify(r.body)) };
    };
    const at = text.indexOf('Invented page 77, line 4');
    const { view, bytes } = await page(`?start=${at}&end=${at + 24}`);
    assert.ok(bytes < 100_000 && Buffer.byteLength(JSON.stringify(whole)) > 3 * bytes, `${bytes} bytes a page`);
    assert.deepEqual([view.length, view.kind, view.file?.main, view.source.id], [text.length, 'document', 'page', result!.sourceId]);
    assert.ok(!('contentText' in view.revision) && view.revision.isCurrent);
    assert.equal(view.text.text, text.slice(view.text.start, view.text.start + view.text.text.length));
    assert.deepEqual(view.passage?.placed?.place, { kind: 'page', from: 77, to: 77 });
    assert.match(view.file!.words!, /^Pages \d+ to \d+ of 120$/);
    // The version by its id, and a page past the end: the last one.
    const last = (await page(`?revisionId=${view.revision.id}&page=5000`)).view;
    assert.equal(last.page, last.pages);
    // A strict query, a source that is not there, and #18: never-send material stays out of an AI context.
    assert.equal((await one.c.get(`/v1/sources/${result!.sourceId}/reading/page?other=1`)).status, 400);
    assert.equal((await one.c.get(`/v1/sources/${crypto.randomUUID()}/reading/page`)).status, 404);
    assert.equal((await page('', { [AI_CONTEXT_HEADER]: '1' })).view.page, 1);
    const kept = await bringIn(one, 'kept.pdf', makePdf({ pages: [{ lines: ['An invented page that stays here.'] }] }), { aiAllowed: false });
    assert.equal((await one.c.get(`/v1/sources/${kept.result!.sourceId}/reading/page`, { [AI_CONTEXT_HEADER]: '1' })).status, 409);
  });

  /** Each block of a layout as [its type, the text a reader sees in it]. */
  const shownBlocks = (layout: ReadingLayout, text: string) => layout.blocks.map(b => [b.type, b.ranges.map(([s, e]) => text.slice(s, e)).join('\n')]);
  const passagesOf = async (revisionId: string) => (await one.api.db.orm.select().from(sourcePassage)
    .where(eq(sourcePassage.revisionId, revisionId)).orderBy(asc(sourcePassage.ordinal))).map(p => [p.kind, p.contentText, p.startChar, p.endChar]);
  /** The item a guest reads through a new share link to the source, as the API sends it (before any parsing). */
  async function sharedRaw(sourceId: string): Promise<Record<string, unknown>> {
    const made = await one.c.post('/v1/share-links', { kind: 'conversation', targetId: sourceId });
    assert.equal(made.status, 201, 'a share link is made');
    const secret = CreatedShareLinkResponse.parse(made.body).path.slice('/s/'.length);
    const reply = await fetch(`${one.api.base}/v1/shared/${secret}`, { headers: { accept: 'application/json' } });
    assert.equal(reply.status, 200);
    return (await reply.json()) as Record<string, unknown>;
  }
  /** The item a guest reads through a new share link to the source. */
  async function shared(sourceId: string) {
    const item = SharedItem.parse(await sharedRaw(sourceId));
    assert.equal(item.kind, 'conversation');
    return item as Extract<SharedItem, { kind: 'conversation' }>;
  }

  test('a PDF whose text has "# " lines and lines like a conversation\'s: the reading view, its passages, a share link and a pinned span read them as text', async () => {
    // One line a page, so that each would be a block of its own if the text were read as Markdown.
    const lines = [
      '# Not a heading', 'The first invented page of a report.', '## Not a heading either',
      '### Message 1 · user · Someone · time unknown', '> A line that looks quoted.', '### Message 2 · assistant · Else · time unknown',
    ];
    const { result } = await bringIn(one, 'markup.pdf', makePdf({ pages: lines.map(line => ({ lines: [line] })) }), { aiAllowed: true });
    const view = await reading(result!.sourceId);
    const text = view.revision.contentText;
    assert.equal(text, lines.join('\n\n'), 'the text layer is the lines, a page each');
    assert.equal(view.parts?.length, lines.length);

    // The reading view: a document of plain paragraphs, each line shown whole, its "# " or "> " included.
    assert.deepEqual([view.layout.kind, view.layout.format], ['document', 'plain']);
    assert.deepEqual(shownBlocks(view.layout, text), lines.map(line => ['paragraph', line]));

    // Its passages are the same blocks, and are cut the same way again when rebuilt (after a restore, from the map).
    const passages = await passagesOf(view.revision.id);
    assert.deepEqual(passages.map(([kind, words]) => [kind, words]), lines.map(line => ['paragraph', line]));
    await one.api.db.orm.transaction(async tx => {
      await tx.delete(sourcePassage).where(eq(sourcePassage.revisionId, view.revision.id));
      await tx.delete(sourceIdentifier).where(eq(sourceIdentifier.revisionId, view.revision.id));
      await tx.update(sourceRevision).set({ normalisedSha256: null }).where(eq(sourceRevision.id, view.revision.id));
    });
    const rebuilt = await backfillPassages(one.api.db.orm);
    assert.equal(rebuilt.failed, 0);
    assert.deepEqual(await passagesOf(view.revision.id), passages);

    // A share link lays it out as the reading view does.
    const item = await shared(result!.sourceId);
    assert.equal(item.revision.contentText, text);
    assert.deepEqual(item.layout, view.layout);

    // A span pinned for Ask POII is sent as the Reader shows it: "# Not a heading", not "Not a heading".
    const workspaceId = (await one.api.db.orm.select({ id: source.workspaceId }).from(source).where(eq(source.id, result!.sourceId)))[0]!.id;
    const end = text.indexOf('The first invented page of a report.') + 'The first invented page of a report.'.length;
    const pinned = await pinnedPassage(one.api.db.orm, workspaceId, { sourceId: result!.sourceId, revisionId: view.revision.id, startChar: 0, endChar: end }, { kind: 'source', sourceId: result!.sourceId });
    assert.equal(pinned.readerText, '# Not a heading\n\nThe first invented page of a report.');
  });

  test('a Markdown source keeps its headings: in the reading view, its passages, a share link and a pinned span', async () => {
    const content = '# A real heading\n\nA paragraph under it.\n\n## A second heading\n\nThe last paragraph.\n';
    const made = await one.c.post('/v1/sources', { title: 'Markdown notes', kind: 'paste', content, mediaType: 'text/markdown' });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const view = await reading(made.body.id);
    assert.equal('parts' in view, false, 'a text source carries no map');
    assert.deepEqual(shownBlocks(view.layout, content), [
      ['heading', 'A real heading'], ['paragraph', 'A paragraph under it.'], ['heading', 'A second heading'], ['paragraph', 'The last paragraph.'],
    ]);
    assert.deepEqual(view.layout.blocks.map(b => (b.type === 'heading' ? b.level : 0)), [1, 0, 2, 0]);
    assert.deepEqual((await passagesOf(view.revision.id)).map(([kind, words]) => [kind, words]), [
      ['heading', 'A real heading'], ['paragraph', 'A paragraph under it.'], ['heading', 'A second heading'], ['paragraph', 'The last paragraph.'],
    ]);
    assert.deepEqual((await shared(made.body.id)).layout, view.layout);
    const workspaceId = (await one.api.db.orm.select({ id: source.workspaceId }).from(source).where(eq(source.id, made.body.id)))[0]!.id;
    const end = content.indexOf('A paragraph under it.') + 'A paragraph under it.'.length;
    const pinned = await pinnedPassage(one.api.db.orm, workspaceId, { sourceId: made.body.id, revisionId: view.revision.id, startChar: 0, endChar: end }, { kind: 'source', sourceId: made.body.id });
    assert.equal(pinned.readerText, 'A real heading\n\nA paragraph under it.', 'the heading\'s "# " is layout');
  });

  test('a share link to a PDF sends its map, the places of its text, and nothing of the original or of how it was read; a text source sends no map', async () => {
    const { result } = await bringIn(one, 'ten.pdf', READABLE['two-picture-pages-of-ten']!());
    const view = await reading(result!.sourceId);
    const raw = await sharedRaw(result!.sourceId);
    // What the item holds, field by field: the map is the one thing a file adds.
    assert.deepEqual(Object.keys(raw).sort(), ['expiresAt', 'kind', 'layout', 'marks', 'parts', 'revision', 'source', 'withheld']);
    assert.deepEqual(Object.keys(raw.source as object).sort(), ['createdAt', 'kind', 'mediaType', 'title']);
    assert.deepEqual(Object.keys(raw.revision as object).sort(), ['contentText', 'createdAt', 'revisionNo']);
    // The map exactly as the Reader has it: every page in order, the two picture pages empty where they sit.
    assert.deepEqual(raw.parts, view.parts);
    const parsed = SharedItem.parse(raw);
    assert.ok(parsed.kind === 'conversation');
    assert.deepEqual(parsed.parts, view.parts, 'the contract keeps the map');
    // Nothing of the original or of its reading: its hash, the extractor and the libraries that read it.
    const sent = JSON.stringify(raw);
    assert.ok(view.revision.original && view.revision.textMadeBy, 'the reading view has the original and what read it');
    assert.equal(sent.includes(view.revision.original.sha256), false, 'the original\'s SHA-256 is not sent');
    assert.equal(sent.includes(view.revision.textMadeBy.name), false, 'the extractor is not named');
    for (const library of Object.keys(view.revision.reading?.libraries ?? {})) assert.equal(sent.includes(library), false, `${library} is not named`);
    for (const key of ['original', 'reading', 'sha256', 'byteLength', 'fileName', 'textMadeBy', 'leftOut']) {
      assert.equal(sent.includes(`"${key}"`), false, `no ${key} field`);
    }

    const made = await one.c.post('/v1/sources', { title: 'Plain notes to share', kind: 'paste', content: 'Just text to share.\n' });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.equal('parts' in (await sharedRaw(made.body.id)), false, 'a text source sends no map');
  });

  test('a scan has every page and no text; a locked PDF has no parts; a text source has no map at all', async () => {
    const scan = await bringIn(one, 'scan.pdf', NOT_READ['scanned']!.make());
    const scanView = await reading(scan.result!.sourceId);
    assert.deepEqual(scanView.parts?.map(p => [p.number, p.state, p.startChar, p.endChar]), [[1, 'no_text', 0, 0], [2, 'no_text', 0, 0]]);
    assert.equal(scanView.revision.contentText, '');

    const locked = await bringIn(one, 'locked.pdf', NOT_READ['locked-file']!.make());
    const lockedView = await reading(locked.result!.sourceId);
    assert.deepEqual(lockedView.parts, []);
    assert.deepEqual([lockedView.revision.reading?.state, lockedView.revision.reading?.reason], ['not_read', 'locked']);

    const made = await one.c.post('/v1/sources', { title: 'Plain notes', kind: 'paste', content: 'Just text.\n' });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const textView = await reading(made.body.id);
    assert.equal('parts' in textView, false, 'a text source carries no map');
  });
});
