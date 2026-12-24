// ADR-0029 meetings through real HTTP on a fresh database. The transcription provider is MOCKED: a stub fetch stands in
// for OpenAI; no sound is ever sent anywhere.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { MEETING_AUDIO_SAMPLE_RATE, MeetingRecordingPartResponse, MeetingStatus, MeetingTranscriptResponse } from '@poii/contracts';
import { NestFactory } from '@nestjs/core';
import { eq } from 'drizzle-orm';
import { createTranscription, wavSeconds } from '../src/ai/transcription.js';
import { configureHttpApp, createApp, createPorts } from '../src/app.module.js';
import { config } from '../src/config.js';
import { createDb } from '../src/db/client.js';
import { aiUsage, record, source, sourceRevision } from '../src/db/schema/index.js';
import { client, createFreshDatabase, skipIntegration, startApi, type TestApi } from './helpers.js';

const vtt = readFileSync(new URL('../../../fixtures/meetings/lanternfish.vtt', import.meta.url), 'utf8');

export function wav(seconds: number, rate = MEETING_AUDIO_SAMPLE_RATE): Buffer {
  const data = Buffer.alloc(seconds * MEETING_AUDIO_SAMPLE_RATE * 2);
  const head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + data.length, 4); head.write('WAVEfmt ', 8); head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

test('a part\'s length is read from its bytes; anything but 16 kHz mono WAV is refused', () => {
  assert.equal(wavSeconds(wav(2)), 2);
  assert.throws(() => wavSeconds(wav(2, 44_100)), /16 kHz/);
  assert.throws(() => wavSeconds(wav(2).subarray(0, 100)), /16 kHz/);
  assert.throws(() => wavSeconds(wav(301)), /at most 300/);
});

