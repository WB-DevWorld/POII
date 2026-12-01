// ADR-0015 §3 through the real HTTP API on a fresh, migrated database: the reading view marks every quoted
// passage where it sits (moved and lost passages included), counts waiting suggestions, and lists what changed.
// Nothing is mocked: real PostgreSQL, real storage directory, the fictional conversation fixture in fixtures/exports/.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { AI_CONTEXT_HEADER, ChangeView, ConversationImportResponse, ReadingView, RecordDetail, SourceView, WITHHELD_HEADER } from '@poii/contracts';
import { client, createFreshDatabase, skipIntegration, span, startApi, type Client, type TestApi } from './helpers.js';

const exportsDir = fileURLToPath(new URL('../../../fixtures/exports/', import.meta.url));
const BACKUP = 'c0ffee00-0000-4000-8000-00000000c001';

describe('reading view and changes (integration, fresh database)', { skip: skipIntegration }, () => {
  let db: { url: string; drop: () => Promise<void> } | undefined;
  let api: TestApi | undefined;
  let c: Client;

  before(async () => {
    db = await createFreshDatabase();
    api = await startApi(db.url);
    c = client(api.base);
  });

  after(async () => {
    await api?.close();
    await db?.drop();
  });

  const reading = async (sourceId: string, query = '', headers: Record<string, string> = {}) => {
    const r = await c.get(`/v1/sources/${sourceId}/reading${query}`, headers);
    assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 400));
    return { view: ReadingView.parse(r.body), headers: r.headers };
  };
  async function candidate(sourceId: string, content: string, needle: string, kind = 'decision') {
    const r = await c.post('/v1/records', {
      kind, title: needle, statementMode: 'quoted', statedRole: 'owner', evidence: [{ sourceId, ...span(content, needle) }],
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return RecordDetail.parse(r.body);
  }

  test('marks sit where each passage is; after a new revision a moved passage moves and a lost one is listed elsewhere', async () => {
    const v1 = '# Storage plan\n\nWe keep one region.\n\nBackups run nightly at 02:30.\n\nCosts are reviewed monthly.\n';
    const made = await c.post('/v1/sources', { title: 'Storage plan', kind: 'paste', content: v1 });
    assert.equal(made.status, 201);
    const source = SourceView.parse(made.body);
    assert.equal(source.candidateCount, 0);
    const region = await candidate(source.id, v1, 'We keep one region.');
    const backups = await candidate(source.id, v1, 'Backups run nightly at 02:30.', 'requirement');
    const costs = await candidate(source.id, v1, 'Costs are reviewed monthly.', 'fact');

    const first = (await reading(source.id)).view;
    assert.equal(first.layout.kind, 'document');
    assert.deepEqual(first.layout.blocks.map(b => b.type), ['heading', 'paragraph', 'paragraph', 'paragraph']);
    assert.equal(first.revision.isCurrent, true);
    assert.equal(first.revision.contentText, v1, 'the stored text comes back unchanged');
    assert.deepEqual(first.marks.map(m => m.recordId), [region.id, backups.id, costs.id], 'ordered by position');
    for (const mark of first.marks) {
      assert.equal(v1.slice(mark.startChar, mark.endChar), mark.record.title, 'each mark points at its exact passage');
      assert.equal(mark.anchorResult, 'exact');
    }
    assert.equal(first.source.candidateCount, 3);
    assert.deepEqual(first.elsewhere, []);

    // Confirm one; the count of waiting suggestions drops.
    assert.equal((await c.post(`/v1/records/${region.id}/confirm`, {})).status, 200);
    const listed = (await c.get('/v1/sources')).body as SourceView[];
    assert.equal(listed.find(s => s.id === source.id)!.candidateCount, 2);

    // A new revision: a heading is added (passages move) and the cost sentence is gone.
    const v2 = '# Storage plan\n\n## Decided\n\nWe keep one region.\n\nBackups run nightly at 02:30.\n';
    assert.equal((await c.post(`/v1/sources/${source.id}/revisions`, { content: v2 })).status, 201);
    const second = (await reading(source.id)).view;
    assert.equal(second.revision.revisionNo, 2);
    assert.deepEqual(second.marks.map(m => [m.recordId, m.anchorResult]), [[region.id, 'moved'], [backups.id, 'moved']]);
    for (const mark of second.marks) assert.equal(v2.slice(mark.startChar, mark.endChar), mark.record.title);
    assert.equal(second.elsewhere.length, 1);
    assert.deepEqual([second.elsewhere[0]!.recordId, second.elsewhere[0]!.anchorResult, second.elsewhere[0]!.revisionNo], [costs.id, 'lost', 1]);
    assert.equal(second.elsewhere[0]!.excerpt, 'Costs are reviewed monthly.');

    // The first revision still shows the lost passage in place; the moved ones are now listed elsewhere (revision 2).
    const old = (await reading(source.id, `?revisionId=${first.revision.id}`)).view;
    assert.equal(old.revision.isCurrent, false);
    assert.deepEqual(old.marks.map(m => [m.recordId, m.anchorResult]), [[costs.id, 'lost']]);
    assert.deepEqual(old.elsewhere.map(e => e.revisionNo).sort(), [2, 2]);

    assert.equal((await c.get(`/v1/sources/${source.id}/reading?revisionId=00000000-0000-7000-8000-000000000000`)).status, 404);
    assert.equal((await c.get(`/v1/sources/${source.id}/reading?revisionId=not-an-id`)).status, 400);
  });

  test('an imported conversation reads as messages, and a mark on a message lies inside that message', async () => {
    const file = JSON.parse(readFileSync(join(exportsDir, 'chatgpt-conversations.json'), 'utf8'));
    const imported = await c.post('/v1/imports/conversations', { file, fileName: 'conversations.json', conversationIds: [BACKUP] });
    assert.equal(imported.status, 200, JSON.stringify(imported.body));
    const sourceId = ConversationImportResponse.parse(imported.body).results[0]!.sourceId!;
    const before = (await reading(sourceId)).view;
    assert.equal(before.layout.kind, 'conversation');
    assert.equal(before.layout.format, 'conversation_import');
    const messages = before.layout.blocks.filter(b => b.type === 'message');
    assert.ok(messages.length >= 2);
    const text = before.revision.contentText;
    const first = messages[0]!;
    const firstLine = text.slice(first.ranges[0]![0], first.ranges[0]![1]);
    const needle = firstLine.slice(0, Math.min(40, firstLine.length));
    const record = await candidate(sourceId, text, needle);
    const after = (await reading(sourceId)).view;
    const mark = after.marks.find(m => m.recordId === record.id)!;
    assert.ok(first.ranges.some(([s, e]) => s <= mark.startChar && mark.endChar <= e), 'the passage lies inside the first message as shown');
  });

  test('in AI context a never-send source is refused, and records that may not go to AI are left out and counted', async () => {
    const content = 'Private notes\nThe vendor list is internal.\n';
    const secret = SourceView.parse((await c.post('/v1/sources', { title: 'Private', kind: 'paste', content, aiAllowed: false })).body);
    const refused = await c.get(`/v1/sources/${secret.id}/reading`, { [AI_CONTEXT_HEADER]: '1' });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.error, 'ai_not_allowed');

    // An allowed source quoted by a record that also quotes the never-send source.
    const open = 'Open notes\nThe vendor list is reviewed yearly.\n';
    const allowed = SourceView.parse((await c.post('/v1/sources', { title: 'Open', kind: 'paste', content: open })).body);
    const mixed = await c.post('/v1/records', {
      kind: 'fact', title: 'Vendor list', statementMode: 'quoted', statedRole: 'owner',
      evidence: [{ sourceId: allowed.id, ...span(open, 'The vendor list is reviewed yearly.') }, { sourceId: secret.id, ...span(content, 'The vendor list is internal.') }],
    });
    assert.equal(mixed.status, 201, JSON.stringify(mixed.body));
    const forPerson = (await reading(allowed.id)).view;
    assert.equal(forPerson.marks.length, 1);
    const forAi = await reading(allowed.id, '', { [AI_CONTEXT_HEADER]: '1' });
    assert.equal(forAi.view.marks.length, 0);
    assert.equal(forAi.headers.get(WITHHELD_HEADER.toLowerCase()), '1');
  });

  test('changes since a moment list every change to a record, newest first, with the record as it is now', async () => {
    const since = new Date().toISOString();
    const content = 'Change probe\nWe ship on Fridays.\n';
    const source = SourceView.parse((await c.post('/v1/sources', { title: 'Changes', kind: 'paste', content })).body);
    const record = await candidate(source.id, content, 'We ship on Fridays.');
    assert.equal((await c.post(`/v1/records/${record.id}/confirm`, {})).status, 200);
    const r = await c.get(`/v1/changes?since=${encodeURIComponent(since)}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const changes = (r.body as unknown[]).map(x => ChangeView.parse(x));
    const mine = changes.filter(x => x.record.id === record.id);
    assert.deepEqual(mine.map(x => x.changeKind), ['confirm', 'create']);
    assert.ok(mine.every(x => x.record.reviewState === 'confirmed'), 'the record as it is now');
    assert.ok(mine[0]!.changedByDisplayName.length > 0);
    const future = await c.get(`/v1/changes?since=${encodeURIComponent(new Date(Date.now() + 60_000).toISOString())}`);
    assert.deepEqual(future.body, []);
    assert.equal((await c.get('/v1/changes')).status, 400, 'since is required');
  });
});
