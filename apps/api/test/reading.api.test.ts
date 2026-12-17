// ADR-0015 §3 through the real HTTP API on a fresh, migrated database: the reading view marks every quoted
// passage where it sits (moved and lost passages included), counts waiting suggestions, and lists what changed.
// Nothing is mocked: real PostgreSQL, real storage directory, the fictional conversation fixture in fixtures/exports/.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  AI_CONTEXT_HEADER, ChangeView, ConversationImportResponse, CreatedTokenResponse, ReadingView, RecordDetail, SourceView, WITHHELD_HEADER,
} from '@poii/contracts';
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

  test('mine=1 lists only the changes the caller made (a token\'s own for a token), each with where it is filed; without it the answer is as before', async () => {
    const since = new Date().toISOString();
    const content = 'Mine probe\nThe build runs nightly.\nThe office opens at nine.\n';
    const source = SourceView.parse((await c.post('/v1/sources', { title: 'Mine probe', kind: 'paste', content })).body);
    const project = (await c.post('/v1/projects', { name: 'Mine probe project' })).body as { id: string };
    assert.equal((await c.post('/v1/filing', { sourceIds: [source.id], projectId: project.id, home: true })).status, 200);
    const owned = await candidate(source.id, content, 'The build runs nightly.');
    assert.equal((await c.post(`/v1/records/${owned.id}/confirm`, {})).status, 200);

    // A token acts as its own actor: what it proposes is its change, not the owner's.
    const minted = await c.post('/v1/tokens', { name: 'mine probe', scopes: ['read', 'propose'], expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
    assert.equal(minted.status, 201, JSON.stringify(minted.body));
    const asToken = { authorization: `Bearer ${CreatedTokenResponse.parse(minted.body).secret}` };
    const proposed = await c.post('/v1/records', {
      kind: 'fact', title: 'The office opens at nine.', statementMode: 'quoted', statedRole: 'owner',
      evidence: [{ sourceId: source.id, ...span(content, 'The office opens at nine.') }],
    }, asToken);
    assert.equal(proposed.status, 201, JSON.stringify(proposed.body));
    const byToken = RecordDetail.parse(proposed.body);

    const q = `/v1/changes?since=${encodeURIComponent(since)}`;
    const list = async (path: string, headers: Record<string, string> = {}) => {
      const r = await c.get(path, headers);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      return { raw: r.body as Array<Record<string, unknown>>, rows: (r.body as unknown[]).map(x => ChangeView.parse(x)) };
    };
    const kinds = (rows: ChangeView[]) => rows.map(x => `${x.record.id === owned.id ? 'owned' : x.record.id === byToken.id ? 'byToken' : x.record.id}:${x.changeKind}`);

    // Without mine (and with mine=0): everyone's changes, each row exactly as before (the same fields in the same
    // order, no filedIn), and the same bytes either way.
    const all = await list(q);
    assert.deepEqual(kinds(all.rows), ['byToken:create', 'owned:confirm', 'owned:create']);
    for (const row of all.raw) assert.deepEqual(Object.keys(row), ['changeKind', 'versionNo', 'changedAt', 'changedByDisplayName', 'note', 'record']);
    const bytes = async (path: string) => (await fetch(`${api!.base}${path}`, { headers: { accept: 'application/json' } })).text();
    assert.equal(await bytes(`${q}&mine=0`), await bytes(q));
    assert.equal(await bytes(`${q}&mine=0&limit=2`), await bytes(`${q}&limit=2`));

    // mine=1: only the owner's own, each with the project its source is filed in.
    const place = { projectId: project.id, projectName: 'Mine probe project', home: true, folderId: null, folderPath: null };
    const ownerMine = await list(`${q}&mine=1`);
    assert.deepEqual(kinds(ownerMine.rows), ['owned:confirm', 'owned:create']);
    assert.ok(ownerMine.rows.every(x => x.changedByDisplayName === all.rows[1]!.changedByDisplayName));
    assert.ok(ownerMine.rows.every(x => JSON.stringify(x.filedIn) === JSON.stringify([place])), JSON.stringify(ownerMine.raw));
    // For the token, its own actor's: what it proposed, filed where its source is.
    const tokenMine = await list(`${q}&mine=1`, asToken);
    assert.deepEqual(kinds(tokenMine.rows), ['byToken:create']);
    assert.equal(tokenMine.rows[0]!.changedByDisplayName, 'Token: mine probe');
    assert.deepEqual(tokenMine.rows[0]!.filedIn, [place]);

    // The owner confirms what the token proposed: that confirmation is the owner's; the token's list is unchanged.
    assert.equal((await c.post(`/v1/records/${byToken.id}/confirm`, {})).status, 200);
    assert.deepEqual(kinds((await list(`${q}&mine=1`)).rows), ['byToken:confirm', 'owned:confirm', 'owned:create']);
    assert.deepEqual(kinds((await list(`${q}&mine=1&limit=1`)).rows), ['byToken:confirm'], 'newest first, limit as before');
    assert.deepEqual(kinds((await list(`${q}&mine=1`, asToken)).rows), ['byToken:create']);

    // Filed nowhere: an empty list. In AI context a record that may not go to AI is left out, as without mine.
    const secret = 'Mine secret\nThe vendor list is internal.\n';
    const never = SourceView.parse((await c.post('/v1/sources', { title: 'Mine secret', kind: 'paste', content: secret, aiAllowed: false })).body);
    const hidden = await candidate(never.id, secret, 'The vendor list is internal.', 'fact');
    const withHidden = await list(`${q}&mine=1`);
    assert.deepEqual(withHidden.rows.find(x => x.record.id === hidden.id)?.filedIn, []);
    const forAi = await list(`${q}&mine=1`, { [AI_CONTEXT_HEADER]: '1' });
    assert.ok(!forAi.rows.some(x => x.record.id === hidden.id));
    assert.deepEqual(kinds(forAi.rows), ['byToken:confirm', 'owned:confirm', 'owned:create']);

    // Nothing was written by asking.
    assert.deepEqual(kinds((await list(q)).rows), [`${hidden.id}:create`, 'byToken:confirm', 'byToken:create', 'owned:confirm', 'owned:create']);
    for (const bad of ['2', 'yes', 'true']) assert.equal((await c.get(`${q}&mine=${bad}`)).status, 400, `mine=${bad}`);
  });
});
