// ADR-0024 §6 with ADR-0025 §7, as the owner decided on 2026-12-14 (option A, sizes and never-send as recommended): a
// PDF, a Word, PowerPoint or Excel file, or a picture attached in "Work with a model" is read by a job before it is
// attached, through the real HTTP API on a fresh, migrated database. What it shows:
// - each kind is attached through the job (202): read in the reading child, then kept as an ordinary source stated by
//   the person (its origin names the chat) and attached with its key; the chat lists the jobs still reading;
// - Preview and Send (with AI, under a consent, and without AI) are refused with `409 attachment_reading` while a file
//   of the turn is being read, and the files being read count against the limit of a message;
// - a text longer than a read is sent as its first part with POII's "in part" line, and a file read in part says which
//   pages hold no text; "What was sent" names the places in the file of the characters sent;
// - a file whose text holds a passage of a never-send source, or that is an exact copy of a never-send file, keeps
//   nothing: no source, no arrival, no copy of the original, no attachment; the refusal is audited by its code only;
// - a hostile file (ten million pages, a page tree that loops) and a picture end kept but not read: attached with no
//   text, the model gets POII's "not read" line and nothing of the file, and the API answers while it is read;
// - never-send is inherited: once the attached file is marked never send to AI, the answer that used it is withheld and
//   the next turn leaves it out.
// MOCKED: every provider response is the mock model's (test/mock-model.ts); no provider is called and no key is real.
// Everything else is real: HTTP, NestJS, the jobs, the reading child, Drizzle, PostgreSQL, disclosure.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import {
  AiSentView, CHAT_ATTACH_FILE_JOB, ChatAttachmentAcceptedResponse, ChatCreatedResponse, ChatDetail, ChatFileAttached, ChatTurnSentResponse,
  ChatTurnView, ChatWorkPreviewResponse, JobView,
} from '@poii/contracts';
import { and, asc, count, eq } from 'drizzle-orm';
import { AnthropicAiExecution } from '../src/adapters/anthropic.ai-execution.js';
import { OpenAiAiExecution } from '../src/adapters/openai.ai-execution.js';
import { GatedAiExecution } from '../src/ai/execution.js';
import { buildRegistrations, providerStatuses } from '../src/ai/factory.js';
import { NO_TEXT } from '../src/ai/work-prompt.js';
import { auditEvent, chatTurn, source, sourceArrival } from '../src/db/schema/index.js';
import { DOCX, PDF, PPTX, XLSX } from '../src/file-reading/recognise.js';
import { JobRunner } from '../src/jobs/job-runner.js';
import { FAKE_KEY, startAiApi } from './ai.helpers.js';
import { makePdf, NOT_READ, READABLE, sharedPageTree } from './file-reading/pdf-fixtures.js';
import { bringIn, uploadFile } from './files-helpers.js';
import { client, createFreshDatabase, nonce, skipIntegration, type Client, type TestApi } from './helpers.js';
import { mockModel, type MockModel } from './mock-model.js';
import { slidesFixture, wordFixture, workbookFixture } from './office-fixtures.js';

/** Letters only, so that the words of a test stay whole words. */
const letters = (tag: string) => tag.toLowerCase().replace(/[^a-z0-9]/g, '').replace(/[0-9]/g, d => 'ghijklmnop'[Number(d)]!);
const NOTHING = JSON.stringify({ coverage: 'not_covered', statements: [], proposals: [] });
/** A file read as sent (`<<<POII-READ R1 <16 hex>>>>`), not the instructions' example of one. */
const READ_MARKER = /<<<POII-READ (R\d+) [0-9a-f]{16}>>>/;
/** The R key of the first file read in a text. */
const readKeyIn = (text: string): string => READ_MARKER.exec(text)?.[1] ?? 'none';
/** The smallest PNG POII recognises: its signature and the start of its header. Kept, never read. */
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]);

/** Every file under a folder, as paths relative to it (none when it does not exist). */
function filesUnder(folder: string): string[] {
  try {
    return readdirSync(folder, { recursive: true, withFileTypes: true }).filter(e => e.isFile()).map(e => join(e.parentPath, e.name));
  } catch {
    return [];
  }
}

