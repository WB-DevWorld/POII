// Bringing in a chat POII already has, through real HTTP and a freshly migrated database: the reply names the source that
// is already there, no second copy is made, and nothing of another workspace is ever matched. The fields the web app
// reads for "You already have this chat" (docs/api.md, "The same content again"). Nothing is mocked.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { ConversationImportResponse, ConversationPreviewResponse, SourceArrivalView, SourceDetail, SourceView } from '@poii/contracts';
import { eq } from 'drizzle-orm';
import { newId } from '../src/common/util.js';
import { actor, source, sourceRevision, workspace } from '../src/db/schema/index.js';
import { client, createFreshDatabase, skipIntegration, startApi, type Client, type TestApi } from './helpers.js';

const CHAT = 'You: Which night do we back up?\nAssistant: Sunday, at 02:30 UTC.\n';
const exported = (id: string, name: string, texts: string[]) => [{
  uuid: id, name, created_at: '2026-03-02T09:14:00.000000Z', updated_at: '2026-03-02T09:25:00.000000Z', account: { uuid: 'account-1' },
  chat_messages: texts.map((text, i) => ({
    uuid: `${id}-${i}`, text, sender: i % 2 ? 'assistant' : 'human', created_at: `2026-03-02T09:1${i}:00.000000Z`,
    updated_at: `2026-03-02T09:1${i}:00.000000Z`, attachments: [], files: [], content: [{ type: 'text', text }],
  })),
}];

describe('the same chat brought in twice (integration)', { skip: skipIntegration }, () => {
  let db: Awaited<ReturnType<typeof createFreshDatabase>>;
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

  const count = async () => (await api.db.orm.select({ id: source.id }).from(source)).length;
  const importChat = async (file: unknown, id: string) => {
    const r = await c.post('/v1/imports/conversations', { file, fileName: 'conversations.json', conversationIds: [id] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return ConversationImportResponse.parse(r.body).results[0]!;
  };

  test('pasted twice: 200 with `deduplicated` and the id of the source already there, under its own title', async () => {
    const first = await c.post('/v1/sources', { title: 'Backup night', kind: 'paste', content: CHAT });
    assert.deepEqual([first.status, first.body.deduplicated], [201, undefined]);
    const before = await count();
    const again = await c.post('/v1/sources', { title: 'Another name', kind: 'paste', content: CHAT });
    assert.equal(again.status, 200);
    const view = SourceView.parse(again.body);
    assert.deepEqual([view.id, view.deduplicated, view.title, view.createdAt], [first.body.id, true, 'Backup night', first.body.createdAt]);
    assert.equal(await count(), before, 'no second copy');
    const arrivals = (await c.get(`/v1/sources/${view.id}/arrivals`)).body.map((a: unknown) => SourceArrivalView.parse(a));
    assert.deepEqual(arrivals.map((a: SourceArrivalView) => [a.outcome, a.title]), [['created', 'Backup night'], ['same_content', 'Another name']]);
  });

  test('the same exported conversation again: the preview and the result both name the source; more messages make a new revision of it', async () => {
    const file = exported('chat-1', 'Harbour', ['Which harbour?', 'The north one.']);
    const first = await importChat(file, 'chat-1');
    assert.equal(first.outcome, 'created');
    const before = await count();
    const preview = ConversationPreviewResponse.parse((await c.post('/v1/imports/conversations/preview', { file })).body);
    assert.deepEqual(preview.conversations.map(x => [x.importState, x.sourceId]), [['unchanged', first.sourceId]]);
    const again = await importChat(file, 'chat-1');
    assert.deepEqual([again.outcome, again.sourceId, again.revisionId], ['unchanged', first.sourceId, first.revisionId]);
    const longer = await importChat(exported('chat-1', 'Harbour', ['Which harbour?', 'The north one.', 'Thanks.']), 'chat-1');
    assert.deepEqual([longer.outcome, longer.sourceId, longer.revisionNo], ['revised', first.sourceId, 2]);
    assert.equal(await count(), before);
  });

  test('a conversation whose text was already pasted: `duplicate_content` with that source, and no copy', async () => {
    const file = exported('chat-2', 'Quay', ['Which quay?', 'The south one.']);
    const made = await importChat(file, 'chat-2');
    const text = SourceDetail.parse((await c.get(`/v1/sources/${made.sourceId}`)).body).currentRevision.contentText;
    // The other way round first: the text of an imported conversation, pasted.
    const pasted = await c.post('/v1/sources', { title: 'Quay by hand', kind: 'paste', content: text });
    assert.deepEqual([pasted.status, pasted.body.id, pasted.body.deduplicated], [200, made.sourceId, true]);
    // Now a source that holds the text without the conversation's own key.
    await api.db.orm.update(source).set({ originKey: null }).where(eq(source.id, made.sourceId!));
    const before = await count();
    const again = await importChat(file, 'chat-2');
    assert.deepEqual([again.outcome, again.sourceId], ['duplicate_content', made.sourceId]);
    assert.equal(await count(), before);
  });

  test('the same text in another workspace is never matched or named', async () => {
    const content = `Only over there ${newId()}\n`;
    const [ws, who, src] = [newId(), newId(), newId()];
    await api.db.orm.insert(workspace).values({ id: ws, name: 'Other workspace' });
    await api.db.orm.insert(actor).values({ id: who, workspaceId: ws, kind: 'person', displayName: 'Stranger', details: {} });
    await api.db.orm.insert(source).values({ id: src, workspaceId: ws, title: 'Theirs', kind: 'paste', mediaType: 'text/plain', origin: {}, originKey: 'shared-key', createdByActorId: who });
    await api.db.orm.insert(sourceRevision).values({
      id: newId(), sourceId: src, revisionNo: 1, contentText: content, contentSha256: createHash('sha256').update(content).digest('hex'),
      byteLength: Buffer.byteLength(content), lineCount: 1, storageKey: `other/${src}`, createdByActorId: who,
    });
    const mine = await c.post('/v1/sources', { title: 'Mine', kind: 'paste', content, originKey: 'shared-key' });
    assert.deepEqual([mine.status, mine.body.deduplicated], [201, undefined]);
    assert.notEqual(mine.body.id, src);
    assert.ok(!JSON.stringify(mine.body).includes(src));
  });
});
