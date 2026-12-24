// ADR-0025 §12 test 7 in Ask POII's second mode, "Work with a model" (ADR-0024): files-never-send.api.test.ts proves
// it for "Ask every time", "Ask once" and "From my records"; this proves it where a model asks POII to list, read and
// search. Two invented PDFs, each with a marker in its page text and a marker only in its bytes (the document
// information's Subject and Keywords, and a form field's value, none of which POII reads), are brought in through the
// job and filed in one folder: one allowed, one marked never send to AI. A chat over the folder: its preview, then a
// turn under a once consent in which the model lists the folder, reads the allowed file, searches for the words both
// files hold and guesses keys. Neither marker of the never-send file, and the bytes-only marker of the allowed file,
// may appear in any request to the model, in the API's own output or in the audit. A PDF attached to a message is read
// by a job before anything is kept or sent (ADR-0024 §6 with ADR-0025 §7, the owner's decision of 2026-12-14): a copy
// of the never-send file is refused by that job and keeps nothing, and a copy of the allowed file is that source.
// MOCKED: every provider response is the mock model's (test/mock-model.ts); no provider is called and no key is real.
// Everything else is real: HTTP, NestJS, the jobs, the reading child, Drizzle, PostgreSQL, disclosure.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import {
  CHAT_ATTACH_FILE_JOB, ChatAttachmentAcceptedResponse, ChatCreatedResponse, ChatFileAttached, ChatTurnSentResponse, ChatTurnView,
  ChatWorkPreviewResponse, FolderView, JobView, ProjectView,
} from '@poii/contracts';
import { AnthropicAiExecution } from '../src/adapters/anthropic.ai-execution.js';
import { OpenAiAiExecution } from '../src/adapters/openai.ai-execution.js';
import { GatedAiExecution } from '../src/ai/execution.js';
import { buildRegistrations, providerStatuses } from '../src/ai/factory.js';
import { NOT_AVAILABLE } from '../src/ai/work-prompt.js';
import { auditEvent } from '../src/db/schema/index.js';
import { JobRunner } from '../src/jobs/job-runner.js';
import { FAKE_KEY, startAiApi } from './ai.helpers.js';
import { uploadFile as uploadBytes } from './backup-helpers.js';
import { makePdf } from './file-reading/pdf-fixtures.js';
import { bringIn } from './files-helpers.js';
import { client, createFreshDatabase, nonce, skipIntegration, type Client, type TestApi } from './helpers.js';
import { mockModel, type MockModel, type MockSeen, type MockStep } from './mock-model.js';

const ANSI = /\u001b\[[0-9;]*m/g;
/** Letters only, so that the words a search looks for stay whole words. */
const letters = (tag: string) => tag.toLowerCase().replace(/[^a-z0-9]/g, '').replace(/[0-9]/g, d => 'ghijklmnop'[Number(d)]!);
const NOTHING = JSON.stringify({ coverage: 'not_covered', statements: [], proposals: [] });
const list = (folder = '', page = 1) => ({ name: 'poii_list', args: { folder, page } });
const readFile = (file: string, start = 0) => ({ name: 'poii_read_file', args: { file, start } });
const search = (words: string, file = '') => ({ name: 'poii_search', args: { words, file } });
/** The key a list result gives a title: its row starts with the key. */
const keyIn = (results: MockSeen['results'], title: string): string => {
  for (const r of results) {
    const row = r.text.split('\n').find(line => line.includes(` · ${title} · `));
    if (row) return row.split(' · ')[0]!;
  }
  throw new Error(`no list row for ${title}`);
};

/** As in files-never-send.api.test.ts: every chunk written to stdout and stderr; the API's own lines kept off the terminal. */
function captureProcessOutput() {
  const written: string[] = [];
  const originals = { stdout: process.stdout.write, stderr: process.stderr.write };
  const fromApi = (text: string) => text.replace(ANSI, '').startsWith('[Nest] ') || text.startsWith('{"event":"api.');
  for (const stream of ['stdout', 'stderr'] as const) {
    const original = originals[stream];
    process[stream].write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
      const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      written.push(text);
      if (typeof chunk === 'string' && fromApi(text)) {
        const callback = rest.at(-1);
        if (typeof callback === 'function') callback();
        return true;
      }
      return (original as (...args: unknown[]) => boolean).call(process[stream], chunk, ...rest);
    }) as typeof process.stdout.write;
  }
  let restored = false;
  return {
    text: () => written.join(''),
    restore: () => {
      if (restored) return;
      restored = true;
      process.stdout.write = originals.stdout;
      process.stderr.write = originals.stderr;
    },
  };
}

