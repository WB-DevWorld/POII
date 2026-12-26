// ADR-0024 Ask POII "Work with a model" (§15 PR 2, without AI): what a chat of the second mode holds besides its turns.
// - The scope (§3): append-only versions (`chat_scope`, `chat_scope_item`), each with the SHA-256 of its canonical form,
//   which the consent and the preview's envelope will name; whether a new version is wider than the one before (a wider
//   one asks again: `consent_out_of_scope`, reason `scope`).
// - The keys (§2): `F` for a file, `G` for a folder or project, `C` for an earlier chat, issued once per thing and chat
//   and kept for the life of the chat. The model can name nothing else.
// - The text check of an attachment (§6): text, recognised by its content. A PDF, an office file or a picture is read by
//   a job first (ChatsService, FilesService.attachFile; the owner's decision of 2026-12-14); `attachingJobs` lists the
//   jobs still reading, which Preview and Send of their turn wait for.
// - The work view of `GET /v1/chats/:id`.
// Nothing here sends anything, reads with AI or confirms anything. Ids, hashes and counts go to the audit log, never a
// title or text.
import {
  CHAT_ATTACH_FILE_JOB, CHAT_SCOPE_MAX_CHATS, CHAT_SCOPE_MAX_FILES, type ChatAttachmentView, type ChatModelScope, type ChatScopeItemView,
  type ChatWorkView, type FileReadReason, type FileReadState,
} from '@poii/contracts';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { aiNotAllowed } from '../../ai/disclosure.js';
import { AppError, badRequest, conflict, notFound } from '../../common/errors.js';
import type { RequestContext } from '../../common/request-context.js';
import { canonicalJson, iso, newId, sha256Hex } from '../../common/util.js';
import {
  chat, chatAttachment, chatInstruction, chatKey, chatScope, chatScopeItem, chatTurn, folder, job, project, source, sourceRevision,
  type ChatScopeItemRow, type ChatScopeRow,
} from '../../db/schema/index.js';
import type { Exec } from '../../db/types.js';

export type ModelScope = z.output<typeof ChatModelScope>;
export interface ScopeItem { kind: 'source' | 'folder' | 'project' | 'chat'; targetId: string }

/** The version of the scope's canonical form. A new form is a new version, never an edit of this one. */
export const SCOPE_CANONICAL_VERSION = 1;

/** The things a scope names: the sources named, its folder or project, the chats named. */
export function scopeItems(scope: ModelScope): ScopeItem[] {
  const items: ScopeItem[] = [];
  if (scope.files.kind === 'named') for (const id of scope.files.sourceIds) items.push({ kind: 'source', targetId: id });
  if (scope.files.kind === 'folder') items.push({ kind: 'folder', targetId: scope.files.folderId });
  if (scope.files.kind === 'project') items.push({ kind: 'project', targetId: scope.files.projectId });
  if (scope.chats.kind === 'named') for (const id of scope.chats.chatIds) items.push({ kind: 'chat', targetId: id });
  return items;
}

/**
 * The canonical form of a scope (version 1): `{"chats":{"ids":[…],"kind":…},"files":{"ids":[…],"kind":…},"v":1}` with
 * sorted keys and sorted ids, so the same scope always hashes the same, whatever order its ids were named in.
 */
export function scopeCanonical(scope: ModelScope): string {
  const sorted = (ids: string[]) => [...ids].sort();
  const files = scope.files.kind === 'named' ? sorted(scope.files.sourceIds)
    : scope.files.kind === 'folder' ? [scope.files.folderId] : scope.files.kind === 'project' ? [scope.files.projectId] : [];
  const chats = scope.chats.kind === 'named' ? sorted(scope.chats.chatIds) : [];
  return canonicalJson({ v: SCOPE_CANONICAL_VERSION, files: { kind: scope.files.kind, ids: files }, chats: { kind: scope.chats.kind, ids: chats } });
}

export const scopeSha256 = (scope: ModelScope): string => sha256Hex(scopeCanonical(scope));

