// ADR-0025 §12 test 7 and §7: never-send for files that are not text, through the real HTTP API on a fresh database.
// Two invented PDFs, each with a marker in its page text and a marker only in its bytes (the document information's
// Subject and Keywords, and a form field's value, none of which POII reads): one brought in allowed, one brought in
// marked never send to AI. Then every way material reaches a provider: "Ask every time" (preview, execute), "Ask once"
// (a consent, then a run), and Ask POII over the workspace and over one source. Neither marker of the never-send file,
// and the bytes-only marker of the allowed file, may appear in any provider request, in the API's own output (stdout
// and stderr, Nest's logger at the levels main.ts uses), in the audit, or in an AI-context read.
// "Ask always" (a standing consent) builds its request with the same code as "Ask once" and needs the password entered
// again, so it is covered by ai.consent.api.test.ts for text and not repeated here.
// MOCKED: provider traffic is the stub fetch from ai.helpers.ts (no live provider is called; the keys are fake).
// Everything else is real: HTTP, NestJS, the job, the reading child, Drizzle, PostgreSQL, disclosure.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import {
  AI_CONTEXT_HEADER, AiConsentView, AiExecuteResponse, AiPreviewResponse, ChatCreatedResponse, ChatTurnPreviewResponse, SearchResponse, SourceDetail, SourceView,
} from '@poii/contracts';
import { createAiExecution } from '../src/ai/factory.js';
import { auditEvent } from '../src/db/schema/index.js';
import { JobRunner } from '../src/jobs/job-runner.js';
import { recorded, startAiApi, stubFetch, type Recorded } from './ai.helpers.js';
import { makePdf } from './file-reading/pdf-fixtures.js';
import { bringIn } from './files-helpers.js';
import { client, createFreshDatabase, nonce, skipIntegration, type Client, type TestApi } from './helpers.js';

