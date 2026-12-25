// Deleting a source clears it and the import items holding the same content. One invented person with an unmistakable name is
// in a pasted, revised, quoted, asked-about source and in an imported one; after both are deleted, no column of any table has
// the name, and neither do the stored files of the sources and items. Real HTTP and jobs on a fresh, migrated database, AI off.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { after, before, describe, test } from 'node:test';
import { ImportBatchView, ImportItemList } from '@poii/contracts';
import { JobRunner } from '../src/jobs/job-runner.js';
import { download, makeBackup, uploadFile } from './backup-helpers.js';
import { client, createFreshDatabase, nonce, skipIntegration, span, startApi, type Client, type Reply, type TestApi } from './helpers.js';
import { makeZip } from './zip-writer.js';

const NAME = 'Zebulonquark';
const said = `${NAME} asked for a refund on Monday.`;
const note = (tag: string) => `# Call ${tag}\n\n${said}\n\nThe shop answered on Tuesday.\n`;

describe('deleting a source clears its import items too (integration, fresh database)', { skip: skipIntegration }, () => {
  let db: Awaited<ReturnType<typeof createFreshDatabase>> | undefined;
  let api: TestApi;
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

  const ok = <T,>(reply: Reply<T>): T => {
    assert.ok(reply.status >= 200 && reply.status < 300, `${reply.status} ${JSON.stringify(reply.body)}`);
    return reply.body;
  };

  /** The columns, of every table, and the stored files of sources and import items that hold the name. */
  async function found(): Promise<string[]> {
    const places = new Set<string>();
    const columns = (await api.db.pool.query<{ t: string; c: string }>(
      `SELECT c.table_name AS t, c.column_name AS c FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name)
       WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE'`,
    )).rows;
    assert.ok(columns.length > 300, 'the whole schema is searched');
    for (const { t, c: column } of columns) {
      const hit = await api.db.pool.query(`SELECT 1 FROM "${t}" WHERE "${column}"::text ILIKE $1 LIMIT 1`, [`%${NAME}%`]);
      if (hit.rowCount) places.add(`column ${t}.${column}`);
    }
    for (const folder of ['sources', 'imports']) {
      for (const entry of readdirSync(join(api.storageDir, folder), { recursive: true, withFileTypes: true })) {
        if (entry.isFile() && readFileSync(join(entry.parentPath, entry.name), 'utf8').includes(NAME)) places.add(`files ${folder}/`);
      }
    }
    return [...places].sort();
  }

  /** A zip holding one document about the person, read into the import library. */
  async function readZip(text: string) {
    const upload = await uploadFile(api, c, makeZip([{ name: `calls/${NAME}.md`, data: text }]), 'calls.zip');
    const { id } = ok(await c.post('/v1/import-batches', { uploadIds: [upload.id] }));
    await api.app.get(JobRunner).drain();
    return id as string;
  }
  const itemsOf = async (batchId: string) => ImportItemList.parse(ok(await c.get(`/v1/import-batches/${batchId}/items`))).items;

  test('a person named in pasted, revised, quoted, asked-about and imported sources is no longer found once those are deleted', async () => {
    const sources: string[] = [];
    // Pasted, given a second revision, quoted by a confirmed record, opened, filed and labelled.
    const pastedText = note(nonce());
    const pasted = ok(await c.post('/v1/sources', {
      title: `Call with ${NAME}`, kind: 'paste', content: pastedText, origin: { caller: NAME }, fileName: `${NAME}.txt`,
    })) as { id: string };
    sources.push(pasted.id);
    ok(await c.post(`/v1/sources/${pasted.id}/revisions`, { content: `${pastedText}Added later.\n`, note: `from ${NAME}` }));
    const record = ok(await c.post('/v1/records', {
      kind: 'fact', title: 'A refund was asked for', statementMode: 'paraphrased', statedRole: 'owner', evidence: [{ sourceId: pasted.id, ...span(pastedText, said) }],
    })) as { id: string };
    ok(await c.post(`/v1/records/${record.id}/confirm`, {}));
    ok(await c.post('/v1/me/visit', { opened: { kind: 'source', id: pasted.id } }));
    const project = ok(await c.post('/v1/projects', { name: 'Refunds' })) as { id: string };
    ok(await c.post('/v1/filing', { sourceIds: [pasted.id], projectId: project.id }));
    const label = ok(await c.post('/v1/labels', { kind: 'topic', name: 'Refunds' })) as { id: string };
    ok(await c.post('/v1/assignments', { labelId: label.id, target: { sourceId: pasted.id } }));

    // Asked about: the chat is a source too, and it is deleted as well.
    const chat = ok(await c.post('/v1/chats', { message: 'Who asked for a refund on Monday?', scope: { kind: 'workspace' } })) as { chatId: string };
    ok(await c.post(`/v1/chats/${chat.chatId}/turns/1/send`, { withoutAi: true }));
    sources.push(chat.chatId);

    // Imported from a zip, and the same zip's text read again later without importing it.
    const importedText = note(nonce());
    const batch = await readZip(importedText);
    const [item] = await itemsOf(batch);
    ok(await c.post(`/v1/import-batches/${batch}/decisions`, { decision: 'bring_in', itemIds: [item!.id] }));
    ok(await c.post(`/v1/import-batches/${batch}/import`, {}));
    await api.app.get(JobRunner).drain();
    const imported = (await itemsOf(batch))[0]!;
    assert.ok(imported.sourceId, JSON.stringify(imported));
    sources.push(imported.sourceId);
    const again = await readZip(importedText);
    assert.equal((await itemsOf(again))[0]!.existingState, 'unchanged');

    // The search sees the name where it should be, so an empty answer later means something.
    const before = await found();
    for (const place of ['column source.title', 'column source.origin', 'column source_revision.content_text', 'column source_revision.note',
      'column source_passage.content_text', 'column source_arrival.title', 'column source_arrival.file_name', 'column record_evidence.locator',
      'column import_item.title', 'column import_item.preview', 'column import_item.file_name', 'files sources/', 'files imports/']) {
      assert.ok(before.includes(place), `${place} holds the name before the deletion: ${before.join(', ')}`);
    }

    for (const id of sources) ok(await c.del(`/v1/sources/${id}`, { reason: 'the person asked for it' }));
    assert.deepEqual(await found(), []);

    // The import library still adds up, and says that the item is gone.
    for (const id of [batch, again]) {
      const [left] = await itemsOf(id);
      assert.deepEqual([left!.title, left!.preview, left!.fileName, left!.existingState], ['[unavailable: source deleted]', '', null, 'deleted']);
      assert.equal((await c.get(`/v1/import-batches/${id}/items/${left!.id}`)).status, 404, 'its text can no longer be read');
      assert.equal(ImportBatchView.parse(ok(await c.get(`/v1/import-batches/${id}`))).counts.documents, 1);
    }

    // A backup taken now holds nothing of the person, in its rows or in its originals.
    const { bytes } = await download(api, (await makeBackup(api, c)).backupId);
    assert.equal(gunzipSync(bytes).toString('utf8').includes(NAME), false);
    const originals = gunzipSync(bytes).toString('utf8').split('\n').filter(line => line.startsWith('{"o":'))
      .map(line => Buffer.from((JSON.parse(line) as { b: string }).b, 'base64').toString('utf8'));
    assert.deepEqual(originals.filter(text => text.includes(NAME)), []);
  });

  test('an import item that differs from the deleted source stays: it is newer material, not a copy', async () => {
    const id = `erase-${nonce()}`;
    const conversation = (extra: string[]) => JSON.stringify([{
      uuid: id, name: 'Depot talk', created_at: '2026-03-01T10:00:00Z', updated_at: `2026-03-0${1 + extra.length}T10:00:00Z`,
      chat_messages: ['Which depot opens first?', 'The north depot.', ...extra].map((text, i) => ({
        uuid: `${id}-${i}`, sender: i % 2 ? 'assistant' : 'human', text, created_at: `2026-03-01T10:0${i}:00Z`,
      })),
    }]);
    const read = async (body: string) => {
      const upload = await uploadFile(api, c, Buffer.from(body), 'conversations.json');
      const made = ok(await c.post('/v1/import-batches', { uploadIds: [upload.id] })) as { id: string };
      await api.app.get(JobRunner).drain();
      return made.id;
    };
    const first = await read(conversation([]));
    ok(await c.post(`/v1/import-batches/${first}/decisions`, { decision: 'bring_in', itemIds: [(await itemsOf(first))[0]!.id] }));
    ok(await c.post(`/v1/import-batches/${first}/import`, {}));
    await api.app.get(JobRunner).drain();
    const newer = await read(conversation(['And the south one?']));
    const waiting = (await itemsOf(newer))[0]!;
    assert.equal(waiting.existingState, 'changed', JSON.stringify(waiting));
    ok(await c.del(`/v1/sources/${(await itemsOf(first))[0]!.sourceId}`));
    assert.deepEqual((await itemsOf(newer))[0], waiting);
    assert.equal((await c.get(`/v1/import-batches/${newer}/items/${waiting.id}`)).status, 200);
  });
});