/** A scope version read back from its rows. */
export function scopeFromRows(row: Pick<ChatScopeRow, 'filesKind' | 'chatsKind'>, items: Array<Pick<ChatScopeItemRow, 'kind' | 'targetId'>>): ModelScope {
  const of = (kind: string) => items.filter(i => i.kind === kind).map(i => i.targetId).sort();
  const files: ModelScope['files'] = row.filesKind === 'named' ? { kind: 'named', sourceIds: of('source') }
    : row.filesKind === 'folder' ? { kind: 'folder', folderId: of('folder')[0]! }
      : row.filesKind === 'project' ? { kind: 'project', projectId: of('project')[0]! } : { kind: 'workspace' };
  const chats: ModelScope['chats'] = row.chatsKind === 'named' ? { kind: 'named', chatIds: of('chat') } : { kind: row.chatsKind as 'none' | 'mine' };
  return { files, chats };
}

/**
 * ADR-0024 §3: whether `after` may let the model read something `before` did not: a file, folder or chat added, `named`
 * to `folder`, `none` to `named`, anything to `workspace`. Where that cannot be told from the two scopes alone it counts
 * as wider (builder's resolution: asking again is the safe side): named files after a folder or project, another folder
 * or project, a folder after a project other than its own. `projectOfNewFolder` is the project of `after`'s folder.
 */
export function scopeWidened(before: ModelScope, after: ModelScope, projectOfNewFolder: string | null = null): boolean {
  return filesWidened(before.files, after.files, projectOfNewFolder) || chatsWidened(before.chats, after.chats);
}

function filesWidened(b: ModelScope['files'], a: ModelScope['files'], projectOfNewFolder: string | null): boolean {
  if (a.kind === 'workspace') return b.kind !== 'workspace';
  if (b.kind === 'workspace') return false;
  if (a.kind === 'named') {
    if (!a.sourceIds.length) return false;
    return b.kind === 'named' ? a.sourceIds.some(id => !b.sourceIds.includes(id)) : true;
  }
  if (a.kind === 'folder') {
    if (b.kind === 'folder') return a.folderId !== b.folderId;
    if (b.kind === 'project') return projectOfNewFolder !== b.projectId;
    return true;
  }
  return b.kind === 'project' ? a.projectId !== b.projectId : true;
}

function chatsWidened(b: ModelScope['chats'], a: ModelScope['chats']): boolean {
  if (a.kind === 'none') return false;
  if (a.kind === 'mine') return b.kind !== 'mine';
  if (b.kind === 'mine') return false;
  return b.kind === 'none' ? true : a.chatIds.some(id => !b.chatIds.includes(id));
}

// ----- checks before a scope is saved ------------------------------------------------------------------------------

const tooLarge = (kind: 'files' | 'chats', max: number, named: number) => badRequest('chat_scope_too_large',
  kind === 'files' ? `A chat's scope names at most ${max} files; choose a folder or a project instead` : `A chat's scope names at most ${max} earlier chats; choose all your chats instead`,
  { kind, max, named });

/**
 * What a scope names exists in this workspace and may be named: a named file is a source that is not a chat and is not
 * never send to AI; the folder or project exists; a named chat is one of the caller's own chats, not this one, and not
 * never send to AI as kept (ADR-0024 §5, §7). The limits first: 20 files, 10 chats (`400 chat_scope_too_large`). Returns
 * the project of the scope's folder (for scopeWidened).
 */
