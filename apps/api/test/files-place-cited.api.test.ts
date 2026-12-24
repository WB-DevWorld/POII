// ADR-0025 §3 and §7: the places a citation of a file travels without naming its place in PR 9 (where search, spans,
// records, packs and the MCP tools got it): a candidate an AI drafts (finding decisions, and an Ask POII proposal a
// person proposes), a share link (a record's story, a conversation with its marks, the current picture), the
// agent-instructions export (AGENTS.md, CLAUDE.md), and Ask POII's own answers: a citation and a turn's passage items, in
// "From my records" and in "Work with a model" (ADR-0024 §12). A text source has no place, and everything these answer
// for it is byte for byte what it was before: the snapshots below were taken on the base of each change and are
// compared with every UUID and time replaced by a placeholder, as in files-place.api.test.ts.
// MOCKED: provider traffic is the stub fetch from ai.helpers.ts (no live provider is called; the keys are fake).
// Everything else is real: HTTP, NestJS, the jobs, Drizzle, PostgreSQL, disclosure.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import {
  AgentInstructionsResponse, AiExecuteResponse, AiPreviewResponse, ChatCreatedResponse, ChatProposalSavedResponse, ChatTurnPreviewResponse,
  ChatTurnView, CreatedShareLinkResponse, Locator, RecordDetail, SharedItem,
} from '@poii/contracts';
import { createAiExecution } from '../src/ai/factory.js';
import { newId, sha256Hex } from '../src/common/util.js';
import { source, sourceRevision, sourceRevisionPart } from '../src/db/schema/index.js';
import { bodyOf } from '../src/domain/agent-instructions-export.js';
import { countLines } from '../src/domain/text.js';
import { JobRunner } from '../src/jobs/job-runner.js';
import { writePassages } from '../src/modules/sources/passages.js';
import { startAiApi, stubFetch, type Recorded } from './ai.helpers.js';
import { client, createFreshDatabase, skipIntegration, span, type Client, type TestApi } from './helpers.js';

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const TIME = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g;

/** The text with every UUID numbered in order of first appearance and every time replaced: what a snapshot compares. */
function normalised(text: string): string {
  const ids = new Map<string, string>();
  return text.replace(UUID, id => {
    if (!ids.has(id)) ids.set(id, `<id${ids.size + 1}>`);
    return ids.get(id)!;
  }).replace(TIME, '<time>');
}
const digest = (text: string) => createHash('sha256').update(normalised(text)).digest('hex');