const AI = { [AI_CONTEXT_HEADER]: '1' };
const ANSI = /\u001b\[[0-9;]*m/g;
const TASK_MID = [{ task: 'find_decisions', tier: 'mid' }];
/** Letters only, so that the words a chat searches for stay whole words. */
const letters = (tag: string) => tag.toLowerCase().replace(/[^a-z0-9]/g, '').replace(/[0-9]/g, d => 'ghijklmnop'[Number(d)]!);

/** As in ai.process-logs.test.ts: every chunk written to stdout and stderr; the API's own lines are kept off the terminal. */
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

function askAnswer(): Recorded {
  return {
    _mocked: 'MOCKED: hand-written Anthropic Messages response for test/files-never-send.api.test.ts',
    status: 200,
    body: {
      id: 'msg_mocked', type: 'message', role: 'assistant', model: 'mocked',
      content: [{ type: 'text', text: JSON.stringify({ coverage: 'not_covered', statements: [], proposals: [] }) }],
      stop_reason: 'end_turn', usage: { input_tokens: 40, output_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    },
  };
}

describe('never-send for files that are not text (§12 test 7, integration, MOCKED provider responses)', { skip: skipIntegration }, () => {
  let fresh: Awaited<ReturnType<typeof createFreshDatabase>> | undefined;
  let api: TestApi | undefined;
  let c: Client;
  let output: ReturnType<typeof captureProcessOutput> | undefined;
  const stub = stubFetch();
  const t = letters(nonce());
  /** In both files' text, so that a search over the workspace finds both. */
  const SHARED = `Brackenfold${t}`;
  const ALLOWED_TEXT = `Zqallowedtext${t}`;
  const ALLOWED_BYTES = `Zqallowedbytes${t}`;
  const SEALED_TEXT = `Zqsealedtext${t}`;
  const SEALED_BYTES = `Zqsealedbytes${t}`;
  const SEALED_NAME = `sealed-${t}.pdf`;
  const pdf = (text: string, bytesOnly: string) => makePdf({
    pages: [{ lines: [`Decision: the ${SHARED} depot keeps the ${text} schedule.`, 'An invented page for the never-send test.'] }],
    info: { Title: 'An invented file', Subject: bytesOnly, Keywords: bytesOnly },
    fields: [{ name: 'hidden', value: bytesOnly }],
  });
  const fx = {} as { allowed: string; sealed: string };

  before(async () => {
    fresh = await createFreshDatabase();
    output = captureProcessOutput();
    api = await startAiApi(fresh.url, (settings, db) => createAiExecution(settings, db, stub.fetch), { POII_AI_PROVIDER_DEFAULT: 'anthropic' }, ['error', 'warn', 'log']);
    c = client(api.base);
    const one = { api, c };
    const allowed = await bringIn(one, `allowed-${t}.pdf`, pdf(ALLOWED_TEXT, ALLOWED_BYTES));
    const sealed = await bringIn(one, SEALED_NAME, pdf(SEALED_TEXT, SEALED_BYTES), { aiAllowed: false });
    assert.deepEqual([allowed.result?.reading, sealed.result?.reading], [{ state: 'read', reason: null }, { state: 'read', reason: null }]);
    fx.allowed = allowed.result!.sourceId;
    fx.sealed = sealed.result!.sourceId;
  });

  after(async () => {
    try {
      await api?.close();
    } finally {
      output?.restore();
      await fresh?.drop();
    }
  });

  test('the text layer holds the page text only: the bytes-only marker is in no revision, passage or search', async () => {
    const allowed = SourceDetail.parse((await c.get(`/v1/sources/${fx.allowed}`)).body);
    const sealed = SourceDetail.parse((await c.get(`/v1/sources/${fx.sealed}`)).body);
    assert.ok(pdf(ALLOWED_TEXT, ALLOWED_BYTES).includes(ALLOWED_BYTES), 'the bytes-only marker is in the file\'s bytes');
    assert.ok(allowed.currentRevision.contentText.includes(ALLOWED_TEXT));
    assert.ok(sealed.currentRevision.contentText.includes(SEALED_TEXT));
    assert.deepEqual([allowed.aiAllowed, sealed.aiAllowed], [true, false]);
    for (const d of [allowed, sealed]) {
      assert.ok(!JSON.stringify(d).includes(ALLOWED_BYTES) && !JSON.stringify(d).includes(SEALED_BYTES), 'no bytes-only marker in what POII shows');
    }
    for (const marker of [ALLOWED_BYTES, SEALED_BYTES]) {
      const found = SearchResponse.parse((await c.get(`/v1/search?q=${marker}`)).body);
      assert.deepEqual(found.hits, [], `${marker} is found nowhere`);
    }
    // In AI context the never-send file is not there at all.
    const listed = SourceView.array().parse((await c.get('/v1/sources', AI)).body);
    assert.ok(listed.some(s => s.id === fx.allowed) && !listed.some(s => s.id === fx.sealed));
    const aiSearch = SearchResponse.parse((await c.get(`/v1/search?q=${SHARED}`, AI)).body);
    assert.ok(!aiSearch.hits.some(h => h.id === fx.sealed));
    assert.equal((await c.get(`/v1/sources/${fx.sealed}`, AI)).status, 409);
  });

  test('"Ask every time": the allowed file is previewed and sent as text; the never-send file is refused before anything is built', async () => {
    const preview = await c.post('/v1/ai/preview', { sourceId: fx.allowed });
    assert.equal(preview.status, 201, JSON.stringify(preview.body));
    const pv = AiPreviewResponse.parse(preview.body);
    stub.enqueue(recorded('anthropic.messages.ok.json'));
    const executed = await c.post('/v1/ai/execute', { previewId: pv.previewId });
    assert.equal(executed.status, 200, JSON.stringify(executed.body));
    assert.equal(AiExecuteResponse.parse(executed.body).outcome, 'ok');
    const refused = await c.post('/v1/ai/preview', { sourceId: fx.sealed });
    assert.deepEqual([refused.status, refused.body.error], [409, 'ai_not_allowed']);
  });

  test('"Ask once": a consent on the allowed file runs; no consent can be given on the never-send file', async () => {
    const granted = await c.post('/v1/ai/consents', { mode: 'once', subject: { kind: 'source', id: fx.allowed }, provider: 'anthropic', tasks: TASK_MID });
    assert.equal(granted.status, 201, JSON.stringify(granted.body));
    const consent = AiConsentView.parse(granted.body);
    stub.enqueue(recorded('anthropic.messages.ok.json'));
    const ran = await c.post('/v1/ai/run', { consentId: consent.id, reuse: false, sourceId: fx.allowed });
    assert.equal(ran.status, 200, JSON.stringify(ran.body));
    const refused = await c.post('/v1/ai/consents', { mode: 'once', subject: { kind: 'source', id: fx.sealed }, provider: 'anthropic', tasks: TASK_MID });
    assert.deepEqual([refused.status, refused.body.error], [409, 'ai_not_allowed']);
  });

  test('Ask POII over the workspace finds both files and sends only the allowed one; over the never-send file it is refused', async () => {
    const started = await c.post('/v1/chats', { message: `Which depot is ${SHARED}?`, scope: { kind: 'workspace' } });
    assert.equal(started.status, 201, JSON.stringify(started.body));
    const chatId = ChatCreatedResponse.parse(started.body).chatId;
    const previewed = await c.post(`/v1/chats/${chatId}/turns/1/preview`, {});
    assert.equal(previewed.status, 201, JSON.stringify(previewed.body));
    const p = ChatTurnPreviewResponse.parse(previewed.body);
    assert.ok(p.items.some(i => i.kind === 'passage' && i.sourceId === fx.allowed), JSON.stringify(p.items));
    assert.ok(!p.items.some(i => i.kind === 'passage' && i.sourceId === fx.sealed), 'the never-send file is left out');
    stub.enqueue(askAnswer());
    const sent = await c.post(`/v1/chats/${chatId}/turns/1/send`, { previewId: p.previewId });
    assert.equal(sent.status, 202, JSON.stringify(sent.body));
    await api!.app.get(JobRunner).drain();

    const overSealed = await c.post('/v1/chats', { message: `What does it say about ${SHARED}?`, scope: { kind: 'source', sourceId: fx.sealed } });
    assert.deepEqual([overSealed.status, overSealed.body.error], [409, 'ai_not_allowed']);
    const overAllowed = await c.post('/v1/chats', { message: `What does it say about ${SHARED}?`, scope: { kind: 'source', sourceId: fx.allowed } });
    assert.equal(overAllowed.status, 201, JSON.stringify(overAllowed.body));
  });

  test('no provider request, no line of the API\'s output and no audit event holds a never-send marker or any bytes-only marker', async () => {
    assert.ok(stub.calls.length >= 3, `${stub.calls.length} provider calls`);
    const sent = stub.calls.map(call => JSON.stringify(call.body));
    assert.ok(sent.some(body => body.includes(ALLOWED_TEXT)), 'the allowed file\'s text was sent (the check is not vacuous)');
    for (const marker of [SEALED_TEXT, SEALED_BYTES, ALLOWED_BYTES]) {
      assert.ok(!sent.some(body => body.includes(marker)), `${marker} in a provider request`);
    }
    const written = output!.text();
    assert.ok(written.includes('[Nest]'), 'the API\'s logger wrote while captured (the check is not vacuous)');
    for (const marker of [SEALED_TEXT, SEALED_BYTES, ALLOWED_BYTES, ALLOWED_TEXT, SEALED_NAME]) {
      assert.ok(!written.includes(marker), `${marker} in the API's output`);
    }
    const audit = JSON.stringify(await api!.db.orm.select({ action: auditEvent.action, details: auditEvent.details }).from(auditEvent));
    for (const marker of [SEALED_TEXT, SEALED_BYTES, ALLOWED_BYTES, SEALED_NAME]) {
      assert.ok(!audit.includes(marker), `${marker} in the audit`);
    }
  });
});