describe('Ask POII "Work with a model": PDF and office files attached are read by a job first (integration, MOCKED provider responses)', { skip: skipIntegration }, () => {
  let database: { url: string; drop: () => Promise<void> };
  let api: TestApi;
  let c: Client;
  let mock: MockModel;
  const t = letters(nonce());
  const word = `Fernwhistle${t}`;
  const neverParagraph = `The ${word} supplier pays eleven percent less than the list price.`;
  const fx = {} as { never: string; neverFile: Buffer; neverFileSource: string };

  async function startModel(message = `What do the ${word} files say?`): Promise<string> {
    const reply = await c.post('/v1/chats', { mode: 'model', message, scope: { files: { kind: 'named' } } });
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    return ChatCreatedResponse.parse(reply.body).chatId;
  }
  /** Uploads a file and asks to attach it: the route's reply. */
  async function attach(chatId: string, turnNo: number, fileName: string, bytes: Buffer) {
    const up = await uploadFile({ api, c }, fileName, bytes);
    return c.post(`/v1/chats/${chatId}/attachments`, { turnNo, uploadId: up.id });
  }
  /** Asks to attach a complete upload that is read by a job: 202 with the job. */
  async function attachUpload(chatId: string, turnNo: number, uploadId: string): Promise<string> {
    const reply = await c.post(`/v1/chats/${chatId}/attachments`, { turnNo, uploadId });
    assert.equal(reply.status, 202, JSON.stringify(reply.body));
    const accepted = ChatAttachmentAcceptedResponse.parse(reply.body);
    assert.deepEqual([accepted.chatId, accepted.turnNo], [chatId, turnNo]);
    return accepted.jobId;
  }
  /** Attaches a file that is read by a job: 202 with the job. */
  async function attachLater(chatId: string, turnNo: number, fileName: string, bytes: Buffer): Promise<string> {
    const reply = await attach(chatId, turnNo, fileName, bytes);
    assert.equal(reply.status, 202, JSON.stringify(reply.body));
    const accepted = ChatAttachmentAcceptedResponse.parse(reply.body);
    assert.deepEqual([accepted.chatId, accepted.turnNo], [chatId, turnNo]);
    return accepted.jobId;
  }
  async function jobOf(jobId: string): Promise<JobView> {
    const reply = await c.get(`/v1/jobs/${jobId}`);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    return JobView.parse(reply.body);
  }
  /** Attaches a file, runs its job and returns the attachment it became. */
  async function attachRead(chatId: string, turnNo: number, fileName: string, bytes: Buffer): Promise<ChatFileAttached> {
    const jobId = await attachLater(chatId, turnNo, fileName, bytes);
    await drain();
    const done = await jobOf(jobId);
    assert.deepEqual([done.kind, done.status], [CHAT_ATTACH_FILE_JOB, 'succeeded'], JSON.stringify(done));
    return ChatFileAttached.parse(done.result);
  }
  async function detail(chatId: string): Promise<ChatDetail> {
    const reply = await c.get(`/v1/chats/${chatId}`);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    return ChatDetail.parse(reply.body);
  }
  async function preview(chatId: string, turnNo: number): Promise<ChatWorkPreviewResponse> {
    const reply = await c.post(`/v1/chats/${chatId}/turns/${turnNo}/preview`, {});
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    return ChatWorkPreviewResponse.parse(reply.body);
  }
  async function consentFor(chatId: string): Promise<string> {
    const granted = await c.post('/v1/ai/consents', { mode: 'once', subject: { kind: 'chat', id: chatId }, provider: 'anthropic', tasks: [{ task: 'work', tier: 'mid' }] });
    assert.equal(granted.status, 201, JSON.stringify(granted.body));
    return granted.body.id;
  }
  async function turnOf(chatId: string, turnNo: number): Promise<ChatTurnView> {
    const reply = await c.get(`/v1/chats/${chatId}/turns/${turnNo}`);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    return ChatTurnView.parse(reply.body);
  }
  /** Sends a turn under a once consent and runs its job. */
  async function run(chatId: string, turnNo: number, consentId: string, ...steps: Parameters<MockModel['play']>): Promise<ChatTurnView> {
    mock.play(...steps);
    const sent = await c.post(`/v1/chats/${chatId}/turns/${turnNo}/send`, { consentId });
    assert.equal(sent.status, 202, JSON.stringify(sent.body));
    ChatTurnSentResponse.parse(sent.body);
    await drain();
    return turnOf(chatId, turnNo);
  }
  /** What was sent for a turn (`GET /v1/ai/sent/:previewId`), by the turn's preview. */
  async function sentOf(chatId: string, turnNo: number): Promise<AiSentView> {
    const row = (await api.db.orm.select({ previewId: chatTurn.previewId }).from(chatTurn).where(and(eq(chatTurn.chatId, chatId), eq(chatTurn.turnNo, turnNo))))[0]!;
    const reply = await c.get(`/v1/ai/sent/${row.previewId}`);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    return AiSentView.parse(reply.body);
  }
  const drain = () => api.app.get(JobRunner).drain();
  const sourceCount = async () => Number((await api.db.orm.select({ n: count() }).from(source))[0]!.n);
  const arrivalCount = async () => Number((await api.db.orm.select({ n: count() }).from(sourceArrival))[0]!.n);
  const auditOf = async (chatId: string, action: string) => api.db.orm.select().from(auditEvent)
    .where(and(eq(auditEvent.targetId, chatId), eq(auditEvent.action, action))).orderBy(asc(auditEvent.at), asc(auditEvent.id));
  const originals = () => filesUnder(join(api.storageDir, 'sources'));

  before(async () => {
    database = await createFreshDatabase();
    api = await startAiApi(database.url, (settings, db) => {
      const statuses = providerStatuses(settings);
      const fetch: MockModel['fetch'] = (url, init) => mock.fetch(url, init);
      const registrations = buildRegistrations(settings, statuses, (provider, model) => (provider === 'anthropic'
        ? new AnthropicAiExecution({ apiKey: FAKE_KEY, model, fetch })
        : new OpenAiAiExecution({ apiKey: FAKE_KEY, model, fetch })));
      return new GatedAiExecution(db, settings, registrations, statuses);
    }, { POII_AI_PROVIDER_DEFAULT: 'anthropic', POII_AI_WORK_MAX_READ_CHARS: '1000' });
    c = client(api.base);
    const never = await c.post('/v1/sources', { title: `Supplier terms ${t}`, kind: 'paste', content: `Supplier terms ${t}\n\n${neverParagraph}\n`, aiAllowed: false });
    assert.equal(never.status, 201, JSON.stringify(never.body));
    fx.never = never.body.id;
    // A PDF brought in through Files and marked never send to AI: the same bytes attached are that source.
    fx.neverFile = makePdf({ pages: [{ lines: [`A sealed ${word} schedule that is never sent.`] }] });
    const sealed = await bringIn({ api, c }, `sealed-${t}.pdf`, fx.neverFile, { aiAllowed: false });
    fx.neverFileSource = sealed.result!.sourceId;
  });

  beforeEach(() => {
    mock = mockModel('anthropic');
  });

  after(async () => {
    await api?.close();
    await database?.drop();
  });

  test('each kind is attached through the job: read in the reading child, kept as a source stated by the person, attached with its key', async () => {
    const chatId = await startModel();
    // The deck has a slide that holds only a picture, and the workbook a sheet that holds only a chart: both are read in part.
    const files: Array<[string, Buffer, string, 'read' | 'read_in_part']> = [
      [`report-${t}.pdf`, READABLE['three-pages']!(), PDF, 'read'], [`minutes-${t}.docx`, wordFixture(), DOCX, 'read'],
      [`deck-${t}.pptx`, slidesFixture(), PPTX, 'read_in_part'], [`prices-${t}.xlsx`, workbookFixture(), XLSX, 'read_in_part'],
    ];
    // Every upload first: putting an upload together runs the jobs, and these should wait to be read.
    const uploads: string[] = [];
    for (const [name, bytes] of files) uploads.push((await uploadFile({ api, c }, name, bytes)).id);
    const jobs: string[] = [];
    for (const id of uploads) jobs.push(await attachUpload(chatId, 1, id));
    const reading = await detail(chatId);
    assert.deepEqual(reading.work!.attaching, jobs.map(jobId => ({ jobId, turnNo: 1 })), 'the chat lists the files still being read');
    assert.deepEqual(reading.work!.attachments, [], 'nothing is attached before it is read');
    await drain();

    const results = await Promise.all(jobs.map(async id => ChatFileAttached.parse((await jobOf(id)).result)));
    assert.deepEqual(results.map(r => [r.mediaType, r.reading, r.sameContent]), files.map(([, , type, state]) => [type, { state, reason: null }, false]));
    const view = await detail(chatId);
    assert.deepEqual(view.work!.attaching, []);
    assert.deepEqual(view.work!.attachments.map(a => [a.key, a.title, a.reading, a.sourceId]),
      results.map((r, i) => [r.key, files[i]![0], { state: files[i]![3], reason: null }, r.sourceId]));
    for (const r of results) {
      const src = (await c.get(`/v1/sources/${r.sourceId}`)).body;
      assert.deepEqual([src.kind, src.aiAllowed, src.origin.attachedInChat, src.currentRevision.id], ['upload', true, chatId, r.revisionId]);
    }
    const added = await auditOf(chatId, 'chat.attachment_added');
    assert.deepEqual(added.map(e => [e.details.jobId, e.details.readState, e.details.sameContent]), jobs.map((j, i) => [j, files[i]![3], false]));
    assert.ok(!JSON.stringify(added).includes(`report-${t}`), 'the audit holds no file name');

    // Sent with the message: the four reads, each from its beginning; "What was sent" names their places.
    const consentId = await consentFor(chatId);
    const turn = await run(chatId, 1, consentId, { answer: NOTHING });
    assert.equal(turn.state, 'answered');
    assert.deepEqual(mock.violations, []);
    const first = mock.requests[0]!.raw;
    for (const r of results) assert.ok(first.includes(`Attached file ${r.key}, `), `${r.key} went with the message`);
    const sent = await sentOf(chatId, 1);
    const reads = sent.work!.reads.filter(r => r.kind === 'attachment');
    assert.deepEqual(reads.map(r => r.target?.key), results.map(r => r.key));
    assert.deepEqual(reads[0]!.places, [{ kind: 'page', from: 1, to: 3 }], 'the PDF went whole: pages 1 to 3');
    assert.ok(reads[1]!.places?.every(p => p.kind === 'paragraph'), JSON.stringify(reads[1]!.places));
    assert.ok(reads[2]!.places?.every(p => p.kind === 'slide'), JSON.stringify(reads[2]!.places));
    assert.ok(reads[3]!.places?.length && reads[3]!.places.every(p => p.kind === 'sheet'), JSON.stringify(reads[3]!.places));
    assert.deepEqual(turn.work!.reads.filter(r => r.kind === 'attachment').map(r => r.places), reads.map(r => r.places), 'the turn\'s list says the same');
  });

  test('Preview and Send wait while a file of the message is read (409 attachment_reading); files being read count against the limit', async () => {
    const chatId = await startModel();
    // Every upload first: putting an upload together runs the jobs, and the file should still be read below.
    const waybill = await uploadFile({ api, c }, `waybill-${t}.pdf`, makePdf({ pages: [{ lines: [`The ${word} waybill is signed on arrival.`] }] }));
    const notes = [];
    for (const n of [1, 2, 3, 4]) notes.push(await uploadFile({ api, c }, `note-${n}.txt`, Buffer.from(`Note ${n} about the ${word} waybill ${nonce()}.\n`)));
    const sixth = await uploadFile({ api, c }, `sixth-${t}.pdf`, makePdf({ pages: [{ lines: ['One file too many.'] }] }));
    const jobId = await attachUpload(chatId, 1, waybill.id);

    const early = await c.post(`/v1/chats/${chatId}/turns/1/preview`, {});
    assert.deepEqual([early.status, early.body.error, early.body.details], [409, 'attachment_reading', { jobIds: [jobId] }]);
    const without = await c.post(`/v1/chats/${chatId}/turns/1/send`, { withoutAi: true });
    assert.deepEqual([without.status, without.body.error], [409, 'attachment_reading'], 'without AI too');
    const consentId = await consentFor(chatId);
    const consented = await c.post(`/v1/chats/${chatId}/turns/1/send`, { consentId });
    assert.deepEqual([consented.status, consented.body.error], [409, 'attachment_reading'], 'under a consent too');
    assert.equal(mock.requests.length, 0, 'nothing was sent');

    // While it is read, text still attaches at once; the file being read holds its place among the five of a message.
    for (const note of notes) {
      const text = await c.post(`/v1/chats/${chatId}/attachments`, { turnNo: 1, uploadId: note.id });
      assert.equal(text.status, 201, JSON.stringify(text.body));
    }
    const tooMany = await c.post(`/v1/chats/${chatId}/attachments`, { turnNo: 1, uploadId: sixth.id });
    assert.deepEqual([tooMany.status, tooMany.body.error, tooMany.body.details], [409, 'attachment_limit', { max: 5, per: 'message' }]);
    assert.equal((await jobOf(jobId)).status, 'queued', 'the file was still being read');

    await drain();
    assert.equal((await jobOf(jobId)).status, 'succeeded');
    const p = await preview(chatId, 1);
    assert.equal(p.attachments.length, 5);
    assert.equal((await turnOf(chatId, 1)).state, 'unsent', 'a preview sends nothing');
  });

  test('a text longer than a read goes as its first part, with POII\'s line saying so and which pages hold no text', async () => {
    const chatId = await startModel();
    const attached = await attachRead(chatId, 1, `ten-pages-${t}.pdf`, READABLE['two-picture-pages-of-ten']!());
    assert.deepEqual(attached.reading, { state: 'read_in_part', reason: null });
    assert.deepEqual((await detail(chatId)).work!.attachments[0]!.reading, { state: 'read_in_part', reason: null });
    const p = await preview(chatId, 1);
    const a = p.attachments[0]!;
    assert.equal(a.outcome, 'part');
    assert.ok(a.startChar === 0 && a.endChar! <= 1000 && a.endChar! < a.totalChars!, JSON.stringify(a));
    const line = `Attached file ${attached.key}, characters 0 to ${a.endChar} of ${a.totalChars}. To read on, ask from ${a.endChar}. Pages 3 and 7 hold no text.`;
    assert.ok(JSON.stringify(p.messages).includes(JSON.stringify(line).slice(1, -1)), 'POII\'s line in the request');

    const consentId = await consentFor(chatId);
    const turn = await run(chatId, 1, consentId, { answer: NOTHING });
    assert.equal(turn.state, 'answered');
    assert.ok(mock.requests[0]!.raw.includes(JSON.stringify(line).slice(1, -1)), 'and as sent');
    assert.deepEqual(mock.violations, []);
    const read = (await sentOf(chatId, 1)).work!.reads[0]!;
    assert.deepEqual([read.kind, read.outcome, read.startChar, read.endChar, read.totalChars], ['attachment', 'part', 0, a.endChar, a.totalChars]);
    assert.equal(read.places?.length, 1);
    const place = read.places![0]!;
    assert.ok(place.kind === 'page' && place.from === 1 && place.to > 1 && place.to < 10, `the first pages only: ${JSON.stringify(place)}`);
  });

  test('a never-send match keeps nothing: no source, arrival, copy of the original or attachment; the refusal is audited by its code', async () => {
    const chatId = await startModel();
    const sources = await sourceCount();
    const arrivals = await arrivalCount();
    const copies = originals().length;
    const quoting = makePdf({ pages: [{ lines: [`My own cover page about ${word}.`] }, { lines: [neverParagraph] }] });
    const pasted = await attachLater(chatId, 1, `quoting-${t}.pdf`, quoting);
    const copy = await attachLater(chatId, 1, `copy-${t}.pdf`, fx.neverFile);
    await drain();
    for (const id of [pasted, copy]) {
      const done = await jobOf(id);
      assert.deepEqual([done.status, done.error?.code], ['failed', 'attachment_never_send'], JSON.stringify(done));
      assert.equal(done.attempts, 1, 'a refusal is never tried again');
    }
    assert.equal(await sourceCount(), sources, 'no source');
    assert.equal(await arrivalCount(), arrivals, 'no arrival, not even on the never-send file the copy is');
    assert.equal(originals().length, copies, 'no copy of either original is kept');
    const view = await detail(chatId);
    assert.deepEqual([view.work!.attachments, view.work!.attaching], [[], []]);
    const refused = await auditOf(chatId, 'chat.attachment_refused');
    assert.deepEqual(refused.map(e => e.details), [{ code: 'attachment_never_send', jobId: pasted }, { code: 'attachment_never_send', jobId: copy }]);
    assert.ok(!JSON.stringify(refused).includes(word));
    // The question stays and can be sent without the file.
    assert.equal((await preview(chatId, 1)).attachments.length, 0);
  });

  test('a hostile file or a picture ends kept but not read: attached with no text, the model gets POII\'s line and nothing of the file', async () => {
    const chatId = await startModel();
    const huge = await attachLater(chatId, 1, `pages-${t}.pdf`, sharedPageTree(7));
    const draining = drain();
    assert.equal((await fetch(`${api.base}/health/live`)).status, 200, 'the API answers while the file is read');
    await draining;
    const hugeResult = ChatFileAttached.parse((await jobOf(huge)).result);
    const loop = await attachRead(chatId, 1, `loop-${t}.pdf`, NOT_READ['page-tree-loop']!.make());
    const picture = await attachRead(chatId, 1, `photo-${t}.png`, PNG);
    assert.deepEqual([hugeResult.reading, loop.reading, picture.reading, picture.mediaType], [
      { state: 'not_read', reason: 'too_large' }, { state: 'not_read', reason: 'damaged' }, { state: 'not_read', reason: 'type_not_read' }, 'image/png',
    ]);
    const view = await detail(chatId);
    assert.deepEqual(view.work!.attachments.map(a => a.reading?.state), ['not_read', 'not_read', 'not_read']);

    const p = await preview(chatId, 1);
    assert.deepEqual(p.attachments.map(a => [a.outcome, a.reason, a.readKey]), [['refused', 'no_text', null], ['refused', 'no_text', null], ['refused', 'no_text', null]]);
    const consentId = await consentFor(chatId);
    const turn = await run(chatId, 1, consentId, { answer: NOTHING });
    assert.equal(turn.state, 'answered');
    const raw = mock.requests[0]!.raw;
    assert.equal(raw.split(NO_TEXT).length - 1, 3, 'one "not read" line for each file');
    assert.ok(!READ_MARKER.test(raw), 'nothing of any of them was sent');
    assert.deepEqual(mock.violations, []);
  });

  test('never-send is inherited: once the attached file is marked never send to AI, the answer is withheld and the next turn leaves it out', async () => {
    const chatId = await startModel();
    const quote = `The ${word} depot opens at nine on weekdays.`;
    const attached = await attachRead(chatId, 1, `depot-${t}.pdf`, makePdf({ pages: [{ lines: [quote] }] }));
    const consentId = await consentFor(chatId);
    const turn = await run(chatId, 1, consentId, seen => {
      const key = readKeyIn(JSON.stringify(seen.body));
      return { answer: JSON.stringify({ coverage: 'answered', proposals: [], statements: [{ text: 'It opens at nine.', citations: [{ item: key, quote }] }] }) };
    });
    assert.deepEqual([turn.state, turn.answerAiAllowed], ['answered', true]);
    assert.equal(turn.answer?.statements[0]?.citations.length, 1, 'the answer cites the attached file');

    assert.equal((await c.patch(`/v1/sources/${attached.sourceId}`, { aiAllowed: false })).status, 200);
    assert.equal((await turnOf(chatId, 1)).answerAiAllowed, false, 'the answer drew on a file that is never send to AI now');
    assert.equal((await c.post(`/v1/chats/${chatId}/turns`, { message: 'And at weekends?' })).status, 201);
    const p = await preview(chatId, 2);
    assert.equal(p.leftOut.length, 1);
    assert.deepEqual([p.leftOut[0]!.turnNo, p.leftOut[0]!.answer], [1, true]);
    assert.ok(!JSON.stringify(p.messages).includes('opens at nine'), 'neither the file nor the answer goes again');
    const before = mock.requests.length;
    const next = await run(chatId, 2, consentId, { answer: NOTHING });
    assert.equal(next.state, 'answered');
    assert.ok(!mock.requests.slice(before).some(r => r.raw.includes('opens at nine')));
    assert.deepEqual(mock.violations, []);
  });
});
