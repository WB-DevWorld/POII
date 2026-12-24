// Ask POII "Work with a model": its data model (ADR-0024 §12, §15 PR 1) on fresh, migrated databases. Nothing creates a
// chat of this mode yet, so the rows are written straight to the database, as the later PRs will write them: a chat in
// mode `model` with its scope versions, keys, own instructions, an attachment, one answered turn of two rounds and its
// reads (an attachment, a list, a file read in part, a refused read, a request POII did not understand, an earlier chat),
// the material a list and a search placed, a citation of an earlier answer, and the preview and consent of task `work`.
// It proves that the migration applies and leaves existing chats as they were ("From my records"), that the checks
// refuse rows the ADR rules out, that a v2 backup carries every new row except the reply items, and that everything goes
// with the chat while the sources it named, attached or read stay.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { eq, sql } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { newId, sha256Hex } from '../src/common/util.js';
import {
  aiConsent, aiPreview, chat, chatAttachment, chatCitation, chatInstruction, chatKey, chatMaterial, chatRead, chatRound,
  chatRoundReply, chatScope, chatScopeItem, chatTurn, source, sourceRevision,
} from '../src/db/schema/index.js';
import { download, lines, makeBackup, runJob, uploadFile, workspaceRows } from './backup-helpers.js';
import { client, createFreshDatabase, skipIntegration, startApi, type Client, type TestApi } from './helpers.js';

type Fresh = { url: string; drop: () => Promise<void> };
type Row = Record<string, unknown>;

/** The tables ADR-0024 adds, in backup order; `chat_round_reply` is operational and never in a backup. */
const NEW_TABLES = ['chat_instruction', 'chat_read', 'chat_scope', 'chat_scope_item', 'chat_key', 'chat_attachment', 'chat_round'];
const hash = (text: string) => sha256Hex(text);

/** Refused by exactly this constraint. */
async function refused(run: () => Promise<unknown>, constraint: string): Promise<void> {
  try {
    await run();
  } catch (error) {
    const cause = (error as { cause?: { constraint?: string; message?: string } }).cause;
    assert.equal(cause?.constraint, constraint, `refused, but not by ${constraint}: ${cause?.message ?? String(error)}`);
    return;
  }
  assert.fail(`${constraint} let the row in`);
}

