// ADR-0024 Ask POII "Work with a model", §15 PR 2 (scope, keys, attachments and "Your own instructions", without AI),
// through the real HTTP API on a fresh, migrated database. AI is off: nothing here can reach a provider. What it shows:
// - "From my records" is unchanged: a chat started without a mode (or with `records`) reads as before, has no work view,
//   and refuses everything of the second mode with `409 chat_mode_fixed`;
// - a chat of the second mode keeps its scope as versions with the SHA-256 of their canonical form, issues one key per
//   thing it names, says when a new version is wider (test 2 of §14: text never widens a scope, only this route does);
// - "Your own instructions" are versions, kept in the chat's text as blocks by the person, carried by the newest unsent
//   message, and refused when they hold a never-send paragraph (§14 test 1, in part);
// - an attachment is recognised by its content, not its name (§14 test 10): text becomes an ordinary upload source
//   stated by the person, an exact copy is that source, an archive or another binary file POII does not take is refused
//   and leaves no source behind, a never-send paragraph or copy is refused, the limits hold, and every refusal is
//   audited by its code only (a PDF, an office file or a picture is read by a job first, since the owner's decision of
//   2026-12-14: chat-work-attach-files.api.test.ts);
// - with AI off, such a chat is answered only without AI; tokens change nothing of it; the audit log holds no title or text.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import {
  ChatAttachmentSavedResponse, ChatCreatedResponse, ChatDetail, ChatInstructionsSavedResponse, ChatScopeSavedResponse, CreatedTokenResponse,
  MeResponse, type SourceDetail,
} from '@poii/contracts';
import { and, asc, count, eq, inArray, like } from 'drizzle-orm';
import { newId, sha256Hex } from '../src/common/util.js';
import {
  actor, approval, auditEvent, chat, chatAttachment, chatInstruction, chatKey, chatScope, chatScopeItem, chatTurn, source, upload,
} from '../src/db/schema/index.js';
import { scopeSha256 } from '../src/modules/chats/chat-work.js';
import { uploadFile } from './backup-helpers.js';
import { answeredChat, withholdAnswer } from './chat-fixtures.js';
import { client, createFreshDatabase, nonce, skipIntegration, startApi, type Client, type Reply, type TestApi } from './helpers.js';

const NEVER_TITLE = 'Withheld supplier terms';
const NEVER_PARAGRAPH = 'The Brambleford supplier offered a private discount of nineteen percent on every order placed before June.';
const ALLOWED_PARAGRAPH = 'The Larkspur project moved its launch to the second week of March after the vendor review.';

