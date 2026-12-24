// ADR-0023 §8, "a new readable copy is made from it only when a person asks" (docs/conversation-import.md, "When the
// importer changes"): POST /v1/sources/:id/revisions/from-original through the real HTTP API, on a fresh, migrated
// database, with real jobs and a real storage directory. The one thing a change of the importer changes, its version
// (and, where a test needs other text, what it renders), is raised here by mocking textMakers.current; everything else
// is the real code. The conversations are the fictional fixtures.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  ConversationImportResponse, JobView, RecordDetail, RevisionFromOriginalResponse, RevisionFromOriginalResult, SourceArrivalView, SourceDetail,
  type RawExportHeld,
} from '@poii/contracts';
import { and, count, eq } from 'drizzle-orm';
import { auditEvent, job, sourceRevision } from '../src/db/schema/index.js';
import { readableFromRawExport, type ReadableFromRawExport } from '../src/domain/export-library.js';
import { JobRunner } from '../src/jobs/job-runner.js';
import { originalStorageKey } from '../src/modules/sources/originals.service.js';
import { REVISION_FROM_ORIGINAL } from '../src/modules/sources/revision-from-original.service.js';
import { revisionStorageKey } from '../src/modules/sources/sources.service.js';
import { CONVERSATION_TEXT_MADE_BY, textMakers } from '../src/modules/sources/text-makers.js';
import { client, createFreshDatabase, skipIntegration, span, startApi, type Client, type TestApi } from './helpers.js';

const exportsDir = fileURLToPath(new URL('../../../fixtures/exports/', import.meta.url));
const LANTERNFISH = (JSON.parse(readFileSync(join(exportsDir, 'chatgpt-conversations.json'), 'utf8')) as Array<Record<string, unknown>>)[0]!;
const sha = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const IMPORTER = CONVERSATION_TEXT_MADE_BY;
const ROUTE = (sourceId: string) => `/v1/sources/${sourceId}/revisions/from-original`;

/** The Lanternfish conversation under an id of its own, so each test has a source of its own. */
function freshConversation(): Record<string, unknown> {
  const id = randomUUID();
  return { ...LANTERNFISH, conversation_id: id, id };
}

/**
 * A newer importer, as a change of the conversation importer would make one: version 2. By default it renders what
 * version 1 renders; `render` changes the text it makes from the same bytes.
 */
function newerImporter(t: TestContext, render?: (made: Extract<ReadableFromRawExport, { ok: true }>) => ReadableFromRawExport) {
  const make = (bytes: Uint8Array): ReadableFromRawExport => {
    const made = readableFromRawExport(bytes);
    return made.ok && render ? render(made) : made;
  };
  t.mock.method(textMakers, 'current', (name: string) => (name === IMPORTER ? { name, version: 2, make } : null));
}

/**
 * Version 2's other text: a longer sentence under the title (everything after it moves) and a question it leaves out
 * (a mark on it is lost). The title before them stays where it was.
 */
const otherText = (made: Extract<ReadableFromRawExport, { ok: true }>): ReadableFromRawExport => {
  const content = made.content
    .replace('Imported conversation. Provider:', 'Imported conversation, read again by a newer importer. Provider:')
    .replace('> What about 03:00 UTC instead?', '> [a question this importer leaves out]');
  assert.notEqual(content, made.content);
  return { ...made, content, contentSha256: sha(content) };
};