export async function assertScopeTargets(exec: Exec, ctx: RequestContext, chatId: string, scope: ModelScope): Promise<{ projectOfFolder: string | null }> {
  if (scope.files.kind === 'named' && scope.files.sourceIds.length > CHAT_SCOPE_MAX_FILES) {
    throw tooLarge('files', CHAT_SCOPE_MAX_FILES, scope.files.sourceIds.length);
  }
  if (scope.chats.kind === 'named' && scope.chats.chatIds.length > CHAT_SCOPE_MAX_CHATS) {
    throw tooLarge('chats', CHAT_SCOPE_MAX_CHATS, scope.chats.chatIds.length);
  }
  const ws = ctx.workspace.id;
  if (scope.files.kind === 'named' && scope.files.sourceIds.length) {
    const ids = scope.files.sourceIds;
    const rows = await exec.select({ id: source.id, kind: source.kind, aiAllowed: source.aiAllowed }).from(source)
      .where(and(eq(source.workspaceId, ws), inArray(source.id, ids)));
    const byId = new Map(rows.map(r => [r.id, r]));
    for (const id of ids) {
      const row = byId.get(id);
      if (!row) throw notFound('Source');
      if (row.kind === 'chat') throw conflict('source_is_chat', 'A chat is named among the earlier chats, not among the files', { sourceId: id });
      if (!row.aiAllowed) throw aiNotAllowed('This source is marked never send to AI; the model can never read it', { sourceId: id });
    }
  }
  let projectOfFolder: string | null = null;
  if (scope.files.kind === 'folder') {
    const row = (await exec.select({ projectId: folder.projectId }).from(folder)
      .where(and(eq(folder.id, scope.files.folderId), eq(folder.workspaceId, ws))))[0];
    if (!row) throw notFound('Folder');
    projectOfFolder = row.projectId;
  }
  if (scope.files.kind === 'project') {
    const row = (await exec.select({ id: project.id }).from(project)
      .where(and(eq(project.id, scope.files.projectId), eq(project.workspaceId, ws))))[0];
    if (!row) throw notFound('Project');
  }
  if (scope.chats.kind === 'named') {
    const ids = scope.chats.chatIds;
    if (ids.includes(chatId)) {
      throw badRequest('validation_failed', 'A chat cannot name itself among the earlier chats', [{ path: ['chats', 'chatIds'], message: 'A chat cannot read itself' }]);
    }
    const rows = await exec.select({ id: chat.sourceId, by: chat.createdByActorId, aiAllowed: source.aiAllowed }).from(chat)
      .innerJoin(source, and(eq(source.id, chat.sourceId), eq(source.kind, 'chat')))
      .where(and(eq(chat.workspaceId, ws), inArray(chat.sourceId, ids)));
    const byId = new Map(rows.map(r => [r.id, r]));
    for (const id of ids) {
      const row = byId.get(id);
      if (!row) throw notFound('Chat');
      if (row.by !== ctx.actor.id) throw new AppError(403, 'chat_not_yours', 'Only your own earlier chats can be read in a chat', { chatId: id });
      if (!row.aiAllowed) throw aiNotAllowed('This chat is never send to AI; the model can never read it', { chatId: id });
    }
  }
  return { projectOfFolder };
}

// ----- versions ---------------------------------------------------------------------------------------------------

export async function newestScope(exec: Exec, chatId: string): Promise<{ row: ChatScopeRow; scope: ModelScope } | null> {
  const row = (await exec.select().from(chatScope).where(eq(chatScope.chatId, chatId)).orderBy(desc(chatScope.versionNo)).limit(1))[0];
  if (!row) return null;
  const items = await exec.select({ kind: chatScopeItem.kind, targetId: chatScopeItem.targetId }).from(chatScopeItem)
    .where(eq(chatScopeItem.chatScopeId, row.id));
  return { row, scope: scopeFromRows(row, items) };
}

/**
 * A new version of a chat's scope, with its items, and the keys of what it names (builder's resolution: a thing named in
 * "Look in" gets its key when it is named, so the first request can list it with its key). The caller holds the chat's
 * row lock and has checked the targets.
 */
export async function writeScope(
  tx: Exec, ctx: RequestContext, chatId: string, versionNo: number, scope: ModelScope,
): Promise<{ versionNo: number; scopeSha256: string }> {
  const id = newId();
  const sha = scopeSha256(scope);
  await tx.insert(chatScope).values({
    id, chatId, workspaceId: ctx.workspace.id, versionNo, filesKind: scope.files.kind, chatsKind: scope.chats.kind, scopeSha256: sha,
    createdByActorId: ctx.actor.id,
  });
  const items = scopeItems(scope);
  if (items.length) await tx.insert(chatScopeItem).values(items.map(i => ({ id: newId(), chatScopeId: id, kind: i.kind, targetId: i.targetId })));
  await issueKeys(tx, chatId, ctx.workspace.id, items.map(i => ({ kind: i.kind === 'source' ? 'file' : i.kind, targetId: i.targetId })));
  return { versionNo, scopeSha256: sha };
}

/** The newest version of "Your own instructions", or null when none was ever written. */
export async function newestInstruction(exec: Exec, chatId: string) {
  return (await exec.select().from(chatInstruction).where(eq(chatInstruction.chatId, chatId)).orderBy(desc(chatInstruction.versionNo)).limit(1))[0] ?? null;
}

/** "Your own instructions" as stored: line ends as `\n`, and only spaces count as none (an empty text clears them). */
export function instructionsText(text: string | undefined): string {
  const normalised = (text ?? '').replace(/\r\n?/g, '\n');
  return normalised.trim() ? normalised : '';
}

// ----- keys ---------------------------------------------------------------------------------------------------------