/** A MOCKED Anthropic Messages answer holding `text`. */
function anthropicText(text: string): Recorded {
  return {
    _mocked: 'MOCKED: hand-written Anthropic Messages response for test/files-place-cited.api.test.ts',
    status: 200,
    body: {
      id: 'msg_mocked', type: 'message', role: 'assistant', model: 'mocked', content: [{ type: 'text', text }],
      stop_reason: 'end_turn', usage: { input_tokens: 400, output_tokens: 120, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    },
  };
}
/** The candidates a finding-decisions answer returns: each quotes the sent text, offsets as given. */
const candidatesAnswer = (candidates: Array<{ kind: string; title: string; quote: string; startChar: number; endChar: number }>) =>
  anthropicText(JSON.stringify({ candidates: candidates.map(c => ({ body: '', ...c })) }));

/** A guest's read of a share link (no session), from the path the owner was given once. */
async function guestRead(base: string, path: string): Promise<SharedItem> {
  const response = await fetch(`${base}/v1/shared/${path.slice('/s/'.length)}`, { headers: { accept: 'application/json' } });
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  return SharedItem.parse(body);
}

/** A share link of one item, made by the owner; its path (the secret) as the API gives it once. */
async function share(c: Client, body: Record<string, unknown>): Promise<string> {
  const made = await c.post('/v1/share-links', body);
  assert.equal(made.status, 201, made.status === 201 ? '' : JSON.stringify(made.body));
  return CreatedShareLinkResponse.parse(made.body).path;
}

/** Finding decisions on one source ("Ask every time"): preview, then execute with the MOCKED answer. */
async function findDecisions(c: Client, stub: ReturnType<typeof stubFetch>, sourceId: string, answer: Recorded) {
  const previewed = await c.post('/v1/ai/preview', { sourceId });
  assert.equal(previewed.status, 201, JSON.stringify(previewed.body));
  stub.enqueue(answer);
  const executed = await c.post('/v1/ai/execute', { previewId: AiPreviewResponse.parse(previewed.body).previewId });
  assert.equal(executed.status, 200, JSON.stringify(executed.body));
  const reply = AiExecuteResponse.parse(executed.body);
  assert.equal(reply.outcome, 'ok', JSON.stringify(reply));
  return reply;
}

/**
 * An Ask POII chat over the workspace ("From my records"), answered by the MOCKED provider with one statement citing
 * `quote` in the passage of `sourceId` that holds it, and one proposal quoting it: the chat and its answered turn.
 */
async function ask(api: TestApi, c: Client, stub: ReturnType<typeof stubFetch>, message: string, sourceId: string, text: string, quote: string) {
  const started = await c.post('/v1/chats', { message, scope: { kind: 'workspace' } });
  assert.equal(started.status, 201, JSON.stringify(started.body));
  const chatId = ChatCreatedResponse.parse(started.body).chatId;
  const previewed = await c.post(`/v1/chats/${chatId}/turns/1/preview`, {});
  assert.equal(previewed.status, 201, JSON.stringify(previewed.body));
  const p = ChatTurnPreviewResponse.parse(previewed.body);
  const key = p.items.find(i => i.kind === 'passage' && i.sourceId === sourceId && text.slice(i.startChar!, i.endChar!).includes(quote))?.key;
  assert.ok(key, JSON.stringify(p.items));
  stub.enqueue(anthropicText(JSON.stringify({
    coverage: 'answered',
    statements: [{ text: quote, citations: [{ item: key, quote }] }],
    proposals: [{ kind: 'fact', title: `Proposed: ${quote.slice(0, 40)}`, body: '', item: key, quote }],
  })));
  const sent = await c.post(`/v1/chats/${chatId}/turns/1/send`, { previewId: p.previewId });
  assert.equal(sent.status, 202, JSON.stringify(sent.body));
  await api.app.get(JobRunner).drain();
  const reply = await c.get(`/v1/chats/${chatId}/turns/1`);
  const turn = ChatTurnView.parse(reply.body);
  assert.equal(turn.state, 'answered', JSON.stringify(turn));
  assert.equal(turn.proposals.length, 1, JSON.stringify(turn.proposals));
  return { chatId, turn, body: reply.body as Record<string, unknown> };
}

/** As `ask`, and the proposal proposed by the owner: the candidate's id. */
async function askAndPropose(api: TestApi, c: Client, stub: ReturnType<typeof stubFetch>, message: string, sourceId: string, text: string, quote: string) {
  const { chatId } = await ask(api, c, stub, message, sourceId, text, quote);
  const proposed = await c.post(`/v1/chats/${chatId}/turns/1/proposals/1`, {});
  assert.equal(proposed.status, 201, JSON.stringify(proposed.body));
  return ChatProposalSavedResponse.parse(proposed.body).recordId;
}

/** The agent-instructions export, made now: its reply and AGENTS.md as served. */
async function agentInstructions(api: TestApi, c: Client) {
  const made = await c.post('/v1/exports/agent-instructions', {});
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const run = AgentInstructionsResponse.parse(made.body);
  const agents = await (await fetch(`${api.base}/v1/exports/${run.exportRunId}/files/AGENTS.md`)).text();
  return { run, agents };
}

describe('places, cited: a text source answers byte for byte as before (integration, MOCKED provider responses)', { skip: skipIntegration }, () => {
  let database: Awaited<ReturnType<typeof createFreshDatabase>>;
  let api: TestApi;
  let c: Client;
  const stub = stubFetch();
  const TEXT = 'Harbour notes\n\nThe invented crane order is signed.\n\nThe invented budget stays at 4.5 million.\n';
  const CRANE = 'The invented crane order is signed.';
  const BUDGET = 'The invented budget stays at 4.5 million.';
  let sourceId: string;
  let recordId: string;

  before(async () => {
    database = await createFreshDatabase();
    api = await startAiApi(database.url, (settings, db) => createAiExecution(settings, db, stub.fetch), { POII_AI_PROVIDER_DEFAULT: 'anthropic' });
    c = client(api.base);
    const s = await c.post('/v1/sources', { title: 'Harbour notes', kind: 'paste', content: TEXT });
    assert.equal(s.status, 201, JSON.stringify(s.body));
    sourceId = s.body.id;
    const r = await c.post('/v1/records', {
      kind: 'decision', title: 'The crane order is signed', statementMode: 'quoted', statedRole: 'owner',
      evidence: [{ sourceId, ...span(TEXT, CRANE), role: 'primary' }],
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    recordId = r.body.id;
    assert.equal((await c.post(`/v1/records/${recordId}/confirm`, {})).status, 200);
  });

  after(async () => {
    await api?.close();
    await database?.drop();
  });

  test('an Ask POII answer: its citation and the turn\'s items', async () => {
    // First in this group, so the turn finds only what before() made.
    const { body } = await ask(api, c, stub, 'What about the crane order?', sourceId, TEXT, CRANE);
    const answer = body.answer as Record<string, unknown>;
    assert.equal(normalised(JSON.stringify({ statements: answer.statements, items: body.items })), SNAPSHOT_ASK_TURN);
  });

  test('a candidate an AI drafts (finding decisions)', async () => {
    const reply = await findDecisions(c, stub, sourceId, candidatesAnswer([{ kind: 'fact', title: 'The budget stays', quote: BUDGET, ...span(TEXT, BUDGET) }]));
    assert.equal(reply.records.length, 1, JSON.stringify(reply));
    const detail = await c.get(`/v1/records/${reply.records[0]!.id}`);
    assert.equal(detail.status, 200, JSON.stringify(detail.body));
    assert.equal(normalised(JSON.stringify(detail.body.evidence)), SNAPSHOT_AI_EVIDENCE);
  });

  test('a candidate a person proposes from an Ask POII answer', async () => {
    const id = await askAndPropose(api, c, stub, 'What about the crane order?', sourceId, TEXT, CRANE);
    const detail = RecordDetail.parse((await c.get(`/v1/records/${id}`)).body);
    assert.equal(normalised(JSON.stringify(detail.evidence[0])), SNAPSHOT_ASK_EVIDENCE);
  });

  test('a share link: a record’s story, the conversation with its marks, the current picture', async () => {
    const story = await guestRead(api.base, await share(c, { kind: 'story', targetId: recordId }));
    assert.equal(normalised(JSON.stringify(story)), SNAPSHOT_SHARED_STORY);
    const conversation = await guestRead(api.base, await share(c, { kind: 'conversation', targetId: sourceId }));
    assert.equal(normalised(JSON.stringify(conversation)), SNAPSHOT_SHARED_CONVERSATION);
    const picture = await guestRead(api.base, await share(c, { kind: 'picture' }));
    assert.equal(normalised(JSON.stringify(picture)), SNAPSHOT_SHARED_PICTURE);
  });

  test('the agent-instructions export', async () => {
    const { run, agents } = await agentInstructions(api, c);
    assert.deepEqual(run.included.map(r => r.recordId), [recordId]);
    assert.equal(digest(bodyOf(agents)!), SNAPSHOT_AGENTS_BODY);
  });
});

describe('places, cited: a citation of a file names its place (integration, MOCKED provider responses)', { skip: skipIntegration }, () => {
  let database: Awaited<ReturnType<typeof createFreshDatabase>>;
  let api: TestApi;
  let c: Client;
  const stub = stubFetch();
  let workspaceId: string;
  let ownerId: string;
  const files = {} as Record<'pdf' | 'workbook' | 'sealed', { sourceId: string; revisionId: string; text: string }>;

  /**
   * A source holding one file revision and its map, written as the bring-in job writes them (ADR-0025 PR 4), with its
   * passages cut as for any revision, as files-place.api.test.ts writes them. The bytes are invented and never read:
   * only the text layer and the map are.
   */
  async function file(input: {
    title: string; mediaType: string; text: string; madeBy: string; aiAllowed?: boolean; parts: Array<Partial<typeof sourceRevisionPart.$inferInsert>>;
  }) {
    const sourceId = newId();
    const revisionId = newId();
    const bytes = Buffer.from(`invented ${input.mediaType} ${newId()}`);
    const sha256 = sha256Hex(bytes);
    const key = `sources/${sourceId}/originals/${sha256}`;
    await api.ports.storage.put(key, bytes);
    await api.db.orm.transaction(async tx => {
      await tx.insert(source).values({
        id: sourceId, workspaceId, title: input.title, kind: 'upload', mediaType: input.mediaType, aiAllowed: input.aiAllowed ?? true, createdByActorId: ownerId,
      });
      await tx.insert(sourceRevision).values({
        id: revisionId, sourceId, revisionNo: 1, contentText: input.text, contentSha256: sha256Hex(input.text),
        byteLength: Buffer.byteLength(input.text), lineCount: countLines(input.text), storageKey: key, createdByActorId: ownerId,
        originalSha256: sha256, originalByteLength: bytes.byteLength, originalMediaType: input.mediaType, originalFrom: { uploadSha256: sha256 },
        textMadeBy: input.madeBy, textMadeByVersion: 1, textMadeWith: { 'invented-lib': '1.0.0' }, readState: 'read', originalFileName: input.title,
      });
      for (const [ordinal, part] of input.parts.entries()) {
        await tx.insert(sourceRevisionPart).values({
          id: newId(), workspaceId, revisionId, ordinal, kind: 'page', number: ordinal + 1, startChar: 0, endChar: 0, state: 'no_text',
          createdByActorId: ownerId, ...part,
        });
      }
      await writePassages(tx, { id: revisionId, sourceId, workspaceId, contentText: input.text, origin: {}, title: input.title, createdByActorId: ownerId });
    });
    return { sourceId, revisionId, text: input.text };
  }

  /** A confirmed decision quoting `needle` in `f`, made by the owner (its place worked out by POST /v1/records). */
  async function decision(f: { sourceId: string; text: string }, title: string, needle: string) {
    const r = await c.post('/v1/records', {
      kind: 'decision', title, statementMode: 'quoted', statedRole: 'owner', evidence: [{ sourceId: f.sourceId, ...span(f.text, needle), role: 'primary' }],
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal((await c.post(`/v1/records/${r.body.id}/confirm`, {})).status, 200);
    return r.body.id as string;
  }

  const one = 'Page one: the invented harbour budget is 4.5 million.';
  const three = 'Page three: the invented quillon order is signed.';
  const prices = 'Item\tPrice\nCrane\t4.5\nSprocket\t0.2';
  const old = 'Crane\t5.0';
  const SEALED_SHEET = 'Zqsealedsheet';
  const sealedCells = 'Gantry\t9.9';
  const PAGE_3 = { kind: 'page', from: 3, to: 3 } as const;

  before(async () => {
    database = await createFreshDatabase();
    api = await startAiApi(database.url, (settings, db) => createAiExecution(settings, db, stub.fetch), { POII_AI_PROVIDER_DEFAULT: 'anthropic' });
    c = client(api.base);
    const me = (await c.get('/v1/me')).body;
    workspaceId = me.workspace.id;
    ownerId = me.actor.id;
    files.pdf = await file({
      title: 'Harbour report', mediaType: 'application/pdf', text: `${one}\n\n${three}`, madeBy: 'poii.pdf-text',
      parts: [
        { startChar: 0, endChar: one.length, state: 'read' },
        { startChar: one.length, endChar: one.length },
        { startChar: one.length + 2, endChar: one.length + 2 + three.length, state: 'read' },
      ],
    });
    files.workbook = await file({
      title: 'Prices', mediaType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', text: `${prices}\n\n${old}`, madeBy: 'poii.xlsx-text',
      parts: [
        { kind: 'sheet', number: 1, name: 'Prices', startChar: 0, endChar: prices.length, state: 'read', lineRuns: [[1, 2, 3]] },
        { kind: 'sheet', number: 2, name: 'Old prices', startChar: prices.length + 2, endChar: prices.length + 2 + old.length, state: 'read', lineRuns: [[4, 1, 1]] },
      ],
    });
    files.sealed = await file({
      title: 'Sealed prices', mediaType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', text: sealedCells, madeBy: 'poii.xlsx-text',
      aiAllowed: false,
      parts: [{ kind: 'sheet', number: 1, name: SEALED_SHEET, startChar: 0, endChar: sealedCells.length, state: 'read', lineRuns: [[7, 4, 1]] }],
    });
  });

  after(async () => {
    await api?.close();
    await database?.drop();
  });

  test('a candidate an AI drafts citing a PDF passage names its page; one from one sheet into another is dropped', async () => {
    const pdf = files.pdf;
    const found = await findDecisions(c, stub, pdf.sourceId, candidatesAnswer([
      { kind: 'fact', title: 'The quillon order is signed', quote: three, ...span(pdf.text, three) },
    ]));
    assert.equal(found.records.length, 1, JSON.stringify(found));
    const detail = RecordDetail.parse((await c.get(`/v1/records/${found.records[0]!.id}`)).body);
    assert.deepEqual([detail.reviewState, detail.statementMode], ['candidate', 'ai_extracted']);
    assert.deepEqual(Locator.parse(detail.evidence[0]!.locator).place, PAGE_3, 'worked out from the map');

    const w = files.workbook;
    const inside = 'Sprocket\t0.2';
    const across = `${inside}\n\n${old}`;
    const both = await findDecisions(c, stub, w.sourceId, candidatesAnswer([
      { kind: 'fact', title: 'A sprocket costs 0.2', quote: inside, ...span(w.text, inside) },
      { kind: 'fact', title: 'Across two sheets', quote: across, ...span(w.text, across) },
    ]));
    assert.deepEqual(both.records.map(r => r.title), ['A sprocket costs 0.2'], JSON.stringify(both));
    assert.ok(both.errors.some(e => e.includes('from one sheet into another')), JSON.stringify(both.errors));
    const cells = RecordDetail.parse((await c.get(`/v1/records/${both.records[0]!.id}`)).body);
    assert.deepEqual(cells.evidence[0]!.locator.place, { kind: 'sheet', sheet: 'Prices', range: 'B3:C3' });
  });

  test('an Ask POII answer names the place of a cited passage of a file, and of the passage items the turn sent', async () => {
    const pdf = files.pdf;
    const asked = await ask(api, c, stub, 'Is the quillon order signed?', pdf.sourceId, pdf.text, 'the invented quillon order is signed');
    const citation = asked.turn.answer!.statements[0]!.citations[0]!;
    assert.deepEqual([citation.sourceId, citation.available, citation.place], [pdf.sourceId, true, PAGE_3]);
    const pages = asked.turn.items.filter(i => i.sourceId === pdf.sourceId);
    assert.ok(pages.some(i => i.key === citation.itemKey), JSON.stringify(asked.turn.items));
    for (const item of pages) {
      const page = item.startChar! > one.length ? 3 : 1;
      assert.deepEqual([item.kind, item.place], ['passage', { kind: 'page', from: page, to: page }], JSON.stringify(item));
    }

    // A sheet's cells: the cited cell, and the block of cells of the passage it lies in (rows 1 to 3 from column B).
    const w = files.workbook;
    const cells = await ask(api, c, stub, 'What does a sprocket cost?', w.sourceId, w.text, 'Sprocket');
    const cell = cells.turn.answer!.statements[0]!.citations[0]!;
    assert.deepEqual([cell.sourceId, cell.place], [w.sourceId, { kind: 'sheet', sheet: 'Prices', range: 'B3' }]);
    const passage = cells.turn.items.find(i => i.key === cell.itemKey)!;
    assert.deepEqual(passage.place, { kind: 'sheet', sheet: 'Prices', range: 'B1:C3' }, JSON.stringify(passage));
    // A record found names no place, nor does anything of a text source (the chats themselves are text).
    for (const item of [...asked.turn.items, ...cells.turn.items].filter(i => i.kind === 'record' || ![pdf.sourceId, w.sourceId].includes(i.sourceId!))) {
      assert.equal('place' in item, false, JSON.stringify(item));
    }
  });

  test('a candidate a person proposes from an Ask POII answer names the page of the passage it quotes', async () => {
    const pdf = files.pdf;
    const id = await askAndPropose(api, c, stub, 'Is the quillon order signed?', pdf.sourceId, pdf.text, 'the invented quillon order is signed');
    const detail = RecordDetail.parse((await c.get(`/v1/records/${id}`)).body);
    assert.equal(detail.statementMode, 'ai_extracted');
    const [cited, answer] = detail.evidence;
    assert.deepEqual([cited!.sourceId, cited!.role, cited!.locator.place], [pdf.sourceId, 'primary', PAGE_3]);
    assert.equal(answer!.role, 'supporting');
    assert.equal('place' in answer!.locator, false, 'the chat is text: its answer names no place');
  });

  test('a share link names the page of a PDF citation; a never-send file’s place only when the link includes never-send material', async () => {
    const pdf = files.pdf;
    const id = await decision(pdf, 'The quillon order is signed', 'the invented quillon order is signed');
    const story = await guestRead(api.base, await share(c, { kind: 'story', targetId: id }));
    assert.equal(story.kind, 'story');
    if (story.kind !== 'story') return;
    assert.deepEqual(story.evidence.map(e => e.place), [PAGE_3]);

    const conversation = await guestRead(api.base, await share(c, { kind: 'conversation', targetId: pdf.sourceId }));
    assert.equal(conversation.kind, 'conversation');
    if (conversation.kind !== 'conversation') return;
    assert.deepEqual(conversation.marks.map(m => m.record.title), ['The quillon order is signed'], 'confirmed records only');
    assert.deepEqual(conversation.marks[0]!.spans.map(s => s.place), [PAGE_3]);

    const sealed = await decision(files.sealed, 'The gantry price is sealed', sealedCells);
    const refused = await c.post('/v1/share-links', { kind: 'story', targetId: sealed });
    assert.deepEqual([refused.status, refused.body.error], [409, 'share_never_send']);
    const picture = await guestRead(api.base, await share(c, { kind: 'picture' }));
    assert.equal(picture.kind, 'picture');
    if (picture.kind !== 'picture') return;
    assert.equal(picture.withheld, 1);
    assert.deepEqual(picture.decisions.map(d => [d.record.title, d.primaryEvidence?.place]), [['The quillon order is signed', PAGE_3]]);
    assert.ok(!JSON.stringify(picture).includes(SEALED_SHEET), 'nothing of the never-send file');
    const chosen = await guestRead(api.base, await share(c, { kind: 'picture', includeNeverSend: true }));
    assert.equal(chosen.kind, 'picture');
    if (chosen.kind !== 'picture') return;
    assert.equal(chosen.withheld, 0);
    assert.deepEqual(
      chosen.decisions.map(d => [d.record.title, d.primaryEvidence?.place]).sort(),
      [['The gantry price is sealed', { kind: 'sheet', sheet: SEALED_SHEET, range: 'D7:E7' }], ['The quillon order is signed', PAGE_3]],
      'the owner chose to include never-send material',
    );
  });

  test('the agent-instructions export names the place of a file’s citation, and nothing of a never-send file', async () => {
    const { run, agents } = await agentInstructions(api, c);
    const quillon = run.included.find(r => r.title === 'The quillon order is signed');
    assert.ok(quillon, JSON.stringify(run.included));
    assert.deepEqual(run.withheld.map(r => r.title), ['The gantry price is sealed']);
    const citation = agents.split('\n').find(l => l.startsWith(`Citation: record \`${quillon.recordId}\``));
    assert.ok(citation, agents);
    assert.match(citation, /· chars \d+–\d+ \(lines 3–3\) · page 3 · excerpt sha256 `[0-9a-f]{64}` · anchor exact ·/);
    assert.ok(agents.includes('\n- A citation of a file that is not text (a PDF, an office file) also names its place after its lines:'), 'how to read it');
    assert.ok(!agents.includes(SEALED_SHEET) && !agents.includes(sealedCells), 'nothing of the never-send file');
  });
});

// ----- snapshots, taken on the base of this change (before these places existed) -----------------------------------
// SNAPSHOT_ASK_TURN was taken on the base of the change that gave Ask POII citations and items their place.
const SNAPSHOT_ASK_TURN = '{"statements":[{"statementNo":1,"text":"The invented crane order is signed.","basis":"records","label":"source","citations":[{"citationNo":1,"itemKey":"M2","label":"source","recordId":null,"recordVersionNo":null,"sourceId":"<id1>","revisionId":"<id2>","revisionNo":1,"startChar":15,"endChar":50,"title":"Harbour notes","quote":"The invented crane order is signed.","available":true}]}],"items":[{"key":"M1","kind":"record","label":"confirmed","recordId":"<id3>","recordVersionNo":2,"sourceId":null,"revisionId":null,"startChar":null,"endChar":null,"revisionNo":null,"title":"The crane order is signed","available":true},{"key":"M2","kind":"passage","label":"source","recordId":null,"recordVersionNo":null,"sourceId":"<id1>","revisionId":"<id2>","startChar":15,"endChar":50,"revisionNo":1,"title":"Harbour notes","available":true}]}';
const SNAPSHOT_AI_EVIDENCE = '[{"id":"<id1>","sourceId":"<id2>","originalSourceId":"<id2>","sourceTitle":"Harbour notes","revisionId":"<id3>","revisionNo":1,"locator":{"endChar":93,"endLine":5,"excerpt":"The invented budget stays at 4.5 million.","startChar":52,"startLine":5,"revisionId":"<id3>","excerptSha256":"3aae54ced924ba1d816cd1c8db531ec3859e20a9cf9374ab3de45b36ae3023f0"},"role":"primary","anchorResult":"exact","available":true,"sourceAiAllowed":true}]';
const SNAPSHOT_ASK_EVIDENCE = '{"id":"<id1>","sourceId":"<id2>","originalSourceId":"<id2>","sourceTitle":"Harbour notes","revisionId":"<id3>","revisionNo":1,"locator":{"revisionId":"<id3>","startChar":15,"endChar":50,"startLine":3,"endLine":3,"excerpt":"The invented crane order is signed.","excerptSha256":"5b91e8a45441f1b787544df7814d37122e4e2cd5c32fbbc76dca94a803b247a3"},"role":"primary","anchorResult":"exact","available":true,"sourceAiAllowed":true}';
const SNAPSHOT_SHARED_STORY = '{"kind":"story","expiresAt":"<time>","withheld":0,"record":{"kind":"decision","title":"The crane order is signed","reviewState":"confirmed","lifecycleStatus":"unknown","statedRole":"owner","statementMode":"quoted","statedByDisplayName":"Owner","recordedAt":"<time>","effectiveAt":null,"effectiveAtStatus":"unknown","observedAt":null,"observedAtStatus":"not_applicable","body":"","timeConflicts":null,"rejectedAt":null,"rejectionReason":null},"evidence":[{"sourceTitle":"Harbour notes","revisionNo":1,"role":"primary","anchorResult":"exact","available":true,"startLine":3,"endLine":3,"excerpt":"The invented crane order is signed."}],"approvals":[{"approvedByDisplayName":"Owner","authority":"owner","approvedAt":"<time>","note":null}],"versions":[{"versionNo":1,"changeKind":"create","changedByDisplayName":"Owner","changedAt":"<time>","note":null},{"versionNo":2,"changeKind":"confirm","changedByDisplayName":"Owner","changedAt":"<time>","note":null}],"replaced":[],"replacedBy":[]}';
const SNAPSHOT_SHARED_CONVERSATION = '{"kind":"conversation","expiresAt":"<time>","withheld":0,"source":{"title":"Harbour notes","kind":"paste","mediaType":"text/plain","createdAt":"<time>"},"revision":{"revisionNo":1,"createdAt":"<time>","contentText":"Harbour notes\\n\\nThe invented crane order is signed.\\n\\nThe invented budget stays at 4.5 million.\\n"},"layout":{"kind":"document","format":"plain","blocks":[{"type":"paragraph","start":0,"end":13,"ranges":[[0,13]]},{"type":"paragraph","start":15,"end":50,"ranges":[[15,50]]},{"type":"paragraph","start":52,"end":93,"ranges":[[52,93]]}]},"marks":[{"record":{"kind":"decision","title":"The crane order is signed","reviewState":"confirmed","lifecycleStatus":"unknown","statedRole":"owner","statementMode":"quoted","statedByDisplayName":"Owner","recordedAt":"<time>","effectiveAt":null,"effectiveAtStatus":"unknown","observedAt":null,"observedAtStatus":"not_applicable","body":""},"approval":{"approvedByDisplayName":"Owner","authority":"owner","approvedAt":"<time>","note":null},"spans":[{"startChar":15,"endChar":50,"anchorResult":"exact","role":"primary"}]}]}';
const SNAPSHOT_SHARED_PICTURE = '{"kind":"picture","expiresAt":"<time>","withheld":0,"project":null,"decisions":[{"record":{"kind":"decision","title":"The crane order is signed","reviewState":"confirmed","lifecycleStatus":"unknown","statedRole":"owner","statementMode":"quoted","statedByDisplayName":"Owner","recordedAt":"<time>","effectiveAt":null,"effectiveAtStatus":"unknown","observedAt":null,"observedAtStatus":"not_applicable"},"approval":{"approvedByDisplayName":"Owner","authority":"owner","approvedAt":"<time>","note":null},"replaced":[],"primaryEvidence":{"sourceTitle":"Harbour notes","revisionNo":1,"role":"primary","anchorResult":"exact","available":true,"startLine":3,"endLine":3,"excerpt":"The invented crane order is signed."},"staleness":{"lastObservedAt":null,"label":"unknown"}}],"openQuestions":[]}';
const SNAPSHOT_AGENTS_BODY = 'f18492d1eaab6758a480841724d901776d5f9ef3f7b875fd8dcc9b0f44af381b';