describe('a new readable copy from the held raw export, when a person asks (integration, fresh database)', { skip: skipIntegration }, () => {
  let db: { url: string; drop: () => Promise<void> } | undefined;
  let api: TestApi;
  let c: Client;
  let runner: JobRunner;

  before(async () => {
    db = await createFreshDatabase();
    api = await startApi(db.url);
    c = client(api.base);
    runner = api.app.get(JobRunner);
  });
  after(async () => {
    await api?.close();
    await db?.drop();
  });

  /** Imports one conversation; with `keepRaw` as the exact text of the file, so its raw export is held. */
  async function importOne(conversation: Record<string, unknown>, keepRaw = true): Promise<string> {
    const file = [conversation];
    const r = await c.post('/v1/imports/conversations', {
      fileName: 'conversations.json', conversationIds: [conversation.conversation_id],
      ...(keepRaw ? { fileText: JSON.stringify(file, null, 2) } : { file }),
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const [result] = ConversationImportResponse.parse(r.body).results;
    assert.equal(result!.outcome, 'created');
    assert.equal(result!.rawExport, keepRaw ? 'held' : 'not_held');
    return result!.sourceId!;
  }

  const detail = async (sourceId: string) => {
    const r = await c.get(`/v1/sources/${sourceId}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return SourceDetail.parse(r.body);
  };
  const stored = (key: string) => join(api.storageDir, ...key.split('/'));
  const heldKey = async (sourceId: string) => originalStorageKey(sourceId, ((await detail(sourceId)).rawExport as RawExportHeld).sha256);
  const events = async (sourceId: string, action: string) => Number((await api.db.orm.select({ n: count() }).from(auditEvent)
    .where(and(eq(auditEvent.action, action), eq(auditEvent.targetId, sourceId))))[0]!.n);
  const jobsFor = async (sourceId: string) =>
    (await api.db.orm.select().from(job).where(eq(job.kind, REVISION_FROM_ORIGINAL))).filter(j => j.payload.sourceId === sourceId).length;
  const refusal = async (sourceId: string, headers: Record<string, string> = {}) => {
    const r = await c.post(ROUTE(sourceId), {}, headers);
    return [r.status, r.body?.error] as const;
  };
  async function started(sourceId: string): Promise<string> {
    const r = await c.post(ROUTE(sourceId), {});
    assert.equal(r.status, 202, JSON.stringify(r.body));
    return RevisionFromOriginalResponse.parse(r.body).jobId;
  }
  async function ran(jobId: string): Promise<JobView> {
    await runner.drain();
    const r = await c.get(`/v1/jobs/${jobId}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return JobView.parse(r.body);
  }
  async function mark(sourceId: string, text: string, needle: string): Promise<string> {
    const r = await c.post('/v1/records', {
      kind: 'decision', title: needle.slice(0, 60), statementMode: 'quoted', statedRole: 'unknown', evidence: [{ sourceId, ...span(text, needle) }],
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return RecordDetail.parse(r.body).id;
  }
  const evidenceOf = async (recordId: string) => {
    const r = await c.get(`/v1/records/${recordId}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return RecordDetail.parse(r.body).evidence[0]!;
  };

  test('refused at once, with a plain code, when there is nothing to make again; nothing is written', async () => {
    const pasted = await c.post('/v1/sources', { title: 'A pasted note', kind: 'paste', content: `Nothing imported here ${randomUUID()}` });
    assert.equal(pasted.status, 201);
    assert.deepEqual(await refusal(pasted.body.id), [409, 'not_a_conversation_import']);

    // Imported as parsed JSON: the readable copy is all POII holds.
    const parsed = await importOne(freshConversation(), false);
    assert.equal((await detail(parsed)).rawExport.state, 'not_held');
    assert.deepEqual(await refusal(parsed), [409, 'raw_export_not_held']);

    // Held, and made by the importer this POII runs now.
    const held = await importOne(freshConversation());
    const source = await detail(held);
    assert.deepEqual(source.currentRevision.textMadeBy, { name: IMPORTER, version: 1, currentVersion: 1 });
    assert.deepEqual(await refusal(held), [409, 'readable_copy_current']);

    assert.deepEqual(await refusal(randomUUID()), [404, 'not_found']);

    // Only a person asks, as only a person reads the raw export: a token with `propose` is refused.
    const made = await c.post('/v1/tokens', { name: 'proposer', scopes: ['read', 'propose'], expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.deepEqual(await refusal(held, { authorization: `Bearer ${made.body.secret}` }), [403, 'forbidden']);

    for (const id of [pasted.body.id as string, parsed, held]) {
      assert.equal(await jobsFor(id), 0, 'no job was started');
      assert.equal(await events(id, REVISION_FROM_ORIGINAL), 0);
      assert.equal((await detail(id)).revisionCount, 1);
    }
  });

  test('with a newer importer, the held bytes are checked first: missing or changed is refused, and nothing changes', async t => {
    const sourceId = await importOne(freshConversation());
    newerImporter(t);
    // Every revision says which version made its text and which one runs now: what the Reader offers the button on.
    assert.deepEqual((await detail(sourceId)).currentRevision.textMadeBy, { name: IMPORTER, version: 1, currentVersion: 2 });

    const path = stored(await heldKey(sourceId));
    const bytes = readFileSync(path);
    renameSync(path, `${path}.away`);
    assert.deepEqual(await refusal(sourceId), [409, 'original_missing']);
    renameSync(`${path}.away`, path);

    // One byte changed, the size the same: only the SHA-256 tells.
    const changed = Buffer.from(bytes);
    const at = changed.indexOf(0x20);
    changed[at] = 0x09;
    writeFileSync(path, changed);
    assert.deepEqual(await refusal(sourceId), [409, 'original_changed']);
    writeFileSync(path, bytes);

    assert.equal(await jobsFor(sourceId), 0);
    assert.equal(await events(sourceId, REVISION_FROM_ORIGINAL), 0);
    assert.equal((await detail(sourceId)).revisionCount, 1);
  });

  test('the newer importer makes the same text: no new revision, and the revision says the newer version made it', async t => {
    const sourceId = await importOne(freshConversation());
    const before = await detail(sourceId);
    newerImporter(t);

    const jobId = await started(sourceId);
    assert.equal(await started(sourceId), jobId, 'asking again while it waits gives the same job');
    const done = await ran(jobId);
    assert.equal(done.status, 'succeeded', JSON.stringify(done));
    assert.deepEqual(RevisionFromOriginalResult.parse(done.result), {
      outcome: 'same_text', sourceId, fromRevisionId: before.currentRevision.id, revisionId: before.currentRevision.id, revisionNo: 1,
      previousTextMadeBy: { name: IMPORTER, version: 1 }, textMadeBy: { name: IMPORTER, version: 2 }, reanchored: { exact: 0, moved: 0, lost: 0 },
    });

    const after = await detail(sourceId);
    assert.equal(after.revisionCount, 1);
    assert.equal(after.currentRevision.contentText, before.currentRevision.contentText);
    assert.deepEqual(after.currentRevision.original, before.currentRevision.original);
    assert.deepEqual(after.currentRevision.textMadeBy, { name: IMPORTER, version: 2, currentVersion: 2 });
    assert.equal(await events(sourceId, REVISION_FROM_ORIGINAL), 1, 'one audit event');
    assert.deepEqual(await refusal(sourceId), [409, 'readable_copy_current']);
  });

  test('the newer importer makes other text: a new revision from the same original, every mark re-anchored (exact, moved, lost)', async t => {
    const sourceId = await importOne(freshConversation());
    const first = await detail(sourceId);
    const text = first.currentRevision.contentText;
    const exact = await mark(sourceId, text, 'Lanternfish backup window');
    const moved = await mark(sourceId, text, 'Run it at 02:00 UTC, when order volume is lowest.');
    const lost = await mark(sourceId, text, 'What about 03:00 UTC instead?');
    const lostBefore = await evidenceOf(lost);
    const raw = first.rawExport as RawExportHeld;
    newerImporter(t, otherText);

    const done = await ran(await started(sourceId));
    assert.equal(done.status, 'succeeded', JSON.stringify(done));
    const result = RevisionFromOriginalResult.parse(done.result);
    assert.equal(result.outcome, 'revision_added');
    assert.deepEqual(
      [result.fromRevisionId, result.revisionNo, result.previousTextMadeBy, result.textMadeBy, result.reanchored],
      [first.currentRevision.id, 2, { name: IMPORTER, version: 1 }, { name: IMPORTER, version: 2 }, { exact: 1, moved: 1, lost: 1 }],
    );

    // The new revision: the text version 2 makes, from the very same original.
    const now = await detail(sourceId);
    const fromBytes = readableFromRawExport(readFileSync(stored(originalStorageKey(sourceId, raw.sha256))));
    assert.ok(fromBytes.ok);
    const expected = otherText(fromBytes);
    assert.ok(expected.ok);
    assert.equal(now.revisionCount, 2);
    assert.equal(now.currentRevision.id, result.revisionId);
    assert.equal(now.currentRevision.contentText, expected.content);
    assert.deepEqual(now.revisions.map(r => r.original), [first.currentRevision.original, first.currentRevision.original]);
    assert.deepEqual(now.revisions.map(r => r.textMadeBy), [
      { name: IMPORTER, version: 1, currentVersion: 2 }, { name: IMPORTER, version: 2, currentVersion: 2 },
    ]);
    assert.deepEqual(now.rawExport, { ...raw, revisionId: result.revisionId, textMadeBy: { name: IMPORTER, version: 2, currentVersion: 2 } });
    // Both revisions name one stored object; no copy of the new text is stored.
    const rows = await api.db.orm.select({ id: sourceRevision.id, storageKey: sourceRevision.storageKey }).from(sourceRevision)
      .where(eq(sourceRevision.sourceId, sourceId)).orderBy(sourceRevision.revisionNo);
    assert.deepEqual(rows.map(r => r.storageKey), [originalStorageKey(sourceId, raw.sha256), originalStorageKey(sourceId, raw.sha256)]);
    assert.equal(existsSync(stored(revisionStorageKey(sourceId, result.revisionId))), false);
    for (const revisionId of [first.currentRevision.id, result.revisionId]) {
      const r = await fetch(`${api.base}/v1/sources/${sourceId}/original?revisionId=${revisionId}`);
      assert.equal(r.status, 200);
      assert.equal(sha(Buffer.from(await r.arrayBuffer())), raw.sha256, 'each revision reads the same raw export');
    }
    // The earlier revision is as it was.
    const old = await c.get(`/v1/sources/${sourceId}/revisions/${first.currentRevision.id}`);
    assert.equal(old.body.contentText, text);

    // Marks: the title did not move; the answer moved with the longer sentence above it; the question left out is lost,
    // kept on the revision it was made on, never silently re-pointed.
    const shift = 'Imported conversation, read again by a newer importer.'.length - 'Imported conversation.'.length;
    const e1 = await evidenceOf(exact);
    assert.deepEqual([e1.revisionId, e1.anchorResult, e1.locator.startChar], [result.revisionId, 'exact', span(text, 'Lanternfish backup window').startChar]);
    const e2 = await evidenceOf(moved);
    assert.deepEqual([e2.revisionId, e2.anchorResult, e2.locator.startChar], [result.revisionId, 'moved', span(text, 'Run it at 02:00 UTC').startChar + shift]);
    assert.equal(now.currentRevision.contentText.slice(e2.locator.startChar, e2.locator.endChar), 'Run it at 02:00 UTC, when order volume is lowest.');
    const e3 = await evidenceOf(lost);
    assert.deepEqual([e3.revisionId, e3.anchorResult, e3.locator], [first.currentRevision.id, 'lost', lostBefore.locator]);

    // One audit event says it all; it is not also a plain added revision. The arrival is recorded as for any revision.
    assert.equal(await events(sourceId, REVISION_FROM_ORIGINAL), 1);
    assert.equal(await events(sourceId, 'source.revision_added'), 0);
    const event = (await api.db.orm.select().from(auditEvent).where(and(eq(auditEvent.action, REVISION_FROM_ORIGINAL), eq(auditEvent.targetId, sourceId))))[0]!;
    assert.deepEqual(
      [event.details.outcome, event.details.revisionId, event.details.originalSha256, event.details.jobId, event.details.reanchored],
      ['revision_added', result.revisionId, raw.sha256, done.id, { exact: 1, moved: 1, lost: 1 }],
    );
    const arrivals = SourceArrivalView.array().parse((await c.get(`/v1/sources/${sourceId}/arrivals`)).body);
    assert.deepEqual([arrivals.at(-1)!.outcome, arrivals.at(-1)!.revisionId], ['revision_added', result.revisionId]);

    // Made by the version that runs now: nothing more to make.
    assert.deepEqual(await refusal(sourceId), [409, 'readable_copy_current']);
    // Deleting the source removes the one object both revisions named.
    assert.ok(existsSync(stored(originalStorageKey(sourceId, raw.sha256))));
    assert.equal((await c.del(`/v1/sources/${sourceId}`, {})).status, 204);
    assert.equal(existsSync(stored(originalStorageKey(sourceId, raw.sha256))), false);
  });

  test('the job checks everything again when it runs: a newer version, missing bytes or an export the importer cannot read end it with its code, once', async t => {
    let render: ((made: Extract<ReadableFromRawExport, { ok: true }>) => ReadableFromRawExport) | undefined = otherText;
    newerImporter(t, made => (render ? render(made) : made));
    const failed = async (jobId: string, code: string) => {
      const done = await ran(jobId);
      assert.deepEqual([done.status, done.error?.code, done.attempts], ['failed', code, 1], JSON.stringify(done));
      return done;
    };

    // A version added by hand after the person asked: theirs to look at first.
    const a = await importOne(freshConversation());
    const aText = (await detail(a)).currentRevision.contentText;
    const aJob = await started(a);
    assert.equal((await c.post(`/v1/sources/${a}/revisions`, { content: `${aText}\nA line added by hand.\n` })).status, 201);
    await failed(aJob, 'revision_changed');
    assert.equal((await detail(a)).revisionCount, 2);
    assert.equal(await events(a, REVISION_FROM_ORIGINAL), 0);

    // The bytes went missing after it was asked for.
    const b = await importOne(freshConversation());
    const bJob = await started(b);
    const path = stored(await heldKey(b));
    renameSync(path, `${path}.away`);
    await failed(bJob, 'original_missing');
    renameSync(`${path}.away`, path);
    assert.equal((await detail(b)).revisionCount, 1);

    // The newer importer cannot read this export: its reason (which can quote the export) is not passed on.
    render = () => ({ ok: false, reason: 'a reason quoting the export: Lanternfish' });
    const d = await importOne(freshConversation());
    const dDone = await failed(await started(d), 'original_unreadable');
    assert.ok(!dDone.error!.message.includes('Lanternfish'), dDone.error!.message);
    assert.equal((await detail(d)).revisionCount, 1);
    assert.equal(await events(d, REVISION_FROM_ORIGINAL), 0);
  });
});
