// ADR-0015 §6 and §8 through the real HTTP API on a fresh, migrated database: every revision is cut into passages
// whose offsets reproduce the stored text, search ranks passages (so a text far larger than PostgreSQL's 1 MB
// tsvector limit saves and is found), and recognition levels 1, 2 and 4 link sources inside one workspace without
// changing anything. Nothing is mocked: real PostgreSQL, real storage directory, fictional texts only.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  AI_CONTEXT_HEADER, ConversationImportResponse, CreateSourceRequest, RecognitionView, SearchResponse, SourceDetail, SourceView, WITHHELD_HEADER,
} from '@poii/contracts';
import { asc, count, eq, inArray, sql } from 'drizzle-orm';
import type { RequestContext } from '../src/common/request-context.js';
import { newId } from '../src/common/util.js';
import { actor, auditEvent, sourcePassage, sourceRevision, workspace } from '../src/db/schema/index.js';
import { lineAt } from '../src/domain/locator.js';
import { normalisedSha256 } from '../src/domain/normalise.js';
import { cutPassages, PASSAGE_MAX_CHARS } from '../src/domain/passages.js';
import { PassageIndexer } from '../src/modules/sources/passage-indexer.service.js';
import { backfillPassages } from '../src/modules/sources/passages.js';
import { RecognitionService } from '../src/modules/sources/recognition.service.js';
import { SourcesService } from '../src/modules/sources/sources.service.js';
import { SearchService } from '../src/modules/search/search.service.js';
import { main as backfillCli } from '../src/ops/passages-backfill.js';
import { client, createFreshDatabase, fixture, nonce, skipIntegration, startApi, type Client, type TestApi } from './helpers.js';
// @ts-expect-error: the hook is plain JavaScript without types; buildSource is a pure function.
import { buildSource } from '../../../scripts/poii-hook.mjs';

const exportsDir = fileURLToPath(new URL('../../../fixtures/exports/', import.meta.url));
const AI = { [AI_CONTEXT_HEADER]: '1' };

interface Turn { role: 'user' | 'assistant'; text: string }

/** A fictional ChatGPT export (conversations.json) with one linear branch per conversation. */
function chatgptExport(conversations: Array<{ id: string; title: string; turns: Turn[] }>): unknown[] {
  return conversations.map(conversation => {
    const mapping: Record<string, { id: string; message: unknown; parent: string | null; children: string[] }> = {
      root: { id: 'root', message: null, parent: null, children: [] },
    };
    let parent = 'root';
    conversation.turns.forEach((turn, i) => {
      const id = `${conversation.id}-m${i + 1}`;
      mapping[id] = {
        id, parent, children: [],
        message: {
          id, author: { role: turn.role, name: null }, create_time: 1772442840 + i * 60,
          content: { content_type: 'text', parts: [turn.text] }, recipient: 'all', metadata: {},
        },
      };
      mapping[parent]!.children.push(id);
      parent = id;
    });
    return {
      title: conversation.title, create_time: 1772442840, update_time: 1772442840 + conversation.turns.length * 60,
      mapping, current_node: parent, conversation_id: conversation.id, id: conversation.id,
    };
  });
}

/** Letters only, so the text-search parser reads every one as a word: 0 → "qaaaa", 1 → "qaaab", … */
function word(i: number): string {
  let out = '';
  for (let n = i, k = 0; k < 4 || n > 0; k++, n = Math.floor(n / 26)) out = String.fromCharCode(97 + (n % 26)) + out;
  return `q${out}`;
}

/**
 * About `chars` characters of paragraphs made of sentences of distinct words; `marker` sits in the middle paragraph
 * and `common` in every 100th one.
 */
function largeText(chars: number, marker: string, common: string): string {
  const paragraphs: string[] = [];
  let length = 0;
  let w = 0;
  while (length < chars) {
    const sentences: string[] = [];
    for (let s = 0; s < 14; s++) {
      const words: string[] = [];
      for (let k = 0; k < 12; k++) words.push(word(w++));
      sentences.push(`${words.join(' ')}.`);
    }
    if (paragraphs.length % 100 === 0) sentences.push(`The ${common} keeps watch.`);
    const paragraph = sentences.join(' ');
    paragraphs.push(paragraph);
    length += paragraph.length + 2;
  }
  const middle = Math.floor(paragraphs.length / 2);
  paragraphs[middle] = `${paragraphs[middle]} The ${marker} decision sits here.`;
  return `${paragraphs.join('\n\n')}\n`;
}