export type KeyKind = 'file' | 'folder' | 'project' | 'chat';
const KEY_PREFIX: Record<KeyKind, 'F' | 'G' | 'C'> = { file: 'F', folder: 'G', project: 'G', chat: 'C' };

/**
 * ADR-0024 §2: the chat's key of each thing, in the order given: the one issued before, or the next free number of its
 * letter. One key per thing and chat, kept for the life of the chat. The caller holds the chat's row lock.
 */
export async function issueKeys(tx: Exec, chatId: string, workspaceId: string, things: Array<{ kind: KeyKind; targetId: string }>): Promise<string[]> {
  if (!things.length) return [];
  const existing = await tx.select({ key: chatKey.key, kind: chatKey.kind, targetId: chatKey.targetId }).from(chatKey).where(eq(chatKey.chatId, chatId));
  const byThing = new Map(existing.map(k => [`${k.kind}:${k.targetId}`, k.key]));
  const next: Record<'F' | 'G' | 'C', number> = { F: 1, G: 1, C: 1 };
  for (const k of existing) {
    const letter = k.key[0] as 'F' | 'G' | 'C';
    next[letter] = Math.max(next[letter], Number(k.key.slice(1)) + 1);
  }
  const fresh: Array<typeof chatKey.$inferInsert> = [];
  const keys = things.map(t => {
    const thing = `${t.kind}:${t.targetId}`;
    let key = byThing.get(thing);
    if (!key) {
      const letter = KEY_PREFIX[t.kind];
      key = `${letter}${next[letter]++}`;
      byThing.set(thing, key);
      fresh.push({ id: newId(), chatId, workspaceId, key, kind: t.kind, targetId: t.targetId });
    }
    return key;
  });
  if (fresh.length) await tx.insert(chatKey).values(fresh);
  return keys;
}

// ----- the text of an attachment ------------------------------------------------------------------------------------

const startsWith = (bytes: Uint8Array, prefix: number[]) => prefix.every((b, i) => bytes[i] === b);
/** Formats that can be all ASCII and still are not text: a PDF, and a zip (office files, ADR-0025 §1). */
const NOT_TEXT_SIGNATURES = [
  [0x25, 0x50, 0x44, 0x46, 0x2d], // %PDF-
  [0x50, 0x4b, 0x03, 0x04], // PK, a zip
];
/** Control characters other than tab, line feed, form feed and carriage return: not in text. */
const CONTROL = /[\u0000-\u0008\u000b\u000e-\u001f\u007f]/u;

/**
 * ADR-0024 §6, until ADR-0025's reading exists: the text of an attached file, recognised by its content, never by its name
 * or media type; null when it is not text. UTF-8 (a byte order mark is dropped), or UTF-16 with its byte order mark,
 * decoded strictly; no NUL and no other control character than tab, line feed, form feed and carriage return; not a
 * PDF or a zip, which can be all ASCII; not empty or only spaces. Line ends stay as they are.
 */