describe('meetings (integration)', { skip: skipIntegration }, () => {
  let fresh: Awaited<ReturnType<typeof createFreshDatabase>>;
  before(async () => { fresh = await createFreshDatabase(); });
  after(async () => { await fresh?.drop(); });

  test('off by default: every path answers 404', async () => {
    const api = await startApi(fresh.url);
    try {
      const c = client(api.base);
      assert.equal((await c.get('/v1/meetings/status')).status, 404);
      assert.equal((await c.post('/v1/meetings/transcripts', { title: 'T', content: 'x' })).status, 404);
    } finally { await api.close(); }
  });

  test('a transcript becomes one source, its decisions candidates, and again nothing', async () => {
    const api = await startApi(fresh.url, { POII_MEETINGS_ENABLED: 'true' });
    try {
      const c = client(api.base);
      const status = MeetingStatus.parse((await c.get('/v1/meetings/status')).body);
      assert.equal(status.recording.available, false);
      assert.match(status.recording.reason!, /No provider/);
      const body = { title: 'Stock review', content: vtt, fileName: 'stock.vtt', startedAt: '2026-03-02T09:00:00Z', aiAllowed: false, proposeDecisions: true };
      const reply = await c.post('/v1/meetings/transcripts', body);
      assert.equal(reply.status, 200, JSON.stringify(reply.body));
      const made = MeetingTranscriptResponse.parse(reply.body);
      assert.deepEqual([made.outcome, made.proposed, made.decisionSentences, made.speakers], ['created', 2, 2, ['Dana Reed', 'Kofi Mensah']]);
      const records = await api.db.orm.select().from(record);
      assert.equal(records.length, 2);
      for (const r of records) assert.deepEqual([r.reviewState, r.lifecycleStatus, r.statedRole, r.statedByActorId, r.aiAllowed], ['candidate', 'proposed', 'unknown', null, false]);
      const again = MeetingTranscriptResponse.parse((await c.post('/v1/meetings/transcripts', body)).body);
      assert.deepEqual([again.outcome, again.sourceId, again.proposed], ['unchanged', made.sourceId, 0]);
      assert.deepEqual((await c.post(`/v1/meetings/${made.sourceId}/proposals`)).body, { proposed: 0, decisionSentences: 2 });
      assert.equal((await c.post('/v1/meetings/transcripts', { title: 'T', content: 'WEBVTT\n' })).body.error, 'empty_transcript');
      assert.equal((await c.post('/v1/meetings/recordings/parts', part(randomUUID(), 1))).status, 503);
      const paste = await c.post('/v1/sources', { title: 'Not a meeting', kind: 'paste', content: 'We decided to stop here.' });
      assert.equal((await c.post(`/v1/meetings/${paste.body.id}/proposals`)).body.error, 'not_a_meeting');
    } finally { await api.close(); }
  });

  const part = (meetingId: string, n: number, extra: Record<string, unknown> = {}) => ({
    meetingId, title: 'Weekly', startedAt: '2026-03-02T09:00:00Z', part: n, offsetMs: (n - 1) * 60_000, audioBase64: wav(60).toString('base64'),
    aiAllowed: true, noticeGiven: true, provider: 'openai', ...extra,
  });

  async function startRecordingApi(answers: Array<() => Response>, env: Record<string, string> = {}): Promise<TestApi & { sent: FormData[] }> {
    const storageDir = mkdtempSync(join(tmpdir(), 'poii-test-meetings-'));
    const settings = config({
      DATABASE_URL: fresh.url, GIT_SHA: 'test', PORT: '0', POII_STORAGE_LOCAL_DIR: storageDir, POII_MEETINGS_ENABLED: 'true',
      POII_AI_ENABLED: 'true', OPENAI_API_KEY: 'test-not-a-real-key', POII_AI_TRANSCRIPTION_PROVIDER: 'openai', ...env,
    });
    const db = createDb(fresh.url, 4);
    const sent: FormData[] = [];
    const ports = {
      ...createPorts(settings, db),
      transcription: createTranscription(settings, async (url, init) => {
        assert.equal(url, 'https://api.openai.com/v1/audio/transcriptions');
        sent.push(init.body as FormData);
        return (answers.shift() ?? (() => { throw new Error('nothing queued'); }))();
      }),
    };
    const { module } = createApp(settings, db, ports);
    const app = await NestFactory.create(module, { logger: false, bodyParser: false });
    configureHttpApp(app, ports);
    await app.listen(0, '127.0.0.1');
    return {
      base: (await app.getUrl()).replace('[::1]', '127.0.0.1'), app, db, settings, ports, storageDir, sent,
      close: async () => { await app.close(); await db.close(); rmSync(storageDir, { recursive: true, force: true }); },
    };
  }
  const heard = (text: string, seconds = 60) => () => Response.json({ text, languages: [], usage: { type: 'duration', seconds } });

  test('a recording grows part by part, is paid for once, and stays under the caps', async () => {
    const api = await startRecordingApi([
      heard('We decided to move the launch to April.'), heard(''), heard('Decision: Kofi writes it down.', 61),
      () => Response.json({ error: { code: 'server_error' } }, { status: 500 }),
    ], { POII_AI_TRANSCRIPTION_MAX_MINUTES: '4' });
    try {
      const c = client(api.base);
      const id = randomUUID();
      const rows = () => api.db.orm.select().from(aiUsage).where(eq(aiUsage.previewId, id)).orderBy(aiUsage.createdAt);
      assert.equal(MeetingStatus.parse((await c.get('/v1/meetings/status')).body).recording.usdPerHour, 0.27);
      assert.equal((await c.post('/v1/meetings/recordings/parts', part(id, 1, { noticeGiven: false }))).status, 400);
      assert.equal((await c.post('/v1/meetings/recordings/parts', part(id, 2))).body.error, 'part_out_of_order');
      assert.equal(api.sent.length, 0);

      const one = MeetingRecordingPartResponse.parse((await c.post('/v1/meetings/recordings/parts', part(id, 1))).body);
      assert.deepEqual([one.outcome, one.costUsd], ['added', 0.0045]);
      assert.equal(api.sent[0]!.get('model'), 'gpt-transcribe');
      const again = MeetingRecordingPartResponse.parse((await c.post('/v1/meetings/recordings/parts', part(id, 1))).body);
      assert.deepEqual([again.outcome, again.text, again.costUsd], ['already_added', 'We decided to move the launch to April.', null]);
      assert.equal(api.sent.length, 1);
      assert.equal((await c.post('/v1/meetings/recordings/parts', part(id, 2))).body.text, '');
      assert.equal((await c.post('/v1/meetings/recordings/parts', part(id, 3))).body.outcome, 'added');
      // The provider said 61 seconds for the third part: the ledger takes the longer count.
      assert.deepEqual((await rows()).map(r => [r.state, r.actualMicroUsd, r.task]), [['settled', 4500, 'transcribe'], ['settled', 4500, 'transcribe'], ['settled', 4575, 'transcribe']]);
      // 181 of 240 seconds are used, so a fourth minute no longer fits: refused before anything is sent.
      assert.equal((await c.post('/v1/meetings/recordings/parts', part(id, 4))).body.error, 'recording_too_long');
      assert.equal(api.sent.length, 3);

      const revisions = await api.db.orm.select().from(sourceRevision).where(eq(sourceRevision.sourceId, one.sourceId)).orderBy(sourceRevision.revisionNo);
      assert.equal(revisions.length, 3);
      assert.ok(revisions[2]!.contentText.startsWith(revisions[0]!.contentText));
      assert.deepEqual((await c.post(`/v1/meetings/${one.sourceId}/proposals`)).body, { proposed: 2, decisionSentences: 2 });

      // A refused request costs nothing and adds nothing.
      const other = randomUUID();
      const failed = await c.post('/v1/meetings/recordings/parts', part(other, 1));
      assert.deepEqual([failed.status, failed.body.error], [502, 'transcription_failed']);
      assert.equal((await api.db.orm.select().from(aiUsage).where(eq(aiUsage.previewId, other)))[0]!.actualMicroUsd, 0);
      assert.equal((await api.db.orm.select().from(source).where(eq(source.originKey, `meeting-recording:${other}`))).length, 0);

      // A meeting deleted while it is recorded is not brought back, and nothing more is sent.
      for (const r of await api.db.orm.select().from(record).where(eq(record.title, 'Decision: Kofi writes it down.'))) await c.del(`/v1/records/${r.id}`);
      assert.ok((await c.del(`/v1/sources/${one.sourceId}`, { reason: 'test' })).status < 300);
      assert.equal((await c.post('/v1/meetings/recordings/parts', part(id, 1))).body.error, 'meeting_deleted');
      assert.equal(api.sent.length, 4);
    } finally { await api.close(); }
  });

  test('at the cap nothing is sent', async () => {
    const api = await startRecordingApi([], { POII_AI_DAILY_CAP_USD_OPENAI: '0.001' });
    try {
      assert.equal((await client(api.base).post('/v1/meetings/recordings/parts', part(randomUUID(), 1))).body.error, 'cap_reached');
      assert.equal(api.sent.length, 0);
    } finally { await api.close(); }
  });
});