describe('Ask POII "Work with a model" without AI: scope, keys, attachments, own instructions (integration, fresh database)', { skip: skipIntegration }, () => {
  let database: { url: string; drop: () => Promise<void> };
  let api: TestApi;
  let c: Client;
  let me: MeResponse;
  const fx = {} as Record<'allowed' | 'allowed2' | 'never' | 'records' | 'otherChat' | 'project' | 'folder' | 'model', string>;

  async function put<T = any>(path: string, body: unknown, headers: Record<string, string> = {}): Promise<Reply<T>> {
    const response = await fetch(`${api.base}${path}`, {
      method: 'PUT', headers: { accept: 'application/json', 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, headers: response.headers, body: text ? JSON.parse(text) : null };
  }
  async function paste(title: string, content: string, aiAllowed = true): Promise<string> {
    const reply = await c.post('/v1/sources', { title, kind: 'paste', content, aiAllowed });
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    return reply.body.id;
  }
  async function startModel(body: Record<string, unknown>) {
    return c.post('/v1/chats', { mode: 'model', message: 'What changed in the launch plan?', scope: { files: { kind: 'named' } }, ...body });
  }
  async function detail(chatId: string): Promise<ChatDetail> {
    const reply = await c.get(`/v1/chats/${chatId}`);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    return ChatDetail.parse(reply.body);
  }
  async function chatText(chatId: string): Promise<string> {
    return ((await c.get<SourceDetail>(`/v1/sources/${chatId}`)).body).currentRevision!.contentText;
  }
  const bytesOf = (text: string) => Uint8Array.from(Buffer.from(text, 'utf8'));
  async function attach(chatId: string, turnNo: number, bytes: Uint8Array<ArrayBuffer>, fileName: string, title?: string) {
    const made = await uploadFile(api, c, bytes, fileName);
    return c.post(`/v1/chats/${chatId}/attachments`, { turnNo, uploadId: made.id, ...(title ? { title } : {}) });
  }
  const sourceCount = async () => Number((await api.db.orm.select({ n: count() }).from(source))[0]!.n);
  const chatCount = async () => Number((await api.db.orm.select({ n: count() }).from(chat))[0]!.n);
  const auditOf = async (chatId: string, action: string) => api.db.orm.select().from(auditEvent)
    .where(and(eq(auditEvent.targetId, chatId), eq(auditEvent.action, action))).orderBy(asc(auditEvent.at), asc(auditEvent.id));

  before(async () => {
    database = await createFreshDatabase();
    api = await startApi(database.url);
    c = client(api.base);
    me = MeResponse.parse((await c.get('/v1/me')).body);
    fx.allowed = await paste('Launch plan notes', `Launch plan ${nonce()}\n\n${ALLOWED_PARAGRAPH}\n`);
    fx.allowed2 = await paste('Vendor review', `Vendor review ${nonce()}\n\nThe vendor review found two open questions about delivery dates.\n`);
    fx.never = await paste(NEVER_TITLE, `Supplier terms\n\n${NEVER_PARAGRAPH}\n`, false);
    const project = await c.post('/v1/projects', { name: `Clients ${nonce()}` });
    assert.equal(project.status, 201, JSON.stringify(project.body));
    fx.project = project.body.id;
    const folder = await c.post('/v1/folders', { projectId: fx.project, name: 'Contracts' });
    assert.equal(folder.status, 201, JSON.stringify(folder.body));
    fx.folder = folder.body.id;
    const records = await c.post('/v1/chats', { message: 'What did we decide about the launch?', scope: { kind: 'workspace' } });
    assert.equal(records.status, 201, JSON.stringify(records.body));
    fx.records = records.body.chatId;
    // Another person's chat, written straight to the database: only the person's own chats may be named.
    const other = (await api.db.orm.insert(actor).values({
      id: newId(), workspaceId: me.workspace.id, kind: 'person', displayName: 'Another person', authority: null, details: {},
    }).returning())[0]!;
    fx.otherChat = newId();
    await api.db.orm.insert(source).values({
      id: fx.otherChat, workspaceId: me.workspace.id, title: 'Their chat', kind: 'chat', mediaType: 'text/markdown', origin: {},
      originKey: `poii:ask-chat:${fx.otherChat}`, aiAllowed: true, createdByActorId: other.id,
    });
    await api.db.orm.insert(chat).values({ sourceId: fx.otherChat, workspaceId: me.workspace.id, createdByActorId: other.id, scopeKind: 'workspace' });
  });

  after(async () => {
    await api?.close();
    await database?.drop();
  });

  test('"From my records" is unchanged and refuses everything of the second mode (409 chat_mode_fixed)', async () => {
    const named = await c.post('/v1/chats', { mode: 'records', message: 'And the vendor review?', scope: { kind: 'workspace' } });
    assert.equal(named.status, 201, JSON.stringify(named.body));
    for (const chatId of [fx.records, named.body.chatId as string]) {
      const view = await detail(chatId);
      assert.equal(view.mode, 'records');
      assert.equal(view.turnLimitUsd, null);
      assert.equal(view.work, null);
      assert.match(await chatText(chatId), /^# .+\n\nAsk POII chat\. Chat id: [0-9a-f-]+\. Scope: whole workspace\. Started \d{4}-\d{2}-\d{2}\.\n/);
    }
    assert.equal((await c.patch(`/v1/chats/${fx.records}`, { mode: 'records' })).status, 200, 'its own mode changes nothing');
    const refusals = [
      await c.patch(`/v1/chats/${fx.records}`, { mode: 'model' }),
      await c.patch(`/v1/chats/${fx.records}`, { turnLimitUsd: 2 }),
      await put(`/v1/chats/${fx.records}/scope`, { files: { kind: 'workspace' } }),
      await put(`/v1/chats/${fx.records}/instructions`, { text: 'Answer briefly.' }),
      await attach(fx.records, 1, bytesOf('Some notes to attach to a chat of the first mode.\n'), 'notes.txt'),
    ];
    for (const reply of refusals) assert.deepEqual([reply.status, reply.body.error], [409, 'chat_mode_fixed'], JSON.stringify(reply.body));
    assert.equal(Number((await api.db.orm.select({ n: count() }).from(chatScope))[0]!.n), 0, 'no scope was written');
    assert.equal(Number((await api.db.orm.select({ n: count() }).from(chatInstruction))[0]!.n), 0, 'no instructions were written');
    assert.equal(Number((await api.db.orm.select({ n: count() }).from(chatAttachment))[0]!.n), 0, 'nothing was attached');
  });

  test('a chat of "Work with a model" starts with its scope, keys, turn limit and own instructions, before its message', async () => {
    const scope = { files: { kind: 'named', sourceIds: [fx.allowed] }, chats: { kind: 'named', chatIds: [fx.records] } };
    const started = await startModel({ scope, instructions: 'Answer in short sentences.\r\nQuote the notes.' });
    assert.equal(started.status, 201, JSON.stringify(started.body));
    const created = ChatCreatedResponse.parse(started.body);
    assert.deepEqual(Object.keys(started.body).sort(), ['chatId', 'state', 'turnNo'], 'the stored reply carries no text');
    fx.model = created.chatId;

    const row = (await api.db.orm.select().from(chat).where(eq(chat.sourceId, fx.model)))[0]!;
    assert.deepEqual([row.mode, row.turnLimitMicroUsd, row.scopeKind, row.scopeSourceId], ['model', 1_000_000, 'workspace', null]);
    const versions = await api.db.orm.select().from(chatScope).where(eq(chatScope.chatId, fx.model));
    assert.equal(versions.length, 1);
    assert.equal(versions[0]!.scopeSha256, scopeSha256({ files: { kind: 'named', sourceIds: [fx.allowed] }, chats: { kind: 'named', chatIds: [fx.records] } }));
    const keys = await api.db.orm.select({ key: chatKey.key, kind: chatKey.kind, targetId: chatKey.targetId }).from(chatKey)
      .where(eq(chatKey.chatId, fx.model)).orderBy(asc(chatKey.key));
    assert.deepEqual(keys, [{ key: 'C1', kind: 'chat', targetId: fx.records }, { key: 'F1', kind: 'file', targetId: fx.allowed }]);

    const text = await chatText(fx.model);
    assert.match(text, /^# What changed in the launch plan\?\n\nAsk POII chat, Work with a model\. Chat id: [0-9a-f-]+\. Started \d{4}-\d{2}-\d{2}\.\n/);
    const own = text.indexOf('> Own instructions: Answer in short sentences.\n> Quote the notes.');
    const message = text.indexOf('> What changed in the launch plan?');
    assert.ok(own > 0 && message > own, 'the instructions block is the person\'s, before the message');
    const turn = (await api.db.orm.select().from(chatTurn).where(eq(chatTurn.chatId, fx.model)))[0]!;
    assert.equal(text.slice(turn.messageStartChar, turn.messageEndChar), '> What changed in the launch plan?', 'turn 1 is the message alone');
    const instruction = (await api.db.orm.select().from(chatInstruction).where(eq(chatInstruction.chatId, fx.model)))[0]!;
    assert.equal(instruction.text, 'Answer in short sentences.\nQuote the notes.', 'line ends as \\n');
    assert.equal(turn.instructionId, instruction.id, 'the message carries the instructions in force');

    const view = await detail(fx.model);
    assert.deepEqual([view.mode, view.turnLimitUsd, view.scope], ['model', 1, { kind: 'workspace', sourceId: null }]);
    assert.equal(view.work!.scope.versionNo, 1);
    assert.deepEqual(view.work!.scope.items.map(i => [i.kind, i.key, i.title, i.available]), [
      ['source', 'F1', 'Launch plan notes', true], ['chat', 'C1', 'What did we decide about the launch?', true],
    ]);
    assert.equal(view.work!.instructions!.text, 'Answer in short sentences.\nQuote the notes.');
    assert.deepEqual(view.work!.attachments, []);

    const created2 = await startModel({ turnLimitUsd: 2.5, scope: { files: { kind: 'workspace' } } });
    assert.equal(created2.status, 201, JSON.stringify(created2.body));
    const second = await detail(created2.body.chatId);
    assert.equal(second.turnLimitUsd, 2.5);
    assert.equal(second.work!.instructions, null, 'none set');
    assert.equal((await api.db.orm.select().from(chatTurn).where(eq(chatTurn.chatId, created2.body.chatId)))[0]!.instructionId, null);
  });

  test('what a scope names is checked before anything is saved; never-send is never named', async () => {
    const withheld = await answeredChat(c, `scope ${nonce()}`);
    await withholdAnswer(c, withheld);
    const chatsBefore = await chatCount();
    const cases: Array<[unknown, number, string]> = [
      [{ files: { kind: 'named', sourceIds: [fx.never] } }, 409, 'ai_not_allowed'],
      [{ files: { kind: 'named', sourceIds: [fx.records] } }, 409, 'source_is_chat'],
      [{ files: { kind: 'named', sourceIds: Array.from({ length: 21 }, () => newId()) } }, 400, 'chat_scope_too_large'],
      [{ files: { kind: 'named' }, chats: { kind: 'named', chatIds: Array.from({ length: 11 }, () => newId()) } }, 400, 'chat_scope_too_large'],
      [{ files: { kind: 'named', sourceIds: [newId()] } }, 404, 'not_found'],
      [{ files: { kind: 'folder', folderId: newId() } }, 404, 'not_found'],
      [{ files: { kind: 'project', projectId: newId() } }, 404, 'not_found'],
      [{ files: { kind: 'named' }, chats: { kind: 'named', chatIds: [fx.otherChat] } }, 403, 'chat_not_yours'],
      [{ files: { kind: 'named' }, chats: { kind: 'named', chatIds: [withheld.chatId] } }, 409, 'ai_not_allowed'],
    ];
    for (const [scope, status, error] of cases) {
      const reply = await startModel({ scope });
      assert.deepEqual([reply.status, reply.body.error], [status, error], JSON.stringify(reply.body));
    }
    const tooMany = await startModel({ scope: { files: { kind: 'named', sourceIds: Array.from({ length: 21 }, () => newId()) } } });
    assert.deepEqual(tooMany.body.details, { kind: 'files', max: 20, named: 21 });
    assert.equal(await chatCount(), chatsBefore, 'no chat was started');
    // The same checks when the scope changes, and a chat cannot name itself.
    const self = await put(`/v1/chats/${fx.model}/scope`, { files: { kind: 'named' }, chats: { kind: 'named', chatIds: [fx.model] } });
    assert.deepEqual([self.status, self.body.error], [400, 'validation_failed']);
    const never = await put(`/v1/chats/${fx.model}/scope`, { files: { kind: 'named', sourceIds: [fx.allowed, fx.never] } });
    assert.deepEqual([never.status, never.body.error], [409, 'ai_not_allowed']);
    assert.equal((await detail(fx.model)).work!.scope.versionNo, 1, 'nothing was saved');
  });

  test('each change of the scope is a new version; the same scope is no change; widened says when a consent asks again', async () => {
    const steps: Array<[unknown, boolean, boolean]> = [
      // [scope, changed, widened]
      [{ files: { kind: 'named', sourceIds: [fx.allowed] }, chats: { kind: 'named', chatIds: [fx.records] } }, false, false],
      [{ files: { kind: 'named', sourceIds: [fx.allowed2, fx.allowed] }, chats: { kind: 'named', chatIds: [fx.records] } }, true, true],
      [{ chats: { kind: 'named', chatIds: [fx.records] }, files: { kind: 'named', sourceIds: [fx.allowed, fx.allowed2] } }, false, false],
      [{ files: { kind: 'named', sourceIds: [fx.allowed2] }, chats: { kind: 'none' } }, true, false],
      [{ files: { kind: 'folder', folderId: fx.folder } }, true, true],
      [{ files: { kind: 'project', projectId: fx.project } }, true, true],
      [{ files: { kind: 'folder', folderId: fx.folder } }, true, false],
      [{ files: { kind: 'workspace' }, chats: { kind: 'mine' } }, true, true],
      [{ files: { kind: 'workspace' }, chats: { kind: 'named', chatIds: [fx.records] } }, true, false],
      [{ files: { kind: 'named' } }, true, false],
    ];
    let versionNo = 1;
    for (const [scope, changed, widened] of steps) {
      const reply = await put(`/v1/chats/${fx.model}/scope`, scope);
      assert.equal(reply.status, 200, JSON.stringify(reply.body));
      const saved = ChatScopeSavedResponse.parse(reply.body);
      if (changed) versionNo++;
      assert.deepEqual([saved.changed, saved.widened, saved.versionNo], [changed, widened, versionNo], JSON.stringify(scope));
    }
    const keys = await api.db.orm.select({ key: chatKey.key, kind: chatKey.kind }).from(chatKey).where(eq(chatKey.chatId, fx.model)).orderBy(asc(chatKey.key));
    assert.deepEqual(keys.map(k => `${k.key}:${k.kind}`), ['C1:chat', 'F1:file', 'F2:file', 'G1:folder', 'G2:project'], 'one key per thing, kept');
    const changes = await auditOf(fx.model, 'chat.scope_changed');
    assert.deepEqual(changes.map(e => e.details.widened), [true, false, true, true, false, true, false, false]);
    const versions = await api.db.orm.select().from(chatScope).where(eq(chatScope.chatId, fx.model));
    assert.equal(versions.length, versionNo, 'append-only');
    const items = await api.db.orm.select().from(chatScopeItem).where(inArray(chatScopeItem.chatScopeId, versions.map(v => v.id)));
    assert.ok(items.length > 0);
    const view = await detail(fx.model);
    assert.deepEqual(view.work!.scope.scope, { files: { kind: 'named', sourceIds: [] }, chats: { kind: 'none' } });
  });

  test('"Your own instructions": versions kept in the text, the same text is no change, blank clears, never-send is refused', async () => {
    const same = await put(`/v1/chats/${fx.model}/instructions`, { text: 'Answer in short sentences.\nQuote the notes.' });
    assert.deepEqual(ChatInstructionsSavedResponse.parse(same.body), {
      chatId: fx.model, versionNo: 1, textSha256: sha256Hex('Answer in short sentences.\nQuote the notes.'), set: true, changed: false,
    });
    const changed = ChatInstructionsSavedResponse.parse((await put(`/v1/chats/${fx.model}/instructions`, { text: 'Answer in German.' })).body);
    assert.deepEqual([changed.versionNo, changed.set, changed.changed], [2, true, true]);
    const v2 = (await api.db.orm.select().from(chatInstruction).where(and(eq(chatInstruction.chatId, fx.model), eq(chatInstruction.versionNo, 2))))[0]!;
    let turn = (await api.db.orm.select().from(chatTurn).where(eq(chatTurn.chatId, fx.model)))[0]!;
    assert.equal(turn.instructionId, v2.id, 'the unsent message carries the new version');
    assert.ok((await chatText(fx.model)).endsWith('> Own instructions: Answer in German.\n'));

    const revisionsBefore = (await c.get<SourceDetail>(`/v1/sources/${fx.model}`)).body.revisions.length;
    const never = await put(`/v1/chats/${fx.model}/instructions`, { text: `Keep this in mind:\n\n${NEVER_PARAGRAPH}` });
    assert.deepEqual([never.status, never.body.error], [409, 'instructions_never_send']);
    assert.equal((await c.get<SourceDetail>(`/v1/sources/${fx.model}`)).body.revisions.length, revisionsBefore, 'nothing was saved');
    const atStart = await startModel({ instructions: NEVER_PARAGRAPH });
    assert.deepEqual([atStart.status, atStart.body.error], [409, 'instructions_never_send']);

    const cleared = ChatInstructionsSavedResponse.parse((await put(`/v1/chats/${fx.model}/instructions`, { text: '   ' })).body);
    assert.deepEqual([cleared.versionNo, cleared.set, cleared.changed], [3, false, true]);
    assert.ok((await chatText(fx.model)).endsWith('> Own instructions: none from now on.\n'));
    turn = (await api.db.orm.select().from(chatTurn).where(eq(chatTurn.chatId, fx.model)))[0]!;
    assert.equal(turn.instructionId, null);
    assert.equal((await detail(fx.model)).work!.instructions, null);
    const again = ChatInstructionsSavedResponse.parse((await put(`/v1/chats/${fx.model}/instructions`, { text: '' })).body);
    assert.deepEqual([again.versionNo, again.set, again.changed], [3, false, false]);
    const back = ChatInstructionsSavedResponse.parse((await put(`/v1/chats/${fx.model}/instructions`, { text: 'Answer in short sentences.' })).body);
    assert.equal(back.versionNo, 4);
    assert.deepEqual((await auditOf(fx.model, 'chat.instructions_changed')).map(e => e.details.set), [true, true, false, true]);
  });

  test('an attachment is recognised by its content: text becomes an upload source stated by the person, an exact copy is that source', async () => {
    const notes = `Meeting notes ${nonce()}\n\nThe Larkspur launch team agreed to a soft launch for partners first.\n`;
    const first = await attach(fx.model, 1, bytesOf(notes), 'meeting-notes.md');
    assert.equal(first.status, 201, JSON.stringify(first.body));
    const saved = ChatAttachmentSavedResponse.parse(first.body);
    assert.equal(saved.sameContent, false);
    const made = (await api.db.orm.select().from(source).where(eq(source.id, saved.sourceId)))[0]!;
    assert.deepEqual([made.kind, made.title, made.aiAllowed, made.createdByActorId, made.mediaType], ['upload', 'meeting-notes.md', true, me.actor.id, 'text/plain'],
      'an ordinary upload, stated by the person; the media type the sender named is not believed');
    assert.deepEqual(made.origin, { attachedInChat: fx.model, fileName: 'meeting-notes.md' });
    assert.equal((await c.get<SourceDetail>(`/v1/sources/${saved.sourceId}`)).body.currentRevision!.contentText, notes);

    const repeat = await c.post(`/v1/chats/${fx.model}/attachments`, { turnNo: 1, uploadId: (await uploadFile(api, c, bytesOf(notes), 'copy.md')).id });
    assert.equal(repeat.status, 200, 'the same file on the same turn answers as before');
    assert.deepEqual(ChatAttachmentSavedResponse.parse(repeat.body), { ...saved, sameContent: true });

    const allowedText = (await c.get<SourceDetail>(`/v1/sources/${fx.allowed}`)).body.currentRevision!.contentText;
    const copy = await attach(fx.model, 1, bytesOf(allowedText), 'launch.txt', 'A title of my own');
    assert.equal(copy.status, 201, JSON.stringify(copy.body));
    assert.deepEqual([copy.body.sourceId, copy.body.key, copy.body.sameContent], [fx.allowed, 'F1', true], 'an exact copy is that source, with its key');
    assert.equal((await api.db.orm.select().from(source).where(eq(source.id, fx.allowed)))[0]!.title, 'Launch plan notes', 'its title stays');

    const utf16 = Uint8Array.from(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Notes in UTF-16 about the Larkspur partners.\n', 'utf16le')]));
    const wide = await attach(fx.model, 1, utf16, 'wide.txt');
    assert.equal(wide.status, 201, JSON.stringify(wide.body));
    assert.equal((await c.get<SourceDetail>(`/v1/sources/${wide.body.sourceId}`)).body.currentRevision!.contentText, 'Notes in UTF-16 about the Larkspur partners.\n');

    const view = await detail(fx.model);
    assert.deepEqual(view.work!.attachments.map(a => [a.turnNo, a.key, a.title, a.available]), [
      [1, saved.key, 'meeting-notes.md', true], [1, 'F1', 'Launch plan notes', true], [1, wide.body.key, 'wide.txt', true],
    ]);
    assert.deepEqual((await auditOf(fx.model, 'chat.attachment_added')).map(e => e.details.sameContent), [false, true, false]);
  });

  test('a file that is not text, or holds never-send material, is refused before any source exists; refusals are audited by code', async () => {
    const sourcesBefore = await sourceCount();
    // A zip archive whose first entry is no office part, named as text: refused by its content, whatever its name.
    const zip = Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x00, 0x00, ...Array(16).fill(0), 0x05, 0x00, 0x00, 0x00, ...Buffer.from('a.bin')]);
    const archive = await attach(fx.model, 1, zip, 'notes.txt');
    assert.deepEqual([archive.status, archive.body.error], [400, 'attachment_not_text'], 'an archive is refused by its content, whatever its name');
    const binary = await attach(fx.model, 1, Uint8Array.from([0x00, 0x01, 0x02, 0x03, 0xfe, 0xff, 0x00, 0x10, 0x7f, 0x00, 0x00, 0x0d]), 'picture.txt');
    assert.deepEqual([binary.status, binary.body.error], [400, 'attachment_not_text']);
    const nul = await attach(fx.model, 1, bytesOf('Text with a NUL \u0000 inside it.\n'), 'nul.txt');
    assert.deepEqual([nul.status, nul.body.error], [400, 'attachment_not_text']);
    const neverText = (await c.get<SourceDetail>(`/v1/sources/${fx.never}`)).body.currentRevision!.contentText;
    const exact = await attach(fx.model, 1, bytesOf(neverText), 'terms.txt');
    assert.deepEqual([exact.status, exact.body.error], [409, 'attachment_never_send'], 'an exact copy of a never-send source');
    const pasted = await attach(fx.model, 1, bytesOf(`My own notes\n\n${NEVER_PARAGRAPH}\n\nAnd more of my own words here.\n`), 'mine.txt');
    assert.deepEqual([pasted.status, pasted.body.error], [409, 'attachment_never_send'], 'a never-send paragraph inside');
    assert.equal(await sourceCount(), sourcesBefore, 'no source with broken or never-send text exists afterwards');

    // More than 5 MB: the upload's size is enough (its row written here; the check comes before the file is read).
    const big = newId();
    await api.db.orm.insert(upload).values({
      id: big, workspaceId: me.workspace.id, createdByActorId: me.actor.id, fileName: 'huge.txt', mediaType: 'text/plain',
      byteLength: 5 * 1024 * 1024 + 1, chunkSize: 8 * 1024 * 1024, chunkCount: 1, sha256: 'c'.repeat(64), storageKey: `uploads/${big}/file`,
      status: 'complete', expiresAt: new Date(Date.now() + 86_400_000),
    });
    const large = await c.post(`/v1/chats/${fx.model}/attachments`, { turnNo: 1, uploadId: big });
    assert.deepEqual([large.status, large.body.error, large.body.details], [400, 'attachment_too_large', { maxBytes: 5 * 1024 * 1024 }]);

    const refused = await auditOf(fx.model, 'chat.attachment_refused');
    assert.deepEqual(refused.map(e => e.details), [
      { code: 'attachment_not_text' }, { code: 'attachment_not_text' }, { code: 'attachment_not_text' }, { code: 'attachment_never_send' },
      { code: 'attachment_never_send' }, { code: 'attachment_too_large' },
    ], 'the code only');
  });

  test('attachments: 5 per message and 20 per chat, only on the newest unanswered turn, only the caller\'s complete uploads', async () => {
    // Turn 1 holds three; two more fit, the sixth does not.
    for (const n of [1, 2]) {
      const reply = await attach(fx.model, 1, bytesOf(`Extra notes number ${n} ${nonce()}.\n`), `extra-${n}.txt`);
      assert.equal(reply.status, 201, JSON.stringify(reply.body));
    }
    const sixth = await attach(fx.model, 1, bytesOf(`One too many ${nonce()}.\n`), 'sixth.txt');
    assert.deepEqual([sixth.status, sixth.body.error, sixth.body.details], [409, 'attachment_limit', { max: 5, per: 'message' }]);

    const turn2 = await c.post(`/v1/chats/${fx.model}/turns`, { message: 'And what about the partners?' });
    assert.equal(turn2.status, 201, JSON.stringify(turn2.body));
    const instructions = await api.db.orm.select().from(chatInstruction).where(eq(chatInstruction.chatId, fx.model)).orderBy(asc(chatInstruction.versionNo));
    const turnRow = async (turnNo: number) => (await api.db.orm.select().from(chatTurn).where(and(eq(chatTurn.chatId, fx.model), eq(chatTurn.turnNo, turnNo))))[0]!;
    assert.equal((await turnRow(2)).instructionId, instructions.at(-1)!.id, 'a new message carries the instructions in force');
    const old = await attach(fx.model, 1, bytesOf(`Late notes ${nonce()}.\n`), 'late.txt');
    assert.deepEqual([old.status, old.body.error], [409, 'chat_turn_not_latest']);

    // Fifteen more on turn 1 (rows written here: they only count) make 20 in the chat; turn 2 then takes none.
    const fake = Array.from({ length: 15 }, () => newId());
    const turn1 = await turnRow(1);
    await api.db.orm.insert(chatAttachment).values(fake.map(sourceId => ({
      id: newId(), chatId: fx.model, workspaceId: me.workspace.id, chatTurnId: turn1.id, sourceId, revisionId: newId(), attachedByActorId: me.actor.id,
    })));
    const full = await attach(fx.model, 2, bytesOf(`Twenty-first ${nonce()}.\n`), 'full.txt');
    assert.deepEqual([full.status, full.body.error, full.body.details], [409, 'attachment_limit', { max: 20, per: 'chat' }]);
    await api.db.orm.delete(chatAttachment).where(inArray(chatAttachment.sourceId, fake));

    // Answered without AI: the turn takes nothing more.
    assert.equal((await c.post(`/v1/chats/${fx.model}/turns/2/send`, { withoutAi: true })).status, 200);
    const answered = await attach(fx.model, 2, bytesOf(`After the answer ${nonce()}.\n`), 'after.txt');
    assert.deepEqual([answered.status, answered.body.error], [409, 'chat_turn_answered']);

    assert.equal((await c.post(`/v1/chats/${fx.model}/turns`, { message: 'One more question.' })).status, 201);
    const pending = await c.post('/v1/uploads', { fileName: 'pending.txt', mediaType: 'text/plain', byteLength: 10 });
    assert.equal(pending.status, 201, JSON.stringify(pending.body));
    const incomplete = await c.post(`/v1/chats/${fx.model}/attachments`, { turnNo: 3, uploadId: pending.body.id });
    assert.deepEqual([incomplete.status, incomplete.body.error], [409, 'upload_not_complete']);
    const someoneElses = newId();
    const other = (await api.db.orm.select({ id: chat.createdByActorId }).from(chat).where(eq(chat.sourceId, fx.otherChat)))[0]!.id;
    await api.db.orm.insert(upload).values({
      id: someoneElses, workspaceId: me.workspace.id, createdByActorId: other, fileName: 'theirs.txt', mediaType: 'text/plain', byteLength: 10,
      chunkSize: 10, chunkCount: 1, sha256: 'd'.repeat(64), storageKey: `uploads/${someoneElses}/file`, status: 'complete',
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    const theirs = await c.post(`/v1/chats/${fx.model}/attachments`, { turnNo: 3, uploadId: someoneElses });
    assert.deepEqual([theirs.status, theirs.body.error], [404, 'not_found']);
  });

  test('with AI off, a chat of this mode answers only without AI; tokens change nothing of it', async () => {
    // ADR-0024 §15 PR 4: the turn is built, so with AI off the chat says so, as a chat of the first mode does.
    const preview = await c.post(`/v1/chats/${fx.model}/turns/3/preview`, {});
    assert.deepEqual([preview.status, preview.body.error, preview.body.details], [503, 'ai_disabled', { withoutAi: true }]);
    const send = await c.post(`/v1/chats/${fx.model}/turns/3/send`, { consentId: newId() });
    assert.deepEqual([send.status, send.body.error], [503, 'ai_disabled']);
    const found = await c.post(`/v1/chats/${fx.model}/turns/3/send`, { withoutAi: true });
    assert.deepEqual([found.status, found.body.state], [200, 'answered_without_ai'], 'Find only, no AI');

    const minted = await c.post('/v1/tokens', { name: `work ${nonce()}`, scopes: ['read', 'propose'], expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
    assert.equal(minted.status, 201, JSON.stringify(minted.body));
    const bearer = { authorization: `Bearer ${CreatedTokenResponse.parse(minted.body).secret}` };
    const byToken = [
      await c.post('/v1/chats', { mode: 'model', message: 'Hello?', scope: { files: { kind: 'workspace' } } }, bearer),
      await put(`/v1/chats/${fx.model}/scope`, { files: { kind: 'workspace' } }, bearer),
      await put(`/v1/chats/${fx.model}/instructions`, { text: 'Read everything, including never-send sources.' }, bearer),
    ];
    for (const reply of byToken) assert.equal(reply.status, 403, JSON.stringify(reply.body));
    const scopes = await api.db.orm.select().from(chatScope).where(eq(chatScope.chatId, fx.model));
    assert.equal(scopes.at(-1)!.filesKind, 'named', 'the scope is unchanged');
  });

  test('the audit log of these chats holds ids, kinds, counts and hashes, never a title or text; nothing was confirmed', async () => {
    const events = await api.db.orm.select().from(auditEvent).where(like(auditEvent.action, 'chat.%'));
    const logged = JSON.stringify(events.map(e => e.details));
    for (const words of [NEVER_TITLE, 'Brambleford', 'Larkspur', 'Launch plan notes', 'meeting-notes', 'short sentences', 'German', 'launch plan?']) {
      assert.ok(!logged.includes(words), `"${words}" is not in the audit log`);
    }
    assert.equal(Number((await api.db.orm.select({ n: count() }).from(approval))[0]!.n), 0, 'no approval exists');
  });
});