export function attachmentText(bytes: Uint8Array): string | null {
  if (!bytes.length || NOT_TEXT_SIGNATURES.some(sig => startsWith(bytes, sig))) return null;
  const encoding = startsWith(bytes, [0xff, 0xfe]) ? 'utf-16le' : startsWith(bytes, [0xfe, 0xff]) ? 'utf-16be' : 'utf-8';
  let text: string;
  try {
    text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  if (CONTROL.test(text) || !text.trim()) return null;
  return text;
}

/**
 * The files attached to a chat that are still being read (CHAT_ATTACH_FILE_JOB queued or running, a retry waiting
 * included), oldest first, with the turn each goes with. A job that ended (read and attached, refused, failed) is not
 * listed: the attachment, or nothing, is what it left.
 */
export async function attachingJobs(exec: Exec, chatId: string): Promise<Array<{ jobId: string; turnNo: number }>> {
  const rows = await exec.select({ id: job.id, payload: job.payload }).from(job).where(and(
    eq(job.kind, CHAT_ATTACH_FILE_JOB), inArray(job.status, ['queued', 'running']), sql`${job.payload}->>'chatId' = ${chatId}`,
  )).orderBy(asc(job.createdAt), asc(job.id));
  return rows.map(r => ({ jobId: r.id, turnNo: Number(r.payload.turnNo) })).filter(r => Number.isInteger(r.turnNo) && r.turnNo >= 1);
}

// ----- the view ------------------------------------------------------------------------------------------------------

/**
 * `ChatDetail.work`: the scope in force with what it names (keys, titles read now), "Your own instructions" in force and
 * the attachments, oldest first. In AI context (#18) the title of a source or chat that is never send to AI is left out.
 */
export async function workView(exec: Exec, chatId: string, aiContext: boolean): Promise<ChatWorkView | null> {
  const newest = await newestScope(exec, chatId);
  if (!newest) return null;
  const keys = await exec.select({ key: chatKey.key, kind: chatKey.kind, targetId: chatKey.targetId }).from(chatKey).where(eq(chatKey.chatId, chatId));
  const keyOf = (kind: KeyKind, id: string) => keys.find(k => k.kind === kind && k.targetId === id)?.key ?? null;
  const attachments = await exec.select({
    turnNo: chatTurn.turnNo, sourceId: chatAttachment.sourceId, revisionId: chatAttachment.revisionId,
    attachedByActorId: chatAttachment.attachedByActorId, createdAt: chatAttachment.createdAt,
    readState: sourceRevision.readState, readReason: sourceRevision.readReason,
  }).from(chatAttachment).innerJoin(chatTurn, eq(chatTurn.id, chatAttachment.chatTurnId))
    .leftJoin(sourceRevision, eq(sourceRevision.id, chatAttachment.revisionId))
    .where(eq(chatAttachment.chatId, chatId)).orderBy(asc(chatAttachment.createdAt), asc(chatAttachment.id));

  const items = scopeItems(newest.scope);
  const sourceIds = [...new Set([...items.filter(i => i.kind === 'source' || i.kind === 'chat').map(i => i.targetId), ...attachments.map(a => a.sourceId)])];
  const sources = sourceIds.length
    ? await exec.select({ id: source.id, title: source.title, aiAllowed: source.aiAllowed }).from(source).where(inArray(source.id, sourceIds))
    : [];
  const sourceBy = new Map(sources.map(s => [s.id, s]));
  const folderRow = newest.scope.files.kind === 'folder'
    ? (await exec.select({ name: folder.name }).from(folder).where(eq(folder.id, newest.scope.files.folderId)))[0] : undefined;
  const projectRow = newest.scope.files.kind === 'project'
    ? (await exec.select({ name: project.name }).from(project).where(eq(project.id, newest.scope.files.projectId)))[0] : undefined;
  const titleOf = (row: { title: string; aiAllowed: boolean } | undefined) => (!row ? null : aiContext && !row.aiAllowed ? null : row.title);

  const itemViews: ChatScopeItemView[] = items.map(i => {
    if (i.kind === 'folder' || i.kind === 'project') {
      const named = i.kind === 'folder' ? folderRow : projectRow;
      return { kind: i.kind, id: i.targetId, key: keyOf(i.kind, i.targetId), title: named?.name ?? null, available: !!named, aiAllowed: null };
    }
    const row = sourceBy.get(i.targetId);
    return {
      kind: i.kind, id: i.targetId, key: keyOf(i.kind === 'source' ? 'file' : 'chat', i.targetId), title: titleOf(row), available: !!row,
      aiAllowed: row ? row.aiAllowed : null,
    };
  });
  const attachmentViews: ChatAttachmentView[] = attachments.map(a => {
    const row = sourceBy.get(a.sourceId);
    return {
      turnNo: a.turnNo, sourceId: a.sourceId, revisionId: a.revisionId, key: keyOf('file', a.sourceId), title: titleOf(row), available: !!row,
      aiAllowed: row ? row.aiAllowed : null, attachedByActorId: a.attachedByActorId, attachedAt: iso(a.createdAt),
      // A file's reading (ADR-0025); null for text. Said only while the file is there and its title may be shown.
      reading: a.readState && titleOf(row) !== null
        ? { state: a.readState as FileReadState, reason: (a.readReason ?? null) as FileReadReason | null }
        : null,
    };
  });
  const instruction = await newestInstruction(exec, chatId);
  return {
    scope: {
      versionNo: newest.row.versionNo, scopeSha256: newest.row.scopeSha256, scope: newest.scope, items: itemViews,
      setByActorId: newest.row.createdByActorId, setAt: iso(newest.row.createdAt),
    },
    instructions: instruction && instruction.text
      ? { versionNo: instruction.versionNo, text: instruction.text, textSha256: instruction.textSha256, setAt: iso(instruction.createdAt) }
      : null,
    attachments: attachmentViews,
    attaching: await attachingJobs(exec, chatId),
  };
}