describe('passages, passage search and recognition (integration, fresh database)', { skip: skipIntegration }, () => {
  let db: { url: string; drop: () => Promise<void> } | undefined;
  let api: TestApi | undefined;
  let c: Client;
  const run = nonce();

  before(async () => {
    db = await createFreshDatabase();
    api = await startApi(db.url);
    c = client(api.base);
    await api.ports.identity.resolve({ headers: {} }); // the first workspace exists before any other is made
  });

  after(async () => {
    await api?.close();
    await db?.drop();
  });

  async function post(body: Record<string, unknown>, expected = 201) {
    const r = await c.post('/v1/sources', { kind: 'paste', ...body });
    assert.equal(r.status, expected, JSON.stringify(r.body).slice(0, 400));
    return SourceView.parse(r.body);
  }
  const textOf = async (sourceId: string) => SourceDetail.parse((await c.get(`/v1/sources/${sourceId}`)).body).currentRevision.contentText;
  const passagesOf = (revisionId: string) => api!.db.orm.select().from(sourcePassage)
    .where(eq(sourcePassage.revisionId, revisionId)).orderBy(asc(sourcePassage.ordinal));
  const revisionRow = async (revisionId: string) => (await api!.db.orm.select({
    normalisedSha256: sourceRevision.normalisedSha256, searchVectorIsNull: sql<boolean>`${sourceRevision.searchVector} IS NULL`,
  }).from(sourceRevision).where(eq(sourceRevision.id, revisionId)))[0]!;
  async function recognise(sourceId: string, query = '', headers: Record<string, string> = {}) {
    const r = await c.get(`/v1/sources/${sourceId}/recognition${query}`, headers);
    assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 400));
    return { view: RecognitionView.parse(r.body), headers: r.headers };
  }
  const search = async (q: string, headers: Record<string, string> = {}) =>
    SearchResponse.parse((await c.get(`/v1/search?q=${encodeURIComponent(q)}&limit=50`, headers)).body).hits;

  /** Every stored passage is the stored text at its offsets, cut exactly as the domain cuts it. */
  async function assertPassagesExact(revisionId: string, text: string, origin: Record<string, unknown>) {
    const rows = await passagesOf(revisionId);
    assert.ok(rows.length > 0, 'the revision has passages');
    const expected = cutPassages(text, origin);
    assert.deepEqual(rows.map(p => [p.ordinal, p.kind, p.startChar, p.endChar, p.startLine, p.normalisedSha256]),
      expected.map(p => [p.ordinal, p.kind, p.startChar, p.endChar, p.startLine, p.normalisedSha256]));
    for (const p of rows) {
      assert.equal(text.slice(p.startChar, p.endChar), p.contentText, `passage ${p.ordinal} reproduces the stored text`);
      assert.ok(p.endChar - p.startChar <= PASSAGE_MAX_CHARS);
      assert.equal(p.startLine, lineAt(text, p.startChar));
    }
    assert.equal((await revisionRow(revisionId)).normalisedSha256, normalisedSha256(text), 'the revision has its normalised hash');
    return rows;
  }

  test('every passage reproduces the stored text exactly: a document, an imported conversation, a Claude Code hook capture', async () => {
    const document = await post({ title: 'Decision chain', content: fixture('decision-chain', run) });
    await assertPassagesExact(document.currentRevision.id, await textOf(document.id), document.origin);

    const file = JSON.parse(readFileSync(join(exportsDir, 'chatgpt-conversations.json'), 'utf8')) as Array<{ conversation_id?: string; id?: string }>;
    const imported = await c.post('/v1/imports/conversations', {
      file, fileName: 'conversations.json', conversationIds: file.map(conversation => conversation.conversation_id ?? conversation.id),
    });
    assert.equal(imported.status, 200, JSON.stringify(imported.body).slice(0, 400));
    const results = ConversationImportResponse.parse(imported.body).results.filter(r => r.outcome === 'created');
    assert.ok(results.length >= 1);
    for (const result of results) {
      const view = SourceView.parse((await c.get(`/v1/sources/${result.sourceId}`)).body);
      const rows = await assertPassagesExact(result.revisionId!, await textOf(view.id), view.origin);
      assert.equal(rows.filter(p => p.kind === 'message').length, result.messageCount, 'one passage per (short) message');
    }

    // The Claude Code hook in both its text formats: 1 (unquoted, the first hook's) and 2 (quoted, every new chat).
    const nextMessage = {
      1: '\n--- 3 · user prompt · 2026-03-02T09:05:00.000Z ---\nNow document the retry in the README.\n',
      2: '\n### Message 3 · user · Prompt typed in Claude Code · 2026-03-02T09:05:00.000Z\n\n> Now document the retry in the README.\n',
    };
    for (const textFormat of [1, 2] as const) {
      const built = buildSource({
        sessionId: `session-${run}-${textFormat}`, projectName: 'demo', capture: ['prompts', 'answers'], redactions: [], textFormat,
        messages: [
          { role: 'user', text: 'Add a retry to the uploader and keep the backoff short.', timestamp: '2026-03-02T09:00:00.000Z' },
          { role: 'assistant', text: 'Added one retry with a 200 ms backoff.\n\nTests pass.', timestamp: '2026-03-02T09:01:00.000Z' },
        ],
      }) as { content: string };
      const hook = await post({
        title: `Claude Code session ${run} (format ${textFormat})`, content: built.content, originKey: `claude-code:session-${run}-${textFormat}`,
        origin: { importedFrom: 'claude-code-hook', sessionId: `session-${run}-${textFormat}`, ...(textFormat === 2 ? { textFormat } : {}) },
      });
      const hookRows = await assertPassagesExact(hook.currentRevision.id, built.content, hook.origin);
      assert.deepEqual(hookRows.filter(p => p.kind === 'message').map(p => p.contentText), [
        'Add a retry to the uploader and keep the backoff short.',
        textFormat === 1 ? 'Added one retry with a 200 ms backoff.\n\nTests pass.' : 'Added one retry with a 200 ms backoff.\n>\n> Tests pass.',
      ], `text format ${textFormat}`);

      // A new revision is indexed when it is added; the earlier one keeps its passages.
      const next = `${built.content}${nextMessage[textFormat]}`;
      const added = await c.post(`/v1/sources/${hook.id}/revisions`, { content: next });
      assert.equal(added.status, 201, JSON.stringify(added.body));
      const nextRows = await assertPassagesExact(added.body.id, next, hook.origin);
      assert.equal(nextRows.filter(p => p.kind === 'message').at(-1)!.contentText, 'Now document the retry in the README.');
      assert.equal((await passagesOf(hook.currentRevision.id)).length, hookRows.length);
    }
  });

  test('a source of about 3 million characters saves, is indexed per passage and is found; a whole-text tsvector cannot hold it', async t => {
    const marker = `zebracorn${run.replace(/[^a-z]/g, '')}`;
    const common = `lanternbeacon${run.replace(/[^a-z]/g, '')}`;
    const content = largeText(3_000_000, marker, common);
    const startedAt = Date.now();
    const made = await post({ title: 'Large export conversation', content });
    const saveMs = Date.now() - startedAt;
    const revisionId = made.currentRevision.id;

    // The old index: the generated column was to_tsvector('english', content_text), over the whole text.
    const old = await api!.db.pool.query(`SELECT to_tsvector('english', content_text) FROM source_revision WHERE id = $1`, [revisionId])
      .then(() => null, (error: { code?: string; message: string }) => error);
    assert.ok(old, 'the whole-text tsvector of this text fails');
    assert.equal(old.code, '54000', 'program_limit_exceeded');
    assert.match(old.message, /string is too long for tsvector \(\d+ bytes, max 1048575 bytes\)/);
    assert.equal((await revisionRow(revisionId)).searchVectorIsNull, true, 'the kept whole-text column is empty for it instead of refusing it');

    const rows = await passagesOf(revisionId);
    const sizes = (await api!.db.pool.query<{ n: number; biggest: number; total: string }>(
      `SELECT count(*)::int AS n, max(pg_column_size(search_vector)) AS biggest, sum(pg_column_size(search_vector)) AS total
       FROM source_passage WHERE revision_id = $1`, [revisionId])).rows[0]!;
    t.diagnostic(`${content.length} characters saved in ${saveMs} ms; whole text: ${old.message}; `
      + `${sizes.n} passages, largest passage tsvector ${sizes.biggest} bytes, all passage tsvectors ${sizes.total} bytes`);
    assert.ok(content.length >= 3_000_000);
    assert.ok(sizes.n > 1000);
    assert.ok(sizes.biggest < 64 * 1024, 'every passage tsvector is far below 1 MB');
    for (const p of rows) {
      assert.equal(content.slice(p.startChar, p.endChar), p.contentText);
      assert.ok(p.endChar - p.startChar <= PASSAGE_MAX_CHARS);
    }

    const hits = await search(`${marker} decision`);
    const hit = hits.find(h => h.id === made.id);
    assert.ok(hit, 'found by a word in the middle of the text');
    assert.equal(hit.passage!.revisionId, revisionId);
    assert.ok(content.slice(hit.passage!.startChar, hit.passage!.endChar).includes(`The ${marker} decision sits here.`));
    assert.equal(content.slice(hit.span!.startChar, hit.span!.endChar), marker);
    assert.equal(hit.span!.startLine, lineAt(content, hit.span!.startChar));
    assert.equal(hit.passage!.startLine, lineAt(content, hit.passage!.startChar));
    assert.equal(hit.matchingPassages, 1);
    assert.match(hit.headline, new RegExp(`<b>${marker}</b>`));
    const many = (await search(common)).filter(h => h.id === made.id);
    assert.equal(many.length, 1, 'one hit per source');
    assert.equal(many[0]!.matchingPassages, rows.filter(p => p.contentText.includes(common)).length);
    assert.ok(many[0]!.matchingPassages! > 10);
  });

  test('exact and normalised recognition across sources; recognition changes nothing', async () => {
    const text = `Storage plan ${run}\n\nWe keep the ledger in one region until the second data centre opens next spring.\n\n`
      + 'Backups run nightly at 02:30 and finish before the first shift starts working.\n';
    const a = await post({ title: 'Plan as pasted', content: text });
    const b = await post({ title: 'Other notes', content: `Unrelated notes ${run}\n\nThe canteen opens at eight.\n` });
    // Source b later holds exactly a's bytes as its second revision.
    const revised = await c.post(`/v1/sources/${b.id}/revisions`, { content: text });
    assert.equal(revised.status, 201);
    // Source n has a's text with Windows line endings, tabs and trailing spaces: other bytes, same normalised text.
    const variant = `\r\n${text.replace(/\n/g, '\r\n').replace('We keep', 'We\tkeep').replace('opens next spring.', 'opens next spring.   ')}\r\n\r\n`;
    const n = await post({ title: 'Plan from an email', kind: 'upload', fileName: 'plan.txt', content: variant });
    assert.notEqual(n.currentRevision.contentSha256, a.currentRevision.contentSha256);

    const before = {
      audit: Number((await api!.db.orm.select({ n: count() }).from(auditEvent))[0]!.n),
      revisions: Number((await api!.db.orm.select({ n: count() }).from(sourceRevision))[0]!.n),
    };
    const ofA = (await recognise(a.id)).view;
    assert.equal(ofA.revisionId, a.currentRevision.id);
    assert.equal(ofA.isCurrentRevision, true);
    assert.equal(ofA.indexed, true);
    assert.equal(ofA.normalisedSha256, normalisedSha256(text));
    assert.deepEqual(ofA.sameBytes.map(m => [m.sourceId, m.revisionId, m.revisionNo, m.isCurrentRevision]), [[b.id, revised.body.id, 2, true]]);
    assert.deepEqual(ofA.sameText.map(m => [m.sourceId, m.title, m.revisionNo]), [[n.id, 'Plan from an email', 1]]);
    // Both paragraphs are long enough to compare; the short first line is a paragraph too short to say anything.
    assert.equal(ofA.overlap.passageCount, 3);
    assert.equal(ofA.overlap.comparedPassageCount, 2);
    assert.equal(ofA.overlap.sharedPassageCount, 2);
    assert.equal(ofA.overlap.share, 1);
    assert.deepEqual(ofA.overlap.sources.map(s => [s.sourceId, s.sharedPassageCount]).sort(), [[b.id, 2], [n.id, 2]].sort());
    assert.equal(ofA.overlap.sourceCount, 2);

    const ofN = (await recognise(n.id)).view;
    assert.deepEqual(ofN.sameBytes, []);
    assert.deepEqual(ofN.sameText.map(m => m.sourceId).sort(), [a.id, b.id].sort());
    // Source b's first revision is unrelated: asked about it, recognition finds nothing.
    const ofOldB = (await recognise(b.id, `?revisionId=${b.currentRevision.id}`)).view;
    assert.equal(ofOldB.isCurrentRevision, false);
    assert.deepEqual([ofOldB.sameBytes, ofOldB.sameText, ofOldB.overlap.sources], [[], [], []]);
    assert.equal((await c.get(`/v1/sources/${a.id}/recognition?revisionId=${b.currentRevision.id}`)).status, 404, 'a revision of another source');

    // Recognition links; it never merges, deletes or changes anything.
    assert.equal(Number((await api!.db.orm.select({ n: count() }).from(auditEvent))[0]!.n), before.audit);
    assert.equal(Number((await api!.db.orm.select({ n: count() }).from(sourceRevision))[0]!.n), before.revisions);
    for (const s of [a, b, n]) assert.equal((await c.get(`/v1/sources/${s.id}`)).status, 200);
  });

  test('a later export of an overlapping conversation reports the share of passages already in POII', async () => {
    const said = (i: number) => `Message ${i} of the overlap probe ${run}: we compare the two vendor offers line by line.`;
    const shared: Turn[] = [
      { role: 'user', text: said(1) }, { role: 'assistant', text: said(2) }, { role: 'user', text: 'Yes, go ahead.' },
      { role: 'assistant', text: said(3) }, { role: 'user', text: `${said(4)}\n\nAnd a second paragraph in the same message.` },
    ];
    const later: Turn[] = [...shared, ...[5, 6, 7, 8, 9, 10].map(i => ({ role: (i % 2 ? 'user' : 'assistant') as Turn['role'], text: said(i) }))];
    const first = chatgptExport([{ id: `overlap-early-${run}`, title: 'Vendor offers', turns: shared }]);
    const second = chatgptExport([{ id: `overlap-later-${run}`, title: 'Vendor offers (continued)', turns: later }]);
    const importOne = async (file: unknown[], conversationId: string) => {
      const r = await c.post('/v1/imports/conversations', { file, fileName: 'conversations.json', conversationIds: [conversationId] });
      assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 400));
      return ConversationImportResponse.parse(r.body).results[0]!;
    };
    const early = await importOne(first, `overlap-early-${run}`);
    const late = await importOne(second, `overlap-later-${run}`);
    assert.equal(late.outcome, 'created', 'another conversation id: a new source, never merged');

    const ofLate = (await recognise(late.sourceId!)).view;
    // 11 messages + the title heading + the importer's note; compared: the 10 messages of at least 40 characters.
    assert.equal(ofLate.overlap.passageCount, 13);
    assert.equal(ofLate.overlap.comparedPassageCount, 10);
    assert.equal(ofLate.overlap.sharedPassageCount, 4);
    assert.equal(ofLate.overlap.share, 0.4);
    const earlyTitle = SourceView.parse((await c.get(`/v1/sources/${early.sourceId}`)).body).title;
    assert.deepEqual(ofLate.overlap.sources, [{ sourceId: early.sourceId!, title: earlyTitle, sharedPassageCount: 4 }]);
    assert.deepEqual([ofLate.sameBytes, ofLate.sameText], [[], []]);

    const ofEarly = (await recognise(early.sourceId!)).view;
    assert.equal(ofEarly.overlap.comparedPassageCount, 4);
    assert.equal(ofEarly.overlap.share, 1, 'everything said early is also in the later export');
  });

  test('recognition and search never cross workspaces', async () => {
    const text = `Isolation probe ${run}\n\nThe second workspace holds exactly the same paragraph about the quarterly budget review.\n`;
    const mine = await post({ title: 'First workspace copy', content: text });
    const other = (await api!.db.orm.insert(workspace).values({ id: newId(), name: 'Second workspace' }).returning())[0]!;
    const person = (await api!.db.orm.insert(actor).values({
      id: newId(), workspaceId: other.id, kind: 'person', displayName: 'Second owner', authority: 'owner', details: {},
    }).returning())[0]!;
    // ADR-0016: a hand-made context carries the role common/membership.ts would have read for this owner.
    const ctx2: RequestContext = { actor: { ...person, role: 'owner' }, workspace: { id: other.id, name: other.name }, requestId: `ws2-${run}` };
    const sources = api!.app.get(SourcesService);
    const theirs = await sources.create(ctx2, CreateSourceRequest.parse({ title: 'Second workspace copy', kind: 'paste', content: text }));
    assert.equal(theirs.created, true, 'deduplication stays inside a workspace too');
    const onlyTheirs = `onlytheirs${run.replace(/[^a-z]/g, '')}`;
    const theirOther = await sources.create(ctx2, CreateSourceRequest.parse({
      title: 'Second workspace only', kind: 'paste', content: `Their own note ${run}\n\nThe ${onlyTheirs} plan stays with them.\n`,
    }));
    const theirPassages = await api!.db.orm.select({ ws: sourcePassage.workspaceId }).from(sourcePassage)
      .where(eq(sourcePassage.sourceId, theirs.view.id));
    assert.ok(theirPassages.length > 0 && theirPassages.every(p => p.ws === other.id), 'passages carry their workspace');

    const ofMine = (await recognise(mine.id)).view;
    const linked = [...ofMine.sameBytes, ...ofMine.sameText, ...ofMine.overlap.sources].map(m => m.sourceId);
    assert.ok(!linked.includes(theirs.view.id), 'nothing from the other workspace');
    assert.equal(ofMine.overlap.sharedPassageCount, 0);
    const ofTheirs = await api!.app.get(RecognitionService).recognise(ctx2, theirs.view.id, {});
    assert.deepEqual([ofTheirs.sameBytes, ofTheirs.sameText, ofTheirs.overlap.sources, ofTheirs.overlap.sharedPassageCount], [[], [], [], 0]);
    assert.equal((await c.get(`/v1/sources/${theirs.view.id}/recognition`)).status, 404, 'another workspace\'s source does not exist here');

    assert.deepEqual((await search(onlyTheirs)).filter(h => h.type === 'source'), [], 'search stays in the workspace');
    const theirSearch = await api!.app.get(SearchService).search(ctx2, { q: onlyTheirs, limit: 20 });
    assert.deepEqual(theirSearch.hits.map(h => h.id), [theirOther.view.id]);
    const sharedWords = await api!.app.get(SearchService).search(ctx2, { q: 'quarterly budget review', limit: 20 });
    assert.ok(!sharedWords.hits.some(h => h.id === mine.id));
  });

  test('in AI context never-send sources are left out of recognition, uncounted, and a never-send source is refused', async () => {
    const text = `Never-send probe ${run}\n\nThe supplier contract renews automatically unless we cancel ninety days ahead.\n`;
    const allowed = await post({ title: 'Allowed copy', content: text });
    const never = await post({ title: 'Private copy', content: text.replace(/\n/g, '\r\n'), aiAllowed: false });
    const neverBytes = await post({ title: 'Private notes', content: `Private notes ${run}\n`, aiAllowed: false });
    assert.equal((await c.post(`/v1/sources/${neverBytes.id}/revisions`, { content: text })).status, 201);

    const plain = (await recognise(allowed.id)).view;
    assert.deepEqual(plain.sameBytes.map(m => m.sourceId), [neverBytes.id]);
    assert.deepEqual(plain.sameText.map(m => m.sourceId), [never.id]);
    assert.equal(plain.overlap.share, 1);

    const { view: forAi, headers } = await recognise(allowed.id, '', AI);
    assert.deepEqual([forAi.sameBytes, forAi.sameText, forAi.overlap.sources], [[], [], []]);
    assert.equal(forAi.overlap.sharedPassageCount, 0);
    assert.equal(forAi.overlap.share, 0);
    assert.equal(headers.get(WITHHELD_HEADER), null, 'no count: it would tell whether never-send material holds this text');
    const refused = await c.get(`/v1/sources/${never.id}/recognition`, AI);
    assert.equal(refused.status, 409);
    assert.equal(refused.body.error, 'ai_not_allowed');
    assert.deepEqual(refused.body.details, { sourceId: never.id });

    const word = 'ninety days ahead';
    assert.ok((await search(word)).some(h => h.id === never.id));
    const aiHits = await search(word, AI);
    assert.ok(aiHits.some(h => h.id === allowed.id));
    assert.ok(!aiHits.some(h => h.id === never.id || h.id === neverBytes.id), 'never-send sources are not searched in AI context');
  });

  test('search returns the best passage of each source with its exact span; only current revisions are searched', async () => {
    const tag = `Plover${run.replace(/[^a-z0-9]/g, '')}`;
    const content = `Search probe ${run}\n\nThe first paragraph mentions the gateway once.\n\n`
      + `The gateway uses ${tag} <b>tags</b> for routing.\nIt runs on two nodes.\n\nThe last paragraph names ${tag} once more.\n`;
    const src = await post({ title: 'Passage search probe', content });
    const hits = await search(`${tag.toLowerCase()} routing`);
    const hit = hits.find(h => h.id === src.id)!;
    assert.ok(hit, 'all words of the query in one passage');
    const passage = hit.passage!;
    assert.equal(content.slice(passage.startChar, passage.endChar), `The gateway uses ${tag} <b>tags</b> for routing.\nIt runs on two nodes.`);
    assert.equal(passage.startLine, 5);
    assert.equal(passage.revisionId, src.currentRevision.id);
    assert.equal(content.slice(hit.span!.startChar, hit.span!.endChar), tag);
    assert.equal(hit.span!.startLine, 5);
    assert.match(hit.headline, /<b>/);
    assert.ok(!hit.headline.includes('<b>tags</b>'), 'source markup is escaped');
    assert.equal(hit.matchingPassages, 1);
    const both = (await search(tag)).filter(h => h.id === src.id);
    assert.equal(both.length, 1);
    assert.equal(both[0]!.matchingPassages, 2);
    assert.ok((await search(`"${tag} tags"`)).some(h => h.id === src.id), 'phrase search');

    // A word only the first revision had is not found once a newer revision exists.
    const oldWord = `oldword${run.replace(/[^a-z]/g, '')}`;
    const newWord = `newword${run.replace(/[^a-z]/g, '')}`;
    const revised = await post({ title: 'Revised probe', content: `Revision probe ${run}\n\nThis says ${oldWord}.\n` });
    const second = await c.post(`/v1/sources/${revised.id}/revisions`, { content: `Revision probe ${run}\n\nThis says ${newWord}.\n` });
    assert.equal(second.status, 201);
    assert.deepEqual((await search(oldWord)).filter(h => h.type === 'source'), []);
    const found = (await search(newWord)).find(h => h.id === revised.id)!;
    assert.equal(found.passage!.revisionId, second.body.id);

    const rec = await c.post('/v1/records', {
      kind: 'fact', title: `Routing with ${tag}`, statementMode: 'quoted', statedRole: 'owner',
      evidence: [{ sourceId: src.id, startChar: passage.startChar, endChar: passage.endChar }],
    });
    assert.equal(rec.status, 201);
    const recordHit = (await search(tag)).find(h => h.type === 'record' && h.id === rec.body.id)!;
    assert.equal(recordHit.passage, null);
    assert.equal(recordHit.matchingPassages, null);
    assert.equal(recordHit.span, null);
  });

  test('the backfill indexes revisions without passages, once; the CLI and the API runner agree', async () => {
    const one = await post({ title: 'Backfill one', content: `Backfill probe one ${run}\n\nThe heron nests by the north pond.\n` });
    const two = await post({ title: 'Backfill two', content: `Backfill probe two ${run}\n\nFirst version.\n` });
    const twoNext = await c.post(`/v1/sources/${two.id}/revisions`, { content: `Backfill probe two ${run}\n\nSecond version with the heron.\n` });
    assert.equal(twoNext.status, 201);
    const revisionIds = [one.currentRevision.id, two.currentRevision.id, twoNext.body.id as string];
    const snapshot = async () => (await api!.db.orm.select().from(sourcePassage).where(inArray(sourcePassage.revisionId, revisionIds))
      .orderBy(asc(sourcePassage.revisionId), asc(sourcePassage.ordinal)))
      .map(({ id: _id, createdAt: _at, searchVector: _sv, ...rest }) => rest);
    const expected = await snapshot();
    assert.ok(expected.length >= 6);

    // As before this change: revisions without passages and without a normalised hash.
    await api!.db.orm.delete(sourcePassage).where(inArray(sourcePassage.revisionId, revisionIds));
    await api!.db.orm.update(sourceRevision).set({ normalisedSha256: null }).where(inArray(sourceRevision.id, revisionIds));
    assert.ok(!(await search('heron')).some(h => h.id === one.id), 'not searchable until indexed');
    const ofOne = (await recognise(one.id)).view;
    assert.equal(ofOne.indexed, false);
    assert.equal(ofOne.normalisedSha256, null);

    const events: Array<Record<string, unknown>> = [];
    const first = await backfillPassages(api!.db.orm, { batchSize: 2, log: e => events.push(e) });
    assert.deepEqual(first, { revisions: 3, passages: expected.length, failed: 0, stopped: false });
    assert.ok(events.filter(e => e.event === 'passages.backfill.progress').length >= 2, 'in bounded batches');
    assert.deepEqual(await snapshot(), expected, 'the same passages as when they were written with the revision');
    for (const id of revisionIds) assert.notEqual((await revisionRow(id)).normalisedSha256, null);
    assert.ok((await search('heron')).some(h => h.id === one.id));

    assert.deepEqual(await backfillPassages(api!.db.orm), { revisions: 0, passages: 0, failed: 0, stopped: false }, 'idempotent');
    const quiet = () => undefined;
    assert.deepEqual(await backfillCli({ DATABASE_URL: db!.url }, ['--batch-size', '10'], quiet), { revisions: 0, passages: 0, failed: 0, stopped: false });
    assert.deepEqual(await api!.app.get(PassageIndexer).start(quiet), { revisions: 0, passages: 0, failed: 0, stopped: false });
    assert.deepEqual(await snapshot(), expected);
    await assert.rejects(backfillCli({ DATABASE_URL: db!.url }, ['--batch-size', '0'], quiet), /--batch-size/);
  });

  test('deleting a source removes its passages', async () => {
    const src = await post({ title: 'To delete', content: `Deletion probe ${run}\n\nThe passage goes with its source.\n\nSo does this one.\n` });
    const has = async () => Number((await api!.db.orm.select({ n: count() }).from(sourcePassage).where(eq(sourcePassage.sourceId, src.id)))[0]!.n);
    assert.equal(await has(), 3);
    assert.equal((await c.del(`/v1/sources/${src.id}`, { reason: 'test' })).status, 204);
    assert.equal(await has(), 0);
    const byRevision = await api!.db.orm.select({ n: count() }).from(sourcePassage).where(eq(sourcePassage.revisionId, src.currentRevision.id));
    assert.equal(Number(byRevision[0]!.n), 0);
  });
});