describe('never-send for files in Ask POII "Work with a model" (§12 test 7, integration, MOCKED provider responses)', { skip: skipIntegration }, () => {
  let fresh: Awaited<ReturnType<typeof createFreshDatabase>> | undefined;
  let api: TestApi | undefined;
  let c: Client;
  let output: ReturnType<typeof captureProcessOutput> | undefined;
  let mock: MockModel = mockModel('anthropic');
  /** Every request the mock models were sent, over all the tests. */
  const sent: string[] = [];
  const t = letters(nonce());
  /** In both files' text, so that a search over the folder finds both. */
  const SHARED = `Brackenfold${t}`;
  const ALLOWED_TEXT = `Zqallowedtext${t}`;
  const ALLOWED_BYTES = `Zqallowedbytes${t}`;
  const SEALED_TEXT = `Zqsealedtext${t}`;
  const SEALED_BYTES = `Zqsealedbytes${t}`;
  const ALLOWED_TITLE = `Depot timetable ${t}`;
  const SEALED_TITLE = `Supplier terms ${t}`;
  const pdf = (text: string, bytesOnly: string) => makePdf({
    pages: [{ lines: [`Decision: the ${SHARED} depot keeps the ${text} schedule.`, 'An invented page for the never-send test.'] }],
    info: { Title: 'An invented file', Subject: bytesOnly, Keywords: bytesOnly },
    fields: [{ name: 'hidden', value: bytesOnly }],
  });
  const fx = {} as { allowed: string; sealed: string; folder: string };
  const allowedBytes = pdf(ALLOWED_TEXT, ALLOWED_BYTES);
  const sealedBytes = pdf(SEALED_TEXT, SEALED_BYTES);

  async function startModel(body: Record<string, unknown>) {
    return c.post('/v1/chats', { mode: 'model', message: `Which depot is ${SHARED}?`, ...body });
  }
  const drain = () => api!.app.get(JobRunner).drain();

  before(async () => {
    fresh = await createFreshDatabase();
    output = captureProcessOutput();
    api = await startAiApi(fresh.url, (settings, db) => {
      const statuses = providerStatuses(settings);
      // The mock is replaced per test; the clients call whichever is current, and every request is kept here too.
      const fetch: MockModel['fetch'] = async (url, init) => {
        const response = await mock.fetch(url, init);
        sent.push(mock.requests.at(-1)?.raw ?? '');
        return response;
      };
      const registrations = buildRegistrations(settings, statuses, (provider, model) => (provider === 'anthropic'
        ? new AnthropicAiExecution({ apiKey: FAKE_KEY, model, fetch })
        : new OpenAiAiExecution({ apiKey: FAKE_KEY, model, fetch })));
      return new GatedAiExecution(db, settings, registrations, statuses);
    }, { POII_AI_PROVIDER_DEFAULT: 'anthropic' }, ['error', 'warn', 'log']);
    c = client(api.base);
    const one = { api, c };
    const allowed = await bringIn(one, `allowed-${t}.pdf`, allowedBytes, { title: ALLOWED_TITLE });
    const sealed = await bringIn(one, `sealed-${t}.pdf`, sealedBytes, { title: SEALED_TITLE, aiAllowed: false });
    assert.deepEqual([allowed.result?.reading, sealed.result?.reading], [{ state: 'read', reason: null }, { state: 'read', reason: null }]);
    fx.allowed = allowed.result!.sourceId;
    fx.sealed = sealed.result!.sourceId;
    const project = ProjectView.parse((await c.post('/v1/projects', { name: `Depots ${t}` })).body);
    const folder = FolderView.parse((await c.post('/v1/folders', { projectId: project.id, name: 'Timetables' })).body);
    fx.folder = folder.id;
    const filed = await c.post('/v1/filing', { sourceIds: [fx.allowed, fx.sealed], folderId: fx.folder });
    assert.ok(filed.status < 300, JSON.stringify(filed.body));
  });

  after(async () => {
    try {
      await api?.close();
    } finally {
      output?.restore();
      await fresh?.drop();
    }
  });

  test('the never-send file cannot be named in a scope; over the folder, the preview sends nothing and holds no never-send or bytes-only marker', async () => {
    const named = await startModel({ scope: { files: { kind: 'named', sourceIds: [fx.sealed] } } });
    assert.deepEqual([named.status, named.body.error], [409, 'ai_not_allowed']);
    const both = await startModel({ scope: { files: { kind: 'named', sourceIds: [fx.allowed, fx.sealed] } } });
    assert.deepEqual([both.status, both.body.error], [409, 'ai_not_allowed']);
    mock = mockModel('anthropic');
    const started = await startModel({ scope: { files: { kind: 'folder', folderId: fx.folder } } });
    assert.equal(started.status, 201, JSON.stringify(started.body));
    const chatId = ChatCreatedResponse.parse(started.body).chatId;
    const previewed = await c.post(`/v1/chats/${chatId}/turns/1/preview`, {});
    assert.equal(previewed.status, 201, JSON.stringify(previewed.body));
    const p = ChatWorkPreviewResponse.parse(previewed.body);
    assert.equal(mock.requests.length, 0, 'a preview sends nothing');
    const shown = JSON.stringify(p);
    for (const marker of [SEALED_TEXT, SEALED_BYTES, ALLOWED_BYTES, SEALED_TITLE]) assert.ok(!shown.includes(marker), `${marker} in the preview`);
  });

  test('under a once consent the model lists the folder, reads, searches and guesses keys: only the allowed file\'s page text is sent', async () => {
    mock = mockModel('anthropic');
    const started = await startModel({ scope: { files: { kind: 'folder', folderId: fx.folder } } });
    assert.equal(started.status, 201, JSON.stringify(started.body));
    const chatId = ChatCreatedResponse.parse(started.body).chatId;
    const granted = await c.post('/v1/ai/consents', { mode: 'once', subject: { kind: 'chat', id: chatId }, provider: 'anthropic', tasks: [{ task: 'work', tier: 'mid' }] });
    assert.equal(granted.status, 201, JSON.stringify(granted.body));
    let listed = '';
    let results: string[] = [];
    const steps: MockStep[] = [
      { reads: [list()] },
      seen => {
        listed = seen.results.map(r => r.text).join('\n');
        const key = keyIn(seen.results, ALLOWED_TITLE);
        // Only words the model could know: its own words go back in the next request, so it never writes a marker.
        return { reads: [readFile(key), search(SHARED), search(`${SHARED} depot`), readFile('F2'), readFile('F9')] };
      },
      seen => {
        results = seen.results.map(r => r.text);
        return { answer: NOTHING };
      },
    ];
    mock.play(...steps);
    const reply = await c.post(`/v1/chats/${chatId}/turns/1/send`, { consentId: granted.body.id });
    assert.equal(reply.status, 202, JSON.stringify(reply.body));
    ChatTurnSentResponse.parse(reply.body);
    await drain();
    const turn = ChatTurnView.parse((await c.get(`/v1/chats/${chatId}/turns/1`)).body);
    assert.deepEqual(mock.violations, []);
    assert.equal(turn.state, 'answered', JSON.stringify(turn));
    assert.ok(listed.includes(ALLOWED_TITLE), 'the allowed file is listed');
    assert.ok(!listed.includes(SEALED_TITLE), 'the never-send file is not listed');
    assert.ok(results[0]!.includes(ALLOWED_TEXT), 'the allowed file is read as its text layer');
    assert.ok(results[1]!.includes(ALLOWED_TEXT) && !results[1]!.includes(SEALED_TEXT), 'a search finds only the allowed file');
    assert.ok(results[2]!.includes(ALLOWED_TEXT) && !results[2]!.includes(SEALED_TEXT), 'and so does a search for a phrase both hold');
    assert.deepEqual(results.slice(3), [NOT_AVAILABLE, NOT_AVAILABLE], 'guessed keys are not available');
    const all = mock.requests.map(r => r.raw).join('\n');
    assert.ok(all.includes(ALLOWED_TEXT), 'the allowed file\'s text was sent (the check is not vacuous)');
    for (const marker of [SEALED_TEXT, SEALED_BYTES, ALLOWED_BYTES, SEALED_TITLE]) assert.ok(!all.includes(marker), `${marker} in a request`);
  });

  test('a PDF attached to a message is read by a job first: a copy of the never-send file is refused, a copy of the allowed one is that source; nothing is sent', async () => {
    mock = mockModel('anthropic');
    const started = await startModel({ scope: { files: { kind: 'folder', folderId: fx.folder } } });
    const chatId = ChatCreatedResponse.parse(started.body).chatId;
    const jobs: string[] = [];
    // Recognised by their content, whatever their names: both are PDFs, so each is read by a job (202) before anything is kept.
    for (const [name, bytes] of [[`again-${t}.pdf`, sealedBytes], [`notes-${t}.txt`, allowedBytes]] as const) {
      const up = await uploadBytes(api!, c, Uint8Array.from(bytes), name);
      const attached = await c.post(`/v1/chats/${chatId}/attachments`, { turnNo: 1, uploadId: up.id });
      assert.equal(attached.status, 202, `${name}: ${JSON.stringify(attached.body)}`);
      const accepted = ChatAttachmentAcceptedResponse.parse(attached.body);
      assert.deepEqual([accepted.chatId, accepted.turnNo], [chatId, 1]);
      jobs.push(accepted.jobId);
    }
    await drain();
    const [sealedJob, allowedJob] = await Promise.all(jobs.map(async id => JobView.parse((await c.get(`/v1/jobs/${id}`)).body)));
    assert.deepEqual([sealedJob!.kind, sealedJob!.status, sealedJob!.error?.code], [CHAT_ATTACH_FILE_JOB, 'failed', 'attachment_never_send'], JSON.stringify(sealedJob));
    assert.deepEqual([allowedJob!.kind, allowedJob!.status], [CHAT_ATTACH_FILE_JOB, 'succeeded'], JSON.stringify(allowedJob));
    const kept = ChatFileAttached.parse(allowedJob!.result);
    assert.deepEqual([kept.sourceId, kept.sameContent], [fx.allowed, true], 'the copy of the allowed file is attached as that source');
    assert.equal(mock.requests.length, 0, 'nothing was sent');
  });

  test('no request to the model, no line of the API\'s output and no audit event holds a never-send marker or a bytes-only marker', async () => {
    const everything = sent.join('\n');
    assert.ok(sent.length >= 3 && everything.includes(ALLOWED_TEXT), `${sent.length} requests, the allowed text among them (the check is not vacuous)`);
    for (const marker of [SEALED_TEXT, SEALED_BYTES, ALLOWED_BYTES, SEALED_TITLE]) assert.ok(!everything.includes(marker), `${marker} in a request`);
    const written = output!.text();
    assert.ok(written.includes('[Nest]'), 'the API\'s logger wrote while captured (the check is not vacuous)');
    for (const marker of [SEALED_TEXT, SEALED_BYTES, ALLOWED_BYTES, ALLOWED_TEXT, SEALED_TITLE]) assert.ok(!written.includes(marker), `${marker} in the API's output`);
    const audit = JSON.stringify(await api!.db.orm.select({ action: auditEvent.action, details: auditEvent.details }).from(auditEvent));
    for (const marker of [SEALED_TEXT, SEALED_BYTES, ALLOWED_BYTES, SEALED_TITLE]) assert.ok(!audit.includes(marker), `${marker} in the audit`);
  });
});
