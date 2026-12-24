// How far a person got in what they opened (owner decision 24, 2026-12-15: Home's "Where you stopped" says "Message 40
// of 212", "Passage 5 of 9", "Page 3", "Question 4 in this chat"), through the real HTTP API under local-signin, on a
// fresh, migrated database: `GET /v1/me/recent?extent=true` works it out from the item as it is now and the position
// the visit call kept. Nothing is mocked.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { ChatCreatedResponse, RecentResponse, RecordDetail, SourceView, type OpenedItem, type RecentExtent } from '@poii/contracts';
import { session, startSigninApi, type Browserish } from './auth-helpers.js';
import { createFreshDatabase, nonce, skipIntegration, span, type TestApi } from './helpers.js';

describe('how far a person got in what they opened: worked out when the list is read (integration, fresh database)', { skip: skipIntegration }, () => {
  let database: Awaited<ReturnType<typeof createFreshDatabase>>;
  let api: TestApi;
  let owner: Browserish;

  before(async () => {
    database = await createFreshDatabase();
    api = await startSigninApi(database.url);
    owner = session(api.base);
    assert.equal((await owner.signIn()).status, 200);
  });

  after(async () => {
    await api?.close();
    await database?.drop();
  });

  async function paste(title: string, content: string) {
    const r = await owner.post('/v1/sources', { title, kind: 'paste', content, aiAllowed: true });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return { ...SourceView.parse(r.body), content };
  }
  async function open(opened: OpenedItem) {
    const r = await owner.post('/v1/me/visit', { opened });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }
  /** The extent of each item, by id, as `extent=true` answers it; and the raw answer. */
  async function extents(query = '?extent=true') {
    const r = await owner.get(`/v1/me/recent${query}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const list = RecentResponse.parse(r.body);
    return { list, raw: r.body as { items: Array<Record<string, unknown>> }, of: new Map(list.items.map(i => [i.id, i.extent])) };
  }
  /** The extent of one source opened at `position` (a fresh visit, so it is the newest item). */
  async function sourceAt(id: string, position?: NonNullable<Extract<OpenedItem, { kind: 'source' }>['position']>): Promise<RecentExtent | null | undefined> {
    await open(position ? { kind: 'source', id, position } : { kind: 'source', id });
    return (await extents()).of.get(id);
  }

  /** A heading and four paragraphs: five passages, one a block (ADR-0015 §6). */
  const documentText = (tag: string) => [
    `# Plan ${tag}`,
    '',
    'First paragraph: where we host.',
    '',
    'Second paragraph: we keep one queue.',
    '',
    'Third paragraph: backups run nightly.',
    '',
    'Fourth paragraph: what it costs.',
    '',
  ].join('\n');

  test('a text: the passage its position falls in, of all its passages; a point between two passages is in the next', async () => {
    const tag = nonce();
    const doc = await paste(`Plan ${tag}`, documentText(tag));
    assert.deepEqual(await sourceAt(doc.id, span(doc.content, 'Third paragraph')), { unit: 'passage', at: 4, of: 5 });
    assert.deepEqual(await sourceAt(doc.id, { startChar: 0 }), { unit: 'passage', at: 1, of: 5 }, 'the heading is the first passage');
    const blank = doc.content.indexOf('\n\nThird') + 1;
    assert.deepEqual(await sourceAt(doc.id, { startChar: blank, endChar: blank + 1 }), { unit: 'passage', at: 4, of: 5 });
    assert.deepEqual(await sourceAt(doc.id, { startChar: 19_000_000 }), { unit: 'passage', at: 5, of: 5 }, 'past the end of the text as it is now: its last passage');
    assert.equal(await sourceAt(doc.id), null, 'opened at the top: nothing to say, Home says it opened at the start');
  });

  test('the open mark comes before the passage and the page, as in the Reader; a page alone is that page, uncounted', async () => {
    const tag = nonce();
    const doc = await paste(`Queue ${tag}`, documentText(tag));
    const created = await owner.post('/v1/records', {
      kind: 'decision', title: `One queue ${tag}`, statementMode: 'quoted', statedRole: 'owner',
      evidence: [{ sourceId: doc.id, ...span(doc.content, 'we keep one queue.') }],
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const markId = RecordDetail.parse(created.body).evidence[0]!.id;

    assert.deepEqual(await sourceAt(doc.id, { markId }), { unit: 'passage', at: 3, of: 5 });
    assert.deepEqual(await sourceAt(doc.id, { markId, page: 2 }), { unit: 'passage', at: 3, of: 5 }, 'the mark, not the page');
    assert.deepEqual(
      await sourceAt(doc.id, { ...span(doc.content, 'Fourth paragraph'), markId }), { unit: 'passage', at: 3, of: 5 }, 'the mark, not the passage',
    );
    assert.deepEqual(await sourceAt(doc.id, { page: 3 }), { unit: 'page', at: 3, of: null }, 'only the Reader counts its pages');

    // A mark of another source, or one that is gone, says nothing of this one: the rest of the position counts.
    const other = await paste(`Other ${tag}`, documentText(`${tag}b`));
    assert.deepEqual(await sourceAt(other.id, { markId, page: 2 }), { unit: 'page', at: 2, of: null });
    assert.equal(await sourceAt(other.id, { markId }), null);
  });

  test('the text changed since: the position is read in the text as it is now', async () => {
    const tag = nonce();
    const doc = await paste(`Changing ${tag}`, documentText(tag));
    const at = span(doc.content, 'Fourth paragraph');
    assert.deepEqual(await sourceAt(doc.id, at), { unit: 'passage', at: 5, of: 5 });
    const shorter = `# Plan ${tag}\n\nOnly one paragraph now.\n`;
    const revised = await owner.post(`/v1/sources/${doc.id}/revisions`, { content: shorter });
    assert.equal(revised.status, 201, JSON.stringify(revised.body));
    assert.deepEqual((await extents()).of.get(doc.id), { unit: 'passage', at: 2, of: 2 }, 'the same position, past the shorter text: its last passage');
  });

  test('a conversation: the message its position falls in, of all its messages, also when a long message is several passages', async () => {
    const tag = nonce();
    const long = Array.from({ length: 400 }, (_, i) => `word${i}`).join(' '); // about 3,000 characters: two passages or more
    const content = [
      `Conversation ${tag}`,
      '',
      '### Message 1 · user · You · time unknown',
      '',
      '> How do we host it?',
      '',
      '### Message 2 · assistant · ChatGPT (imported) · time unknown',
      '',
      `> ${long}`,
      '',
      '### Message 3 · user · You · time unknown',
      '',
      '> And the backups?',
      '',
    ].join('\n');
    const conv = await paste(`Conversation ${tag}`, content);
    assert.deepEqual(await sourceAt(conv.id, span(content, 'And the backups?')), { unit: 'message', at: 3, of: 3 });
    assert.deepEqual(await sourceAt(conv.id, span(content, 'word399')), { unit: 'message', at: 2, of: 3 }, 'the end of the long message is still message 2');
    assert.deepEqual(await sourceAt(conv.id, span(content, 'How do we host')), { unit: 'message', at: 1, of: 3 });
    assert.deepEqual(await sourceAt(conv.id, { startChar: 0 }), { unit: 'message', at: 1, of: 3 }, 'the title line before the first message');
    assert.deepEqual(await sourceAt(conv.id, { page: 2 }), { unit: 'page', at: 2, of: null });
  });

  test('a chat: its newest question, of all its questions; a record says nothing; without extent=true nothing is said', async () => {
    const tag = nonce();
    const started = await owner.post('/v1/chats', { message: `Where do we host ${tag}?`, scope: { kind: 'workspace' } });
    assert.equal(started.status, 201, JSON.stringify(started.body));
    const chatId = ChatCreatedResponse.parse(started.body).chatId;
    await open({ kind: 'chat', id: chatId });
    assert.deepEqual((await extents()).of.get(chatId), { unit: 'turn', at: 1, of: 1 });
    for (const message of [`And the backups ${tag}?`, `What does it cost ${tag}?`, `Who decided ${tag}?`]) {
      const added = await owner.post(`/v1/chats/${chatId}/turns`, { message });
      assert.equal(added.status, 201, JSON.stringify(added.body));
    }
    assert.deepEqual((await extents()).of.get(chatId), { unit: 'turn', at: 4, of: 4 }, 'read when the list is read: the chat grew since it was opened');

    const doc = await paste(`Hosting ${tag}`, documentText(tag));
    const created = await owner.post('/v1/records', {
      kind: 'decision', title: `Host it ${tag}`, statementMode: 'quoted', statedRole: 'owner',
      evidence: [{ sourceId: doc.id, ...span(doc.content, 'where we host.') }],
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const recordId = RecordDetail.parse(created.body).id;
    await open({ kind: 'record', id: recordId });
    await open({ kind: 'source', id: doc.id, position: span(doc.content, 'Second paragraph') });
    const { of, list } = await extents();
    assert.equal(of.get(recordId), null, 'a record has no place to stop in');
    assert.deepEqual(of.get(doc.id), { unit: 'passage', at: 3, of: 5 });
    assert.ok(list.items.every(i => i.extent !== undefined), 'every item answers, null where nothing can be said');

    // The menu's Recent asks without it, on every page: no item says how far, and no text is read for it.
    const plain = await extents('');
    assert.ok(plain.raw.items.length >= 3);
    assert.ok(plain.raw.items.every(i => !('extent' in i)), JSON.stringify(plain.raw.items));
    assert.equal((await owner.get('/v1/me/recent?extent=yes')).status, 400);
    assert.equal((await extents('?limit=2&extent=true')).list.items.length, 2, 'the limit holds with it');
  });

  test('the answer is two numbers and a unit: no text of the item is in it', async () => {
    const tag = nonce();
    const doc = await paste(`Words ${tag}`, documentText(tag));
    await open({ kind: 'source', id: doc.id, position: span(doc.content, 'backups run nightly') });
    const { raw } = await extents();
    const item = raw.items.find(i => i.id === doc.id)!;
    assert.deepEqual(Object.keys(item.extent as object).sort(), ['at', 'of', 'unit']);
    assert.ok(!JSON.stringify(raw).includes('nightly'), 'the passage itself is never answered');
  });
});