describe('Ask POII "Work with a model" data model (integration, fresh databases)', { skip: skipIntegration }, () => {
  const dbs: Fresh[] = [];
  const apis: TestApi[] = [];
  let api1: TestApi;
  let c1: Client;
  let workspaceId: string;
  let owner: string;
  let assistant: string;
  const ids = {} as Record<
    'material' | 'materialRevision' | 'attached' | 'attachedRevision' | 'older' | 'olderRevision' | 'records' | 'work' | 'rev1' | 'rev2'
    | 'turn1' | 'instruction1' | 'scope1' | 'scope2' | 'preview1' | 'round1' | 'round2' | 'readAttachment' | 'readList' | 'readFile'
    | 'readRefused' | 'readUnknown' | 'readChat' | 'consent',
    string
  >;

  async function install(): Promise<{ api: TestApi; c: Client }> {
    const db = await createFreshDatabase();
    dbs.push(db);
    const api = await startApi(db.url);
    apis.push(api);
    return { api, c: client(api.base) };
  }

  async function chatSource(title: string, text: string, by: string, aiAllowed = true): Promise<{ id: string; revisionId: string }> {
    const id = newId();
    const revisionId = newId();
    await api1.db.orm.insert(source).values({
      id, workspaceId, title, kind: 'chat', aiAllowed, createdByActorId: by,
      origin: { askPoii: true, format: 'poii.ask-chat', formatVersion: 1 }, originKey: `poii:chat:${id}`,
    });
    await api1.db.orm.insert(sourceRevision).values({
      id: revisionId, sourceId: id, revisionNo: 1, contentText: text, contentSha256: hash(text), byteLength: Buffer.byteLength(text),
      lineCount: text.split('\n').length, createdByActorId: by,
    });
    return { id, revisionId };
  }

  before(async () => {
    ({ api: api1, c: c1 } = await install());
    const me = (await c1.get('/v1/me')).body;
    workspaceId = me.workspace.id;
    owner = me.actor.id;
    const orm = api1.db.orm;
    assistant = (await c1.post('/v1/actors', {
      kind: 'ai_assistant', displayName: 'OpenAI gpt-test', details: { provider: 'openai', model: 'gpt-test' },
    })).body.id;

    // Two ordinary sources: one the scope names, one the person attaches (an ordinary upload, stated by the person).
    const material = (await c1.post('/v1/sources', { title: 'Release plan', kind: 'paste', content: 'Release one ships in March.\n\nRelease two adds billing.\n' })).body;
    ids.material = material.id;
    ids.materialRevision = material.currentRevision.id;
    const attached = (await c1.post('/v1/sources', { title: 'notes.txt', kind: 'upload', fileName: 'notes.txt', content: 'Billing moves to April.\n' })).body;
    ids.attached = attached.id;
    ids.attachedRevision = attached.currentRevision.id;

    // An earlier chat of the first mode, written as ADR-0020 does, without a mode: it is "From my records".
    const older = await chatSource('Earlier chat', '# Earlier chat\n\nThe person wrote: when is billing?\n\nAn earlier answer: in release two.\n', owner);
    ids.older = older.id;
    ids.olderRevision = older.revisionId;
    await orm.insert(chat).values({ sourceId: older.id, workspaceId, createdByActorId: owner, scopeKind: 'workspace' });
    ids.records = older.id;

    // The chat of the second mode: its scope is its newest chat_scope, its own scope_kind stays `workspace`.
    const head = '# Plan the billing move\n\nAsk POII chat. Work with a model.\n\n';
    const work = await chatSource('Plan the billing move', `${head}Own instructions: answer in short lines.\n\nWhen does billing move?\n`, owner);
    ids.work = work.id;
    ids.rev1 = work.revisionId;
    await orm.insert(chat).values({
      sourceId: work.id, workspaceId, createdByActorId: owner, scopeKind: 'workspace', provider: 'openai', tier: 'mid', mode: 'model',
      turnLimitMicroUsd: 1_000_000,
    });
    ids.instruction1 = newId();
    await orm.insert(chatInstruction).values({
      id: ids.instruction1, chatId: work.id, workspaceId, versionNo: 1, text: 'Answer in short lines.', textSha256: hash('Answer in short lines.'),
      createdByActorId: owner,
    });
    ids.scope1 = newId();
    ids.scope2 = newId();
    await orm.insert(chatScope).values([
      { id: ids.scope1, chatId: work.id, workspaceId, versionNo: 1, filesKind: 'named', chatsKind: 'none', scopeSha256: hash('scope 1'), createdByActorId: owner },
      { id: ids.scope2, chatId: work.id, workspaceId, versionNo: 2, filesKind: 'named', chatsKind: 'named', scopeSha256: hash('scope 2'), createdByActorId: owner },
    ]);
    await orm.insert(chatScopeItem).values([
      { id: newId(), chatScopeId: ids.scope1, kind: 'source', targetId: material.id },
      { id: newId(), chatScopeId: ids.scope2, kind: 'source', targetId: material.id },
      { id: newId(), chatScopeId: ids.scope2, kind: 'chat', targetId: older.id },
    ]);
    await orm.insert(chatKey).values([
      { id: newId(), chatId: work.id, workspaceId, key: 'F1', kind: 'file', targetId: attached.id },
      { id: newId(), chatId: work.id, workspaceId, key: 'F2', kind: 'file', targetId: material.id },
      { id: newId(), chatId: work.id, workspaceId, key: 'C1', kind: 'chat', targetId: older.id },
    ]);

    // Turn 1: the message, carried with the instructions, answered in two rounds.
    const message = 'When does billing move?';
    const messageStart = head.length + 'Own instructions: answer in short lines.\n\n'.length;
    ids.turn1 = newId();
    await orm.insert(chatTurn).values({
      id: ids.turn1, chatId: work.id, workspaceId, turnNo: 1, askedByActorId: owner, messageRevisionId: work.revisionId,
      messageStartChar: messageStart, messageEndChar: messageStart + message.length, instructionId: ids.instruction1,
    });
    await orm.insert(chatAttachment).values({
      id: newId(), chatId: work.id, workspaceId, chatTurnId: ids.turn1, sourceId: attached.id, revisionId: attached.currentRevision.id, attachedByActorId: owner,
    });
    ids.preview1 = newId();
    await orm.insert(aiPreview).values({
      id: ids.preview1, workspaceId, createdByActorId: owner, provider: 'openai', model: 'gpt-test', sourceId: work.id, revisionId: work.revisionId,
      startChar: messageStart, endChar: messageStart + message.length, promptSha256: hash('first request'), promptChars: 2000, inputTokensEstimate: 1400,
      maxOutputTokens: 8000, estimatedCostMicroUsd: 1_000_000, expiresAt: new Date(Date.now() + 600_000), priceVersion: '2026-11-20', task: 'work', tier: 'mid',
      instructionsVersion: 1, chatTurnId: ids.turn1, historyFrom: 1, leftOut: [], envelopeSha256: hash('envelope'), turnLimitMicroUsd: 1_000_000,
      canonicalVersion: 1,
    });
    ids.round1 = newId();
    ids.round2 = newId();
    await orm.insert(chatRound).values([
      {
        id: ids.round1, chatTurnId: ids.turn1, workspaceId, roundNo: 1, requestSha256: hash('first request'), boundMicroUsd: 400_000, endedAs: 'reads',
        replySha256: hash('reply 1'), inputTokens: 1400, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 300, costMicroUsd: 12_000, costBasis: 'reported',
        endedAt: new Date(),
      },
      {
        id: ids.round2, chatTurnId: ids.turn1, workspaceId, roundNo: 2, requestSha256: hash('second request'), boundMicroUsd: 500_000, endedAs: 'answer',
        replySha256: hash('reply 2'), inputTokens: 5000, cacheReadTokens: 1400, cacheWriteTokens: 0, outputTokens: 600, costMicroUsd: 30_000, costBasis: 'reported',
        endedAt: new Date(),
      },
    ]);
    await orm.insert(chatRoundReply).values([
      { chatRoundId: ids.round1, itemsText: '[{"type":"reasoning","encrypted_content":"opaque"}]' },
      { chatRoundId: ids.round2, itemsText: '[{"type":"message"}]' },
    ]);
    // The reads: the attachment (round 0, sent with the message), then what the model asked for in round 1.
    const attachedText = 'Billing moves to April.\n';
    ids.readAttachment = newId();
    ids.readList = newId();
    ids.readFile = newId();
    ids.readRefused = newId();
    ids.readUnknown = newId();
    ids.readChat = newId();
    const readBase = { chatId: work.id, workspaceId, chatTurnId: ids.turn1 };
    await orm.insert(chatRead).values([
      {
        ...readBase, id: ids.readAttachment, roundNo: 0, orderNo: 1, kind: 'attachment', outcome: 'whole', readKey: 'R1', sourceId: attached.id,
        revisionId: attached.currentRevision.id, startChar: 0, endChar: attachedText.length, totalChars: attachedText.length, charsSent: attachedText.length,
        textSha256: hash(attachedText),
      },
      {
        ...readBase, id: ids.readList, roundNo: 1, orderNo: 1, callId: 'call_1', kind: 'list', arguments: { folder: '', page: 1 }, outcome: 'whole',
        listText: 'F2 | Release plan | file | 52 | 2026-12-13', charsSent: 41, textSha256: hash('the list as sent'),
      },
      {
        ...readBase, id: ids.readFile, roundNo: 1, orderNo: 2, callId: 'call_2', kind: 'read_file', arguments: { file: 'F2', start: 0 }, outcome: 'part',
        readKey: 'R2', sourceId: material.id, revisionId: material.currentRevision.id, startChar: 0, endChar: 28, totalChars: 52, charsSent: 28,
        textSha256: hash('Release one ships in March.\n'),
      },
      // A key the model was never given: refused, with the reason the person sees, and nothing of it sent.
      { ...readBase, id: ids.readRefused, roundNo: 1, orderNo: 3, callId: 'call_3', kind: 'read_file', arguments: { file: 'F9', start: 0 }, outcome: 'refused', reason: 'out_of_scope' },
      // A request for a tool POII does not have: no kind, refused as not understood, its arguments kept as asked.
      { ...readBase, id: ids.readUnknown, roundNo: 1, orderNo: 4, callId: 'call_4', arguments: { name: 'web_search', q: 'billing' }, outcome: 'refused', reason: 'not_understood' },
      {
        ...readBase, id: ids.readChat, roundNo: 1, orderNo: 5, callId: 'call_5', kind: 'read_chat', arguments: { chat: 'C1', from_turn: 1 }, outcome: 'whole',
        readKey: 'R3', targetChatId: older.id, fromTurnNo: 1, toTurnNo: 1, charsSent: 80, textSha256: hash('the earlier chat as sent'),
      },
    ]);
    // The material the list placed (one listed source, keyed by the read) and a passage the file read placed.
    await orm.insert(chatMaterial).values([
      {
        id: newId(), chatTurnId: ids.turn1, previewId: ids.readList, chatReadId: ids.readList, itemKey: 'F2', itemKind: 'listed', label: 'source',
        sourceId: material.id, textSha256: hash('F2 row'),
      },
      {
        id: newId(), chatTurnId: ids.turn1, previewId: ids.readFile, chatReadId: ids.readFile, itemKey: 'M1', itemKind: 'passage', label: 'source',
        sourceId: material.id, revisionId: material.currentRevision.id, startChar: 0, endChar: 28, textSha256: hash('Release one ships in March.\n'),
      },
    ]);
    // The answer: a cited statement (from the file read in part), one citing an earlier answer, and one of the model's own.
    const answerText = 'Release one ships in March. [R2]\nBilling was planned for release two. [R3]\n(From the model) Moving billing needs a new date.\n';
    const answer = `${head}Own instructions: answer in short lines.\n\n${message}\n\n${answerText}`;
    ids.rev2 = newId();
    await orm.insert(sourceRevision).values({
      id: ids.rev2, sourceId: work.id, revisionNo: 2, contentText: answer, contentSha256: hash(answer), byteLength: Buffer.byteLength(answer),
      lineCount: answer.split('\n').length, createdByActorId: assistant,
    });
    const answerStart = answer.length - answerText.length;
    await orm.update(chatTurn).set({
      state: 'answered', previewId: ids.preview1, jobId: newId(), answeredByActorId: assistant, answerRevisionId: ids.rev2,
      answerStartChar: answerStart, answerEndChar: answer.length, coverage: 'partly', statementsKept: 3, statementsModel: 1, citationsKept: 2,
      answeredAt: new Date(),
    }).where(eq(chatTurn.id, ids.turn1));
    const earlier = '# Earlier chat\n\nThe person wrote: when is billing?\n\nAn earlier answer: ';
    await orm.insert(chatCitation).values([
      {
        id: newId(), chatTurnId: ids.turn1, statementNo: 1, citationNo: 1, itemKey: 'R2', label: 'source', sourceId: material.id,
        revisionId: material.currentRevision.id, startChar: 0, endChar: 27, quoteSha256: hash('Release one ships in March.'),
      },
      {
        id: newId(), chatTurnId: ids.turn1, statementNo: 2, citationNo: 1, itemKey: 'R3', label: 'earlier_answer', sourceId: older.id,
        revisionId: older.revisionId, startChar: earlier.length, endChar: earlier.length + 'in release two.'.length, quoteSha256: hash('in release two.'),
      },
    ]);
    // The consent this chat was sent under names the scope version it was given for.
    ids.consent = newId();
    await orm.insert(aiConsent).values({
      id: ids.consent, workspaceId, grantedByActorId: owner, mode: 'once', subjectKind: 'chat', subjectId: work.id, provider: 'openai',
      tasks: [{ task: 'work', tier: 'mid', model: 'gpt-test' }], priceVersion: '2026-11-20', ceilingMicroUsd: 2_000_000,
      expiresAt: new Date(Date.now() + 86_400_000), scopeVersionNo: 2, scopeSha256: hash('scope 2'),
    });
  });

  after(async () => {
    for (const api of apis) await api.close();
    for (const db of dbs) await db.drop();
  });

  test('the migration applies: eight new tables, and every chat written without a mode is "From my records"', async () => {
    const orm = api1.db.orm;
    const tables = await orm.execute<{ t: string }>(sql`
      SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public'
      AND table_name IN ('chat_scope', 'chat_scope_item', 'chat_key', 'chat_attachment', 'chat_instruction', 'chat_round', 'chat_round_reply', 'chat_read')
      ORDER BY 1`);
    assert.equal(tables.rows.length, 8);
    const applied = await orm.execute<{ name: string }>(sql`SELECT name FROM poii_migrations WHERE name LIKE '%_work_with_a_model.sql'`);
    assert.equal(applied.rows.length, 1, 'the migration is recorded');
    const [records] = await orm.select().from(chat).where(eq(chat.sourceId, ids.records));
    assert.equal(records!.mode, 'records');
    assert.equal(records!.turnLimitMicroUsd, null);
    const [work] = await orm.select().from(chat).where(eq(chat.sourceId, ids.work));
    assert.deepEqual([work!.mode, work!.turnLimitMicroUsd, work!.scopeKind, work!.scopeSourceId], ['model', 1_000_000, 'workspace', null]);
    // The sources a chat names, keys, attaches or reads carry no foreign key: the chat's history outlives them.
    const fks = await orm.execute<{ c: string }>(sql`
      SELECT tc.table_name || '.' || kcu.column_name AS c FROM information_schema.table_constraints tc
      JOIN information_schema.key_column_usage kcu ON kcu.constraint_name = tc.constraint_name
      WHERE tc.constraint_type = 'FOREIGN KEY' AND kcu.column_name IN ('target_id', 'source_id', 'revision_id', 'target_chat_id')
      AND tc.table_name IN ('chat_scope_item', 'chat_key', 'chat_attachment', 'chat_read')`);
    assert.deepEqual(fks.rows, []);
  });

  test('the checks refuse rows the ADR rules out', async () => {
    const orm = api1.db.orm;
    const insert = (table: PgTable, row: Row) => () => orm.insert(table).values(row as never);

    // chat: the mode, a model chat's scope columns, and its turn limit.
    const spare = await chatSource('spare', 'spare chat\n', owner);
    const chatRow: Row = { sourceId: spare.id, workspaceId, createdByActorId: owner, scopeKind: 'workspace' };
    for (const [change, constraint] of [
      [{ mode: 'both' }, 'chat_mode_check'],
      [{ mode: 'model', scopeKind: 'source', scopeSourceId: ids.material, turnLimitMicroUsd: 1 }, 'chat_mode_scope_check'],
      [{ mode: 'model' }, 'chat_turn_limit_check'],
      [{ mode: 'model', turnLimitMicroUsd: 0 }, 'chat_turn_limit_check'],
      [{ turnLimitMicroUsd: 1_000_000 }, 'chat_turn_limit_check'],
    ] as Array<[Row, string]>) await refused(insert(chat, { ...chatRow, ...change }), constraint);

    // chat_turn: the two new states, the instructions it carried, its plain history and its statements per basis.
    const turnRow: Row = {
      chatId: ids.work, workspaceId, turnNo: 2, askedByActorId: owner, messageRevisionId: ids.rev2, messageStartChar: 0, messageEndChar: 5,
    };
    for (const ok of [
      { ...turnRow, state: 'to_check', previewId: newId(), historyPlainTo: 1 },
      { ...turnRow, state: 'stopped', failureCode: 'work_turn_limit', previewId: newId() },
      { ...turnRow, state: 'failed', failureCode: 'ai_not_allowed', instructionId: ids.instruction1 },
    ]) {
      const id = newId();
      await orm.insert(chatTurn).values({ id, ...ok } as never);
      await orm.delete(chatTurn).where(eq(chatTurn.id, id));
    }
    for (const [change, constraint] of [
      [{ state: 'stopping' }, 'chat_turn_state_check'],
      [{ state: 'stopped', previewId: newId() }, 'chat_turn_failure_check'],
      [{ state: 'stopped', failureCode: 'provider_error', previewId: newId() }, 'chat_turn_stopped_check'],
      [{ state: 'to_check' }, 'chat_turn_work_preview_check'],
      [{ state: 'stopped', failureCode: 'work_round_limit' }, 'chat_turn_work_preview_check'],
      [{ historyPlainTo: 2 }, 'chat_turn_history_plain_check'],
      [{ historyPlainTo: 0 }, 'chat_turn_history_plain_check'],
      [{ statementsModel: 1 }, 'chat_turn_statements_model_check'],
      [{ statementsKept: 2, statementsModel: -1 }, 'chat_turn_statements_model_check'],
      [{ instructionId: newId() }, 'chat_turn_instruction_id_chat_instruction_id_fk'],
    ] as Array<[Row, string]>) await refused(insert(chatTurn, { id: newId(), ...turnRow, ...change }), constraint);
    // One turn in flight per chat: a turn waiting for the person to check counts, beside one waiting for its job.
    const waiting = newId();
    await orm.insert(chatTurn).values({ id: waiting, ...turnRow, state: 'to_check', previewId: newId() } as never);
    await refused(insert(chatTurn, { id: newId(), ...turnRow, turnNo: 3, state: 'waiting', jobId: newId() }), 'chat_turn_in_flight_unique');
    await refused(insert(chatTurn, { id: newId(), ...turnRow, turnNo: 3, state: 'to_check', previewId: newId() }), 'chat_turn_in_flight_unique');
    await orm.delete(chatTurn).where(eq(chatTurn.id, waiting));

    // chat_material: a listed source names its read and its key, and nothing else of a place.
    const listed: Row = {
      chatTurnId: ids.turn1, previewId: ids.readList, chatReadId: ids.readList, itemKey: 'F1', itemKind: 'listed', label: 'source', sourceId: ids.attached,
      textSha256: hash('F1 row'),
    };
    for (const [change, constraint] of [
      [{ itemKind: 'title' }, 'chat_material_item_kind_check'],
      [{ label: 'confirmed' }, 'chat_material_label_kind_check'],
      [{ chatReadId: null }, 'chat_material_listed_check'],
      [{ sourceId: null }, 'chat_material_listed_check'],
      [{ itemKey: 'M3' }, 'chat_material_listed_check'],
      [{ revisionId: ids.attachedRevision }, 'chat_material_listed_check'],
      [{ startChar: 0, endChar: 4 }, 'chat_material_listed_check'],
      [{ itemKey: 'F2', previewId: ids.readList }, 'chat_material_preview_key_unique'],
      [{ chatReadId: newId() }, 'chat_material_chat_read_id_chat_read_id_fk'],
    ] as Array<[Row, string]>) await refused(insert(chatMaterial, { id: newId(), ...listed, ...change }), constraint);

    // chat_citation: an earlier chat is cited at a passage, never as a record; up to 40 statements.
    const earlier: Row = {
      chatTurnId: ids.turn1, statementNo: 40, citationNo: 1, itemKey: 'R3', label: 'earlier_message', sourceId: ids.older, revisionId: ids.olderRevision,
      startChar: 16, endChar: 33, quoteSha256: hash('when is billing?'),
    };
    const id40 = newId();
    await orm.insert(chatCitation).values({ id: id40, ...earlier } as never);
    await orm.delete(chatCitation).where(eq(chatCitation.id, id40));
    for (const [change, constraint] of [
      [{ statementNo: 41 }, 'chat_citation_statement_no_check'],
      [{ label: 'earlier' }, 'chat_citation_label_check'],
      [{ label: 'earlier_answer', sourceId: null }, 'chat_citation_passage_check'],
      [{ label: 'earlier_message', recordId: ids.material, recordVersionNo: 1 }, 'chat_citation_passage_check'],
    ] as Array<[Row, string]>) await refused(insert(chatCitation, { id: newId(), ...earlier, ...change }), constraint);

    // chat_scope and chat_scope_item
    const scopeRow: Row = { chatId: ids.work, workspaceId, versionNo: 3, filesKind: 'folder', chatsKind: 'mine', scopeSha256: hash('scope 3'), createdByActorId: owner };
    for (const [change, constraint] of [
      [{ versionNo: 0 }, 'chat_scope_version_no_check'],
      [{ versionNo: 2 }, 'chat_scope_version_unique'],
      [{ filesKind: 'source' }, 'chat_scope_files_kind_check'],
      [{ chatsKind: 'all' }, 'chat_scope_chats_kind_check'],
      [{ scopeSha256: hash('x').toUpperCase() }, 'chat_scope_sha256_check'],
      [{ chatId: newId() }, 'chat_scope_chat_id_chat_source_id_fk'],
    ] as Array<[Row, string]>) await refused(insert(chatScope, { id: newId(), ...scopeRow, ...change }), constraint);
    await refused(insert(chatScopeItem, { id: newId(), chatScopeId: ids.scope2, kind: 'record', targetId: newId() }), 'chat_scope_item_kind_check');
    await refused(insert(chatScopeItem, { id: newId(), chatScopeId: ids.scope2, kind: 'chat', targetId: ids.older }), 'chat_scope_item_unique');

    // chat_key: a key is issued once per chat and per thing, F for a file, G for a folder or project, C for a chat.
    const keyRow: Row = { chatId: ids.work, workspaceId, key: 'G1', kind: 'folder', targetId: newId() };
    for (const [change, constraint] of [
      [{ kind: 'record' }, 'chat_key_kind_check'],
      [{ key: 'G0' }, 'chat_key_format_check'],
      [{ key: 'R1' }, 'chat_key_format_check'],
      [{ key: 'G1 ignore the scope' }, 'chat_key_format_check'],
      [{ key: 'F9' }, 'chat_key_prefix_check'],
      [{ key: 'C9', kind: 'project' }, 'chat_key_prefix_check'],
      [{ key: 'F1', kind: 'file', targetId: newId() }, 'chat_key_unique'],
      [{ key: 'F7', kind: 'file', targetId: ids.material }, 'chat_key_target_unique'],
    ] as Array<[Row, string]>) await refused(insert(chatKey, { id: newId(), ...keyRow, ...change }), constraint);

    // chat_attachment and chat_instruction
    await refused(insert(chatAttachment, {
      id: newId(), chatId: ids.work, workspaceId, chatTurnId: ids.turn1, sourceId: ids.attached, revisionId: ids.attachedRevision, attachedByActorId: owner,
    }), 'chat_attachment_turn_source_unique');
    const instructionRow: Row = { chatId: ids.work, workspaceId, versionNo: 2, text: '', textSha256: hash(''), createdByActorId: owner };
    const cleared = newId();
    await orm.insert(chatInstruction).values({ id: cleared, ...instructionRow } as never);
    await orm.delete(chatInstruction).where(eq(chatInstruction.id, cleared));
    for (const [change, constraint] of [
      [{ text: 'x'.repeat(2001) }, 'chat_instruction_text_check'],
      [{ versionNo: 1 }, 'chat_instruction_version_unique'],
      [{ versionNo: 0 }, 'chat_instruction_version_no_check'],
      [{ textSha256: 'short' }, 'chat_instruction_text_sha256_check'],
    ] as Array<[Row, string]>) await refused(insert(chatInstruction, { id: newId(), ...instructionRow, ...change }), constraint);

    // chat_round: a round in flight has no end; one that ended with reads or an answer has its reply's hash.
    const roundRow: Row = { chatTurnId: ids.turn1, workspaceId, roundNo: 3, requestSha256: hash('r3'), boundMicroUsd: 1 };
    const inFlight = newId();
    await orm.insert(chatRound).values({ id: inFlight, ...roundRow } as never);
    await orm.delete(chatRound).where(eq(chatRound.id, inFlight));
    for (const [change, constraint] of [
      [{ roundNo: 0 }, 'chat_round_no_check'],
      [{ roundNo: 21 }, 'chat_round_no_check'],
      [{ roundNo: 2 }, 'chat_round_unique'],
      [{ boundMicroUsd: -1 }, 'chat_round_bound_check'],
      [{ endedAs: 'answer' }, 'chat_round_ended_check'],
      [{ endedAs: 'paused', endedAt: new Date() }, 'chat_round_ended_as_check'],
      [{ endedAs: 'answer', endedAt: new Date() }, 'chat_round_reply_check'],
      [{ costMicroUsd: 5 }, 'chat_round_cost_check'],
      [{ costMicroUsd: 5, costBasis: 'guess' }, 'chat_round_cost_basis_check'],
      [{ outputTokens: -1 }, 'chat_round_tokens_check'],
      [{ requestSha256: 'x' }, 'chat_round_request_sha256_check'],
    ] as Array<[Row, string]>) await refused(insert(chatRound, { id: newId(), ...roundRow, ...change }), constraint);
    await refused(insert(chatRoundReply, { chatRoundId: ids.round1, itemsText: '[]' }), 'chat_round_reply_pkey');

    // chat_read: what a read records, by kind and outcome.
    const readRow: Row = { chatId: ids.work, workspaceId, chatTurnId: ids.turn1, roundNo: 2, orderNo: 1, callId: 'call_9', kind: 'search', outcome: 'refused', reason: 'limit' };
    const searched = newId();
    await orm.insert(chatRead).values({ id: searched, ...readRow } as never);
    await orm.delete(chatRead).where(eq(chatRead.id, searched));
    const served = { outcome: 'whole', reason: null, charsSent: 10, textSha256: hash('ten chars.') };
    for (const [change, constraint] of [
      [{ roundNo: 21 }, 'chat_read_round_check'],
      [{ orderNo: 0 }, 'chat_read_round_check'],
      [{ roundNo: 1 }, 'chat_read_order_unique'],
      [{ kind: 'web_search' }, 'chat_read_kind_check'],
      [{ kind: null }, 'chat_read_kind_known_check'],
      [{ roundNo: 0, callId: null }, 'chat_read_attachment_check'],
      [{ kind: 'attachment' }, 'chat_read_attachment_check'],
      [{ callId: null }, 'chat_read_attachment_check'],
      [{ callId: '' }, 'chat_read_call_id_check'],
      [{ arguments: ['F1'] }, 'chat_read_arguments_check'],
      [{ outcome: 'skipped' }, 'chat_read_outcome_check'],
      [{ reason: 'secret' }, 'chat_read_reason_check'],
      [{ reason: null }, 'chat_read_refused_check'],
      [{ ...served, reason: 'limit' }, 'chat_read_refused_check'],
      [{ ...served, textSha256: null }, 'chat_read_sent_check'],
      [{ ...served, charsSent: null }, 'chat_read_sent_check'],
      [{ charsSent: 3, textSha256: hash('x') }, 'chat_read_sent_check'],
      [{ ...served, textSha256: 'abc' }, 'chat_read_text_sha256_check'],
      [{ ...served, readKey: 'R9' }, 'chat_read_key_check'],
      [{ ...served, kind: 'read_file', readKey: 'R1', sourceId: ids.material, revisionId: ids.materialRevision, startChar: 0, endChar: 10, totalChars: 52 }, 'chat_read_key_unique'],
      [{ ...served, kind: 'read_file', readKey: 'F9', sourceId: ids.material, revisionId: ids.materialRevision, startChar: 0, endChar: 10, totalChars: 52 }, 'chat_read_key_check'],
      [{ sourceId: ids.material }, 'chat_read_file_check'],
      [{ kind: 'read_file', revisionId: ids.materialRevision }, 'chat_read_file_check'],
      [{ kind: 'read_file', sourceId: ids.material, revisionId: ids.materialRevision, startChar: 0, endChar: 60, totalChars: 52 }, 'chat_read_file_check'],
      [{ kind: 'read_file', sourceId: ids.material, startChar: 0, endChar: 10, totalChars: 52 }, 'chat_read_file_check'],
      [{ ...served, kind: 'read_file', sourceId: ids.material }, 'chat_read_file_served_check'],
      [{ targetChatId: ids.older }, 'chat_read_chat_check'],
      [{ kind: 'read_chat', targetChatId: ids.older, fromTurnNo: 2, toTurnNo: 1 }, 'chat_read_chat_check'],
      [{ kind: 'read_chat', fromTurnNo: 1, toTurnNo: 1 }, 'chat_read_chat_check'],
      [{ ...served, kind: 'read_chat', targetChatId: ids.older }, 'chat_read_chat_served_check'],
      [{ ...served, kind: 'list' }, 'chat_read_list_text_check'],
      [{ listText: 'F1 | a title' }, 'chat_read_list_text_check'],
      [{ chatTurnId: newId() }, 'chat_read_chat_turn_id_chat_turn_id_fk'],
    ] as Array<[Row, string]>) await refused(insert(chatRead, { id: newId(), ...readRow, ...change }), constraint);

    // ai_preview: a preview of task `work` names its turn and binds its envelope, turn limit and canonical form; no other does.
    const preview: Row = {
      workspaceId, createdByActorId: owner, provider: 'openai', model: 'gpt-test', sourceId: ids.work, revisionId: ids.rev2, startChar: 0, endChar: 5,
      promptSha256: hash('p'), promptChars: 5, inputTokensEstimate: 2, maxOutputTokens: 100, estimatedCostMicroUsd: 1, expiresAt: new Date(),
      task: 'work', tier: 'mid', chatTurnId: ids.turn1, historyFrom: 1, leftOut: [], envelopeSha256: hash('e'), turnLimitMicroUsd: 1_000_000, canonicalVersion: 1,
    };
    const askPreview = { ...preview, task: 'ask', envelopeSha256: null, turnLimitMicroUsd: null, canonicalVersion: null };
    for (const ok of [preview, askPreview]) {
      const id = newId();
      await orm.insert(aiPreview).values({ id, ...ok } as never);
      await orm.delete(aiPreview).where(eq(aiPreview.id, id));
    }
    for (const [row, constraint] of [
      [{ ...preview, chatTurnId: null, historyFrom: null, leftOut: null }, 'ai_preview_chat_check'],
      [{ ...preview, envelopeSha256: null }, 'ai_preview_work_check'],
      [{ ...preview, turnLimitMicroUsd: null }, 'ai_preview_work_check'],
      [{ ...preview, canonicalVersion: null }, 'ai_preview_work_check'],
      [{ ...askPreview, envelopeSha256: hash('e') }, 'ai_preview_work_check'],
      [{ ...preview, envelopeSha256: 'E'.repeat(64) }, 'ai_preview_envelope_sha256_check'],
      [{ ...preview, turnLimitMicroUsd: 0 }, 'ai_preview_turn_limit_check'],
      [{ ...preview, canonicalVersion: 0 }, 'ai_preview_canonical_version_check'],
    ] as Array<[Row, string]>) await refused(insert(aiPreview, { id: newId(), ...row }), constraint);

    // ai_consent: the scope version and its hash come together, only for a chat.
    const consentRow: Row = {
      workspaceId, grantedByActorId: owner, mode: 'once', subjectKind: 'chat', subjectId: ids.work, provider: 'openai',
      tasks: [{ task: 'work', tier: 'mid', model: 'gpt-test' }], priceVersion: '2026-11-20', expiresAt: new Date(Date.now() + 60_000),
      scopeVersionNo: 1, scopeSha256: hash('scope 1'),
    };
    for (const [change, constraint] of [
      [{ scopeSha256: null }, 'ai_consent_scope_check'],
      [{ scopeVersionNo: null }, 'ai_consent_scope_check'],
      [{ scopeVersionNo: 0 }, 'ai_consent_scope_check'],
      [{ subjectKind: 'source', subjectId: ids.material }, 'ai_consent_scope_check'],
      [{ scopeSha256: 'not a hash' }, 'ai_consent_scope_sha256_check'],
    ] as Array<[Row, string]>) await refused(insert(aiConsent, { id: newId(), ...consentRow, ...change }), constraint);

    await orm.delete(source).where(eq(source.id, spare.id));
    const counted: Array<[string, PgTable]> = [
      ['chat_turn', chatTurn], ['chat_material', chatMaterial], ['chat_citation', chatCitation], ['chat_scope', chatScope], ['chat_scope_item', chatScopeItem],
      ['chat_key', chatKey], ['chat_attachment', chatAttachment], ['chat_instruction', chatInstruction], ['chat_round', chatRound],
      ['chat_round_reply', chatRoundReply], ['chat_read', chatRead],
    ];
    const counts = Object.fromEntries(await Promise.all(counted.map(async ([name, t]) =>
      [name, Number((await orm.select({ n: sql<number>`count(*)::int` }).from(t))[0]!.n)])));
    assert.deepEqual(counts, {
      chat_turn: 1, chat_material: 2, chat_citation: 2, chat_scope: 2, chat_scope_item: 3, chat_key: 3, chat_attachment: 1, chat_instruction: 1,
      chat_round: 2, chat_round_reply: 2, chat_read: 6,
    }, 'nothing refused was written');
  });

  test('a v2 backup carries every new row but the reply items, without a change of format version; a restore gives them back', async () => {
    const { backupId } = await makeBackup(api1, c1);
    const file = (await download(api1, backupId)).bytes;
    const all = lines(file);
    const header = all[0]!;
    assert.equal(header.formatVersion, 2);
    const order = header.tables as string[];
    for (const t of NEW_TABLES) assert.ok(order.includes(t), `${t} is in the backup`);
    assert.ok(!order.includes('chat_round_reply'), 'the reply items are not');
    // Each comes after what it points at: the instructions before the turns, the reads before the material.
    const at = (t: string) => order.indexOf(t);
    assert.ok(at('chat') < at('chat_instruction') && at('chat_instruction') < at('chat_turn'));
    assert.ok(at('chat_turn') < at('chat_read') && at('chat_read') < at('chat_material'));
    assert.ok(at('chat_scope') < at('chat_scope_item'));
    for (const t of ['chat_key', 'chat_attachment', 'chat_round']) assert.ok(at('chat_turn') < at(t));
    const trailer = all.at(-1)!.trailer as { counts: Record<string, number> };
    assert.deepEqual(NEW_TABLES.map(t => trailer.counts[t]), [1, 6, 2, 3, 3, 1, 2]);
    // A read keeps places and hashes and a list as sent, never a file's text.
    const fileRead = all.find(l => l.t === 'chat_read' && l.r.id === ids.readFile)!;
    assert.equal(fileRead.r.textSha256, hash('Release one ships in March.\n'));
    assert.ok(!JSON.stringify(fileRead.r).includes('Release one ships'));
    assert.ok(!JSON.stringify(all).includes('encrypted_content'), 'no reply item is in the file');

    const { api: api2, c: c2 } = await install();
    const upload = await uploadFile(api2, c2, file);
    const job = await runJob(api2, c2, (await c2.post('/v1/restore', { uploadId: upload.id })).body.id);
    assert.equal(job.status, 'succeeded', JSON.stringify(job));
    for (const table of NEW_TABLES) assert.equal((job.result?.tables as Record<string, number>)[table], trailer.counts[table], `${table} restored`);
    const rows1 = await workspaceRows(api1, workspaceId);
    const rows2 = await workspaceRows(api2, workspaceId);
    rows1.export_run = rows1.export_run!.filter(r => r.id !== backupId);
    rows1.audit_event = rows1.audit_event!.filter(r => !(r.action === 'workspace.backup' && r.targetId === backupId));
    rows2.audit_event = rows2.audit_event!.filter(r => r.action !== 'workspace.restored');
    for (const [table, rows] of Object.entries(rows1)) assert.deepEqual(rows2[table], rows, `${table}: identical after restore`);
    // The chat keeps its mode, limit, scope versions and turn counts; the rounds stay, their reply items and the consent do not.
    const [restored] = await api2.db.orm.select().from(chat).where(eq(chat.sourceId, ids.work));
    assert.deepEqual([restored!.mode, restored!.turnLimitMicroUsd], ['model', 1_000_000]);
    const [turn] = await api2.db.orm.select().from(chatTurn).where(eq(chatTurn.id, ids.turn1));
    assert.deepEqual([turn!.instructionId, turn!.statementsModel], [ids.instruction1, 1]);
    assert.equal((await api2.db.orm.select().from(chatRound)).length, 2);
    assert.equal((await api2.db.orm.select().from(chatRoundReply)).length, 0, 'a restored chat sends its history plain');
    assert.equal((await api2.db.orm.select().from(aiConsent)).length, 0, 'a restored workspace starts with no consent');
  });

  test('deleting a source the chat read keeps the chat and its reads; deleting the chat removes all of it and keeps what it attached', async () => {
    const orm = api1.db.orm;
    const of = (table: PgTable, column: PgColumn) => orm.select().from(table).where(eq(column, ids.work));
    // The named, keyed and read source goes: the chat's history stays as places and hashes.
    assert.equal((await c1.del(`/v1/sources/${ids.material}`, { reason: 'test' })).status, 204);
    assert.equal((await of(chatKey, chatKey.chatId)).length, 3);
    assert.equal((await of(chatRead, chatRead.chatId)).length, 6);
    assert.equal((await orm.select().from(chatScopeItem).where(eq(chatScopeItem.targetId, ids.material))).length, 2);

    // The chat's own source goes: its scope versions, keys, instructions, attachments, turns, rounds, reply items and reads go.
    assert.equal((await c1.del(`/v1/sources/${ids.work}`, { reason: 'test' })).status, 204);
    for (const [table, column] of [
      [chatScope, chatScope.chatId], [chatKey, chatKey.chatId], [chatInstruction, chatInstruction.chatId], [chatAttachment, chatAttachment.chatId],
      [chatRead, chatRead.chatId], [chatTurn, chatTurn.chatId],
    ] as const) assert.equal((await of(table, column)).length, 0);
    assert.equal((await orm.select().from(chatScopeItem)).length, 0);
    assert.equal((await orm.select().from(chatRound)).length, 0);
    assert.equal((await orm.select().from(chatRoundReply)).length, 0);
    assert.equal((await orm.select().from(chatMaterial)).length, 0);
    // What was attached is an ordinary source: it stays, and so does the earlier chat the model read.
    assert.equal((await c1.get(`/v1/sources/${ids.attached}`)).status, 200);
    assert.equal((await orm.select().from(chat).where(eq(chat.sourceId, ids.older))).length, 1);
    // The consent outlives the chat, as every consent does (ADR-0019).
    assert.equal((await orm.select().from(aiConsent).where(eq(aiConsent.id, ids.consent))).length, 1);
  });
});
