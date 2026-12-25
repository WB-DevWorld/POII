// ADR-0024 §2, §3, §4 and §5, "Work with a model": the reads POII runs for the model, each checked before anything is
// returned, in this order, every time: (1) the request is well formed; (2) its key was issued in this chat; (3) what it
// names is inside the chat's scope and still exists; (4) it is not never send to AI; (5) the person may still read it and
// use AI (checked by the turn before each round's reads, work-run in execution.ts); (6) it has text; (7) the turn's limits
// allow it (requests per turn, characters per read and per request, and money: the next round must still fit inside
// the turn limit). A refused request gets its fixed line (work-prompt.ts) and is recorded with its reason. Information
// policy. Writes `chat_read`, `chat_material` and `chat_key` rows in the caller's transaction, which holds the chat's
// row lock.
//
// The scope (§3) is read as it is at each read: the turn's own version (named by its envelope) and the chat's newest
// version must both hold the thing, so a scope narrowed during a turn applies at once and one widened needs a new
// consent first. Attachments made in the chat are always in it. A chat's own source and other chats are never files.
//
// Never-send (§5): a never-send file is not read, not listed, its title, its length and the fact that it exists are not
// sent; the search leaves never-send records and passages out in SQL (retrieval.ts) and counts them for the person only;
// a folder or project whose name is withheld (disclosure.ts withheldNames) is not listed.
//
// Earlier chats (§7; §15 PR 5): only when the scope allows them (`named` or `mine`), only the person's own, never this
// one; listed at the top of the scope with their keys (`C…`), and read with `poii_read_chat` (work-chat-read.ts) while
// their kept flag allows it. Never by search.
import { and, asc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { audit } from '../common/audit.js';
import type { RequestContext } from '../common/request-context.js';
import { newId, sha256Hex } from '../common/util.js';
import { chatKey, chatMaterial, chatRead, chatScope, chatScopeItem, chatTurn, folder, project, source, sourceRevision, type ChatReadRow } from '../db/schema/index.js';
import type { Exec } from '../db/types.js';
import type { MapPart } from '../domain/reading-layout.js';
import { issueKeys, scopeFromRows, type KeyKind, type ModelScope } from '../modules/chats/chat-work.js';
import { retrieve, searchWords, wrapItem, type FoundItem } from '../modules/chats/retrieval.js';
import type { AiAskSentItem, AiToolCall, AiWorkLimits } from '../ports/ai-execution.js';
import { newItemRef, passageRequestText, recordRequestText } from './ask-request.js';
import { withheldNames } from './disclosure.js';
import { anyMessageNeverSend, chatReadResult, earlierChat, listableChats, readRevisionOf, revisionText } from './work-chat-read.js';
import { listRowText, listText, readMarkerHex, refusalLine, searchResultText, wrapList, type WorkRefusal } from './work-prompt.js';
import { parseWorkToolCall, type WorkReadRequest } from './work-tools.js';
import { cutAtParagraph, fileReadResult, noTextLines, revisionMaps } from './work-turn.js';

/** ADR-0024 §2 (constants): the most items one search returns, and the rows of one list page. */
export const SEARCH_ITEMS = 10;
export const LIST_PAGE_ROWS = 100;
/** Arguments kept with a read request are at most this long as JSON; longer ones are kept as `{}` (they were not understood). */
const MAX_ARGUMENTS_JSON = 2_000;

// ----- the scope -----------------------------------------------------------------------------------------------------

/** One version of a chat's scope, as its rows hold it. */
export interface ScopeVersion {
  rowId: string;
  versionNo: number;
  scopeSha256: string;
  scope: ModelScope;
}

/** The scope a turn reads within: its own version and the chat's newest. */
export interface WorkScope {
  chatId: string;
  workspaceId: string;
  turn: ScopeVersion;
  newest: ScopeVersion;
}

export async function scopeVersion(exec: Exec, chatId: string, versionNo: number | null): Promise<ScopeVersion | null> {
  const row = (await exec.select().from(chatScope)
    .where(and(eq(chatScope.chatId, chatId), versionNo === null ? undefined : eq(chatScope.versionNo, versionNo)))
    .orderBy(sql`${chatScope.versionNo} DESC`).limit(1))[0];
  if (!row) return null;
  const items = await exec.select({ kind: chatScopeItem.kind, targetId: chatScopeItem.targetId }).from(chatScopeItem).where(eq(chatScopeItem.chatScopeId, row.id));
  return { rowId: row.id, versionNo: row.versionNo, scopeSha256: row.scopeSha256, scope: scopeFromRows(row, items) };
}

/** The turn's scope: the version its envelope names and the newest; null when either is gone. */
export async function workScope(exec: Exec, chatId: string, workspaceId: string, versionNo: number): Promise<WorkScope | null> {
  const turn = await scopeVersion(exec, chatId, versionNo);
  const newest = await scopeVersion(exec, chatId, null);
  return turn && newest ? { chatId, workspaceId, turn, newest } : null;
}

const folderTree = (folderId: string, ws: string): SQL => sql`WITH RECURSIVE tree(id) AS (
    SELECT f.id FROM folder f WHERE f.id = ${folderId}::uuid AND f.workspace_id = ${ws}::uuid
    UNION SELECT c.id FROM folder c JOIN tree ON c.parent_folder_id = tree.id
  ) SELECT id FROM tree`;

/** The sources one scope version holds (before the checks on each source), attachments of the chat included. */
function scopeSources(v: ScopeVersion, chatId: string, ws: string): SQL {
  const attached = sql`SELECT a.source_id FROM chat_attachment a WHERE a.chat_id = ${chatId}::uuid`;
  const files = v.scope.files;
  switch (files.kind) {
    case 'named':
      return sql`SELECT i.target_id FROM chat_scope_item i WHERE i.chat_scope_id = ${v.rowId}::uuid AND i.kind = 'source' UNION ${attached}`;
    case 'folder':
      return sql`SELECT fs.source_id FROM folder_source fs WHERE fs.folder_id IN (${folderTree(files.folderId, ws)}) UNION ${attached}`;
    case 'project':
      return sql`SELECT sp.source_id FROM source_project sp WHERE sp.project_id = ${files.projectId}::uuid
        UNION SELECT fs.source_id FROM folder_source fs JOIN folder f ON f.id = fs.folder_id WHERE f.project_id = ${files.projectId}::uuid
        UNION ${attached}`;
    case 'workspace':
      return sql`SELECT s.id FROM source s WHERE s.workspace_id = ${ws}::uuid`;
  }
}

/** A test on a source id column: the source is in the turn's scope and in the newest one. */
export const scopeMember = (scope: WorkScope) => (column: SQL): SQL =>
  sql`(${column} IN (${scopeSources(scope.turn, scope.chatId, scope.workspaceId)}) AND ${column} IN (${scopeSources(scope.newest, scope.chatId, scope.workspaceId)}))`;

/** Whether a folder or project may be listed into under one scope version. */
async function containerInVersion(exec: Exec, v: ScopeVersion, ws: string, target: { kind: 'folder' | 'project'; id: string; projectId: string | null }): Promise<boolean> {
  const files = v.scope.files;
  if (files.kind === 'workspace') return true;
  if (files.kind === 'named') return false;
  if (files.kind === 'project') return target.kind === 'project' ? target.id === files.projectId : target.projectId === files.projectId;
  if (target.kind === 'project') return false;
  const rows = await exec.execute<{ id: string }>(sql`SELECT id FROM (${folderTree(files.folderId, ws)}) t WHERE t.id = ${target.id}::uuid`);
  return rows.rows.length > 0;
}

/**
 * Whether an earlier chat is in one scope version (ADR-0024 §7): `mine` holds every chat of the person's (the caller
 * checks whose it is), `named` the chats it names, `none` none.
 */
function chatInVersion(v: ScopeVersion, chatId: string): boolean {
  const chats = v.scope.chats;
  return chats.kind === 'mine' || (chats.kind === 'named' && chats.chatIds.includes(chatId));
}

/** The chats a list may show under both versions: null for all the person's own, else the ids named in both. */
function chatsInScope(scope: WorkScope): string[] | null {
  const [a, b] = [scope.turn.scope.chats, scope.newest.scope.chats];
  if (a.kind === 'none' || b.kind === 'none') return [];
  if (a.kind === 'mine' && b.kind === 'mine') return null;
  const named = a.kind === 'named' ? a.chatIds : (b as { chatIds: string[] }).chatIds;
  return named.filter(id => chatInVersion(scope.turn, id) && chatInVersion(scope.newest, id));
}

// ----- one round's reads ---------------------------------------------------------------------------------------------

export interface ServeInput {
  ctx: RequestContext;
  scope: WorkScope;
  turnId: string;
  turnNo: number;
  roundNo: number;
  calls: AiToolCall[];
  limits: AiWorkLimits;
  /** Read requests this attempt of the turn made before this round (served or refused). */
  requestsBefore: number;
  /**
   * The turn's limits in characters and money for the next round: true when the next request still fits with these
   * results (this round's results so far, the candidate, and the shortest line for each request still to answer).
   */
  fits: (results: string[]) => boolean;
  /** "Ask every time" (ADR-0024 §3): record the requests, serve none; the person chooses. */
  hold: boolean;
  /**
   * ADR-0024 §3 (§15 PR 6), the person's choice on a round held under "Ask every time": `rows` are the round's reads as
   * recorded (one per call, in order). `send` serves each as it would have been served (the same read id, so the same
   * markers); `without` refuses each with "(Not read: the person chose not to send this.)". A read refused when it was
   * asked (not understood) keeps its outcome. The rows are updated, never inserted again.
   */
  decide?: { choice: 'send' | 'without'; rows: ChatReadRow[] };
}

export interface ServedRound {
  results: Array<{ callId: string; text: string }>;
  /** What the answer may cite from this round: the reads of files and the search items. */
  items: AiAskSentItem[];
  rows: ChatReadRow[];
  /** Search matches left out because they are never send to AI (a count, never a title). */
  neverSendLeftOut: number;
  waiting: number;
}

/** What one request asks for once understood, keyed. */
type Asked = WorkReadRequest | null;

const argumentsOf = (call: AiToolCall): Record<string, unknown> => {
  const args = call.arguments ?? {};
  try {
    return JSON.stringify(args).length <= MAX_ARGUMENTS_JSON ? args : {};
  } catch {
    return {};
  }
};

const kindOf = (asked: Asked, call: AiToolCall): ChatReadRow['kind'] => {
  const name = asked?.tool ?? call.name;
  switch (name) {
    case 'poii_list':
      return 'list';
    case 'poii_read_file':
      return 'read_file';
    case 'poii_search':
      return 'search';
    case 'poii_read_chat':
      return 'read_chat';
    default:
      return null;
  }
};

async function nextNumber(exec: Exec, chatId: string, column: 'read' | 'item'): Promise<number> {
  const row = column === 'read'
    ? (await exec.execute<{ n: number | null }>(sql`SELECT max(substring(read_key FROM 2)::int) AS n FROM chat_read WHERE chat_id = ${chatId}::uuid AND read_key IS NOT NULL`)).rows[0]
    : (await exec.execute<{ n: number | null }>(sql`SELECT max(substring(m.item_key FROM 2)::int) AS n FROM chat_material m JOIN chat_turn t ON t.id = m.chat_turn_id
        WHERE t.chat_id = ${chatId}::uuid AND m.item_key LIKE 'M%'`)).rows[0];
  return Number(row?.n ?? 0) + 1;
}

/** The next free read key number of a chat (`R…`), for a new preview's attachments. The caller holds the chat's lock. */
export const nextReadKeyNo = (exec: Exec, chatId: string): Promise<number> => nextNumber(exec, chatId, 'read');

async function keyTarget(exec: Exec, chatId: string, key: string): Promise<{ kind: KeyKind; targetId: string } | null> {
  const row = (await exec.select({ kind: chatKey.kind, targetId: chatKey.targetId }).from(chatKey).where(and(eq(chatKey.chatId, chatId), eq(chatKey.key, key))))[0];
  return row ? { kind: row.kind as KeyKind, targetId: row.targetId } : null;
}

/** A file named by a key, checked: the key, the scope and existence, never-send. Its newest revision when it passes. */
async function checkedFile(exec: Exec, scope: WorkScope, key: string): Promise<
  { refused: WorkRefusal | 'wrong_kind'; sourceId: string | null }
  | { refused: null; sourceId: string; revisionId: string; text: string; origin: Record<string, unknown>; parts: MapPart[] | undefined }
> {
  const target = await keyTarget(exec, scope.chatId, key);
  if (!target) return { refused: 'out_of_scope', sourceId: null };
  if (target.kind !== 'file') return { refused: 'wrong_kind', sourceId: null };
  const src = (await exec.select({ id: source.id, kind: source.kind, aiAllowed: source.aiAllowed, origin: source.origin }).from(source)
    .where(and(eq(source.id, target.targetId), eq(source.workspaceId, scope.workspaceId))))[0];
  if (!src || src.kind === 'chat') return { refused: 'gone', sourceId: src ? null : target.targetId };
  const inScope = await exec.execute<{ ok: boolean }>(sql`SELECT ${scopeMember(scope)(sql`${src.id}::uuid`)} AS ok`);
  if (!inScope.rows[0]?.ok) return { refused: 'out_of_scope', sourceId: src.id };
  if (!src.aiAllowed) return { refused: 'never_send', sourceId: src.id };
  const rev = (await exec.select({ id: sourceRevision.id, text: sourceRevision.contentText, readState: sourceRevision.readState }).from(sourceRevision)
    .where(eq(sourceRevision.sourceId, src.id)).orderBy(sql`${sourceRevision.revisionNo} DESC`).limit(1))[0];
  if (!rev) return { refused: 'gone', sourceId: src.id };
  // ADR-0025 §4: a file that is not text is read as its Reader shows it, laid out from its map.
  const parts = (await revisionMaps(exec, scope.workspaceId, [rev])).get(rev.id);
  return { refused: null, sourceId: src.id, revisionId: rev.id, text: rev.text, origin: (src.origin ?? {}) as Record<string, unknown>, parts };
}

/**
 * Runs one round's read requests in the order asked (ADR-0024 §2): each checked, then served (whole, in part) or refused
 * with its fixed line, and recorded with its result's hash (never its text, except a list page's, which has no other
 * source). Under "Ask every time" the requests are recorded and none is served, until the person chooses (`decide`).
 * The caller holds the chat's row lock.
 */
export async function serveRound(tx: Exec, input: ServeInput): Promise<ServedRound> {
  const { ctx, scope } = input;
  const ws = scope.workspaceId;
  const out: ServedRound = { results: [], items: [], rows: [], neverSendLeftOut: 0, waiting: 0 };
  let readKeyNo = await nextNumber(tx, scope.chatId, 'read');
  let itemNo = await nextNumber(tx, scope.chatId, 'item');
  const withheld = await withheldNames(tx, ws);
  const minimal = refusalLine('limit');
  const fitsWith = (candidate: string | null, index: number) => input.fits([
    ...out.results.map(r => r.text), ...(candidate === null ? [] : [candidate]), ...input.calls.slice(index + (candidate === null ? 0 : 1)).map(() => minimal),
  ]);

  for (const [index, call] of input.calls.entries()) {
    const orderNo = index + 1;
    const asked = parseWorkToolCall(call);
    const existing = input.decide?.rows[index];
    if (input.decide && (!existing || existing.callId !== call.callId || existing.orderNo !== orderNo || existing.roundNo !== input.roundNo)) {
      throw new Error('The reads to decide are not those the reply asked for');
    }
    const id = existing?.id ?? newId();
    const base = {
      id, chatId: scope.chatId, workspaceId: ws, chatTurnId: input.turnId, roundNo: input.roundNo, orderNo, callId: call.callId,
      kind: kindOf(asked, call), arguments: argumentsOf(call),
    };
    const record = async (row: typeof chatRead.$inferInsert, text: string | null, items: AiAskSentItem[] = [], material: Array<typeof chatMaterial.$inferInsert> = []) => {
      const { id: _id, ...fields } = row;
      const saved = existing
        ? (await tx.update(chatRead).set(fields).where(eq(chatRead.id, existing.id)).returning())[0]!
        : (await tx.insert(chatRead).values(row).returning())[0]!;
      if (material.length) await tx.insert(chatMaterial).values(material);
      out.rows.push(saved);
      if (text !== null) out.results.push({ callId: call.callId, text });
      out.items.push(...items);
      const served = row.outcome === 'whole' || row.outcome === 'part';
      await audit(tx, ctx, served ? 'ai.read_served' : row.outcome === 'refused' ? 'ai.read_refused' : 'ai.read_asked', 'source', scope.chatId, {
        chatTurnId: input.turnId, turnNo: input.turnNo, roundNo: input.roundNo, orderNo, readId: id, kind: row.kind ?? null,
        ...(served ? { outcome: row.outcome, readKey: row.readKey ?? null, chars: row.charsSent ?? null, items: material.length } : {}),
        ...(row.outcome === 'refused' ? { reason: row.reason } : {}),
      });
    };
    const refuse = (reason: WorkRefusal, sourceId: string | null = null) =>
      record({ ...base, outcome: 'refused', reason, sourceId: base.kind === 'read_file' ? sourceId : null }, refusalLine(reason));

    if (existing && existing.outcome !== null) {
      // Refused when it was asked: its line is already decided.
      out.rows.push(existing);
      out.results.push({ callId: call.callId, text: refusalLine(existing.reason as WorkRefusal) });
      continue;
    }
    if (input.decide?.choice === 'without') {
      await refuse('person_refused');
      continue;
    }
    // 1. Well formed.
    if (!asked) {
      await refuse('not_understood');
      continue;
    }
    if (input.hold) {
      // "Ask every time": recorded as asked; the person chooses before anything of it is read.
      await record({ ...base }, null);
      out.waiting++;
      continue;
    }
    // 7 (counted for every request, served or refused): the requests of the turn.
    const overCount = input.requestsBefore + orderNo > input.limits.maxRequests;

    if (asked.tool === 'poii_read_chat') {
      // ADR-0024 §7: 2. the key, of a chat; 3. in scope in both versions, the person's own, not this one, and it still
      // exists; 4. not never send to AI (its kept flag, and every message it would send); 6. a turn to read from there;
      // 7. the limits: as many whole turns as fit.
      const target = await keyTarget(tx, scope.chatId, asked.chat);
      if (!target) {
        await refuse('out_of_scope');
        continue;
      }
      if (target.kind !== 'chat') {
        await refuse('not_understood');
        continue;
      }
      const earlier = await earlierChat(tx, ws, target.targetId);
      if (!earlier) {
        await refuse('gone');
        continue;
      }
      if (earlier.chatId === scope.chatId || earlier.createdByActorId !== ctx.actor.id
        || !chatInVersion(scope.turn, earlier.chatId) || !chatInVersion(scope.newest, earlier.chatId)) {
        await refuse('out_of_scope');
        continue;
      }
      if (!earlier.aiAllowed) {
        await refuse('never_send');
        continue;
      }
      const turns = earlier.turns.filter(u => u.turnNo >= asked.fromTurn);
      if (!turns.length) {
        await refuse('not_understood');
        continue;
      }
      const text = await revisionText(tx, earlier.chatId, readRevisionOf(turns));
      if (text === null) {
        await refuse('gone');
        continue;
      }
      if (await anyMessageNeverSend(tx, earlier, text, turns)) {
        await refuse('never_send');
        continue;
      }
      if (overCount) {
        await refuse('limit');
        continue;
      }
      const readKey = `R${readKeyNo}`;
      const build = async (n: number) => {
        const sent = turns.slice(0, n);
        const revisionId = readRevisionOf(sent);
        const revision = revisionId === readRevisionOf(turns) ? text : await revisionText(tx, earlier.chatId, revisionId);
        if (revision === null) return null;
        return chatReadResult({
          readId: id, readKey, chatKey: asked.chat, chatId: earlier.chatId, turns: sent, nextTurn: n < turns.length ? turns[n]!.turnNo : null,
          revisionId, revisionText: revision, origin: earlier.origin,
        });
      };
      // The most whole turns that fit the characters of a read and the next request's size and money.
      let n = turns.length;
      let result = await build(n);
      while (n > 0 && (!result || result.item.text.length > input.limits.maxReadChars || !fitsWith(result.text, index))) {
        n--;
        result = n > 0 ? await build(n) : null;
      }
      if (!result) {
        await refuse('limit');
        continue;
      }
      readKeyNo++;
      await record({
        ...base, outcome: n === turns.length ? 'whole' : 'part', readKey, targetChatId: earlier.chatId, fromTurnNo: turns[0]!.turnNo,
        toTurnNo: turns[n - 1]!.turnNo, charsSent: result.text.length, textSha256: sha256Hex(result.text),
      }, result.text, [result.item]);
      continue;
    }

    if (asked.tool === 'poii_read_file') {
      const file = await checkedFile(tx, scope, asked.file);
      if (file.refused === 'wrong_kind') {
        await refuse('not_understood');
        continue;
      }
      if (file.refused) {
        await refuse(file.refused, file.sourceId);
        continue;
      }
      if (!file.text.length) {
        await refuse('no_text', file.sourceId);
        continue;
      }
      if (asked.start >= file.text.length) {
        await refuse('not_understood', file.sourceId);
        continue;
      }
      if (overCount) {
        await refuse('limit', file.sourceId);
        continue;
      }
      const readKey = `R${readKeyNo}`;
      const noText = (await noTextLines(tx, [file.revisionId])).get(file.revisionId) ?? null;
      const build = (end: number) => fileReadResult({
        readId: id, readKey, kind: 'read_file', fileKey: asked.file, sourceId: file.sourceId, revisionId: file.revisionId, start: asked.start, end,
        revisionText: file.text, origin: file.origin, parts: file.parts, noText,
      });
      // The longest part, cut at a paragraph, that fits every limit: characters per read, then the next request's size and money.
      const most = Math.min(input.limits.maxReadChars, file.text.length - asked.start);
      const at = (room: number) => cutAtParagraph(file.text, asked.start, room);
      const ok = (room: number) => {
        const end = at(room);
        return end !== null && fitsWith(build(end).text, index);
      };
      let end: number | null = null;
      if (ok(most)) {
        end = at(most);
      } else {
        let lo = 0;
        let hi = most;
        while (lo < hi) {
          const mid = Math.ceil((lo + hi) / 2);
          if (ok(mid)) lo = mid;
          else hi = mid - 1;
        }
        end = lo > 0 ? at(lo) : null;
      }
      if (end === null) {
        await refuse('limit', file.sourceId);
        continue;
      }
      const result = build(end);
      readKeyNo++;
      await record({
        ...base, outcome: asked.start === 0 && end === file.text.length ? 'whole' : 'part', readKey, sourceId: file.sourceId, revisionId: file.revisionId,
        startChar: asked.start, endChar: end, totalChars: file.text.length, charsSent: result.text.length, textSha256: sha256Hex(result.text),
      }, result.text, [result.item]);
      continue;
    }

    if (asked.tool === 'poii_search') {
      let member = scopeMember(scope);
      if (asked.file) {
        const file = await checkedFile(tx, scope, asked.file);
        if (file.refused === 'wrong_kind') {
          await refuse('not_understood');
          continue;
        }
        if (file.refused) {
          await refuse(file.refused);
          continue;
        }
        const inScope = member;
        member = column => sql`(${column} = ${file.sourceId}::uuid AND ${inScope(column)})`;
      }
      if (overCount) {
        await refuse('limit');
        continue;
      }
      // The model's own words (ADR-0024 §2): searched inside POII, inside the scope, never-send left out in SQL.
      const words = await searchWords(tx, asked.words, null);
      const found = await retrieve(tx, { workspaceId: ws, words, scope: { kind: 'sources', member } });
      out.neverSendLeftOut += found.neverSendLeftOut;
      const items = found.items.slice(0, SEARCH_ITEMS);
      const fileKeys = await issueKeys(tx, scope.chatId, ws, items.flatMap(i => (i.kind === 'passage' ? [{ kind: 'file' as const, targetId: i.sourceId }] : [])));
      const built = builtItems(items, itemNo, fileKeys);
      let kept = built.length;
      const textOf = (n: number) => wrapSearch(built.slice(0, n));
      while (kept > 0 && !fitsWith(textOf(kept), index)) kept--;
      if (kept === 0 && built.length > 0) {
        await refuse('limit');
        continue;
      }
      if (!fitsWith(textOf(0), index)) {
        await refuse('limit');
        continue;
      }
      const sent = built.slice(0, kept);
      itemNo += sent.length;
      const text = textOf(kept);
      await record({ ...base, outcome: kept === built.length ? 'whole' : 'part', charsSent: text.length, textSha256: sha256Hex(text) }, text,
        sent.map(b => b.item), sent.map(b => ({
          ...b.ref, id: newId(), chatTurnId: input.turnId, previewId: id, chatReadId: id,
        })));
      continue;
    }

    // poii_list
    let container: { kind: 'folder' | 'project'; id: string; projectId: string | null } | null = null;
    if (asked.folder) {
      const target = await keyTarget(tx, scope.chatId, asked.folder);
      if (!target) {
        await refuse('out_of_scope');
        continue;
      }
      if (target.kind !== 'folder' && target.kind !== 'project') {
        await refuse('not_understood');
        continue;
      }
      if (target.kind === 'folder') {
        const row = (await tx.select({ id: folder.id, projectId: folder.projectId }).from(folder)
          .where(and(eq(folder.id, target.targetId), eq(folder.workspaceId, ws))))[0];
        if (!row) {
          await refuse('gone');
          continue;
        }
        container = { kind: 'folder', id: row.id, projectId: row.projectId };
      } else {
        const row = (await tx.select({ id: project.id }).from(project).where(and(eq(project.id, target.targetId), eq(project.workspaceId, ws))))[0];
        if (!row) {
          await refuse('gone');
          continue;
        }
        container = { kind: 'project', id: row.id, projectId: row.id };
      }
      if (!(await containerInVersion(tx, scope.turn, ws, container)) || !(await containerInVersion(tx, scope.newest, ws, container))) {
        await refuse('out_of_scope');
        continue;
      }
    }
    if (overCount) {
      await refuse('limit');
      continue;
    }
    const page = await listPage(tx, scope, container, asked.page, withheld, ctx.actor.id);
    const keys = await issueKeys(tx, scope.chatId, ws, page.rows.map(r => ({ kind: r.kind, targetId: r.id })));
    const rows = page.rows.map((r, i) => ({ ...r, key: keys[i]! }));
    const inner = listText({
      folderKey: asked.folder, page: asked.page, pages: page.pages,
      rows: rows.map(r => listRowText({ key: r.key, title: r.title, kind: r.kind, chars: r.chars, date: r.date, turns: r.turns })),
    });
    const text = wrapList(readMarkerHex(id), inner);
    if (!fitsWith(text, index)) {
      await refuse('limit');
      continue;
    }
    await record({ ...base, outcome: 'whole', listText: inner, charsSent: text.length, textSha256: sha256Hex(text) }, text, [],
      // The files and earlier chats a page names: their titles were sent, so their flags reach the answer (ADR-0024 §5).
      rows.filter(r => r.kind === 'file' || r.kind === 'chat').map(r => ({
        id: newId(), chatTurnId: input.turnId, previewId: id, chatReadId: id, itemKey: r.key, itemKind: 'listed', label: 'source', sourceId: r.id,
        textSha256: sha256Hex(listRowText({ key: r.key, title: r.title, kind: r.kind, chars: r.chars, date: r.date, turns: r.turns })),
      })));
  }
  return out;
}

interface BuiltItem {
  key: string;
  item: AiAskSentItem;
  ref: Omit<typeof chatMaterial.$inferInsert, 'id' | 'chatTurnId' | 'previewId' | 'chatReadId'>;
  fileKey: string | null;
}

/** Each found item as a request sends it (the first mode's texts, without titles), keyed `M…` from `firstNo` on. */
function builtItems(items: FoundItem[], firstNo: number, passageFileKeys: string[]): BuiltItem[] {
  let passage = 0;
  return items.map((found, i) => {
    const key = `M${firstNo + i}`;
    const ref = newItemRef(found);
    if (found.kind === 'record') {
      const text = recordRequestText({
        label: found.label, kind: found.recordKind, title: found.title, body: found.body, statedRole: found.statedRole, recordedAt: found.recordedAt,
        confirmedAt: found.confirmedAt,
      });
      return {
        key, fileKey: null,
        item: { key, kind: 'record', label: found.label, text, record: { recordId: found.recordId, versionNo: found.versionNo, kind: found.recordKind, title: found.title, body: found.body }, passage: null },
        ref: { itemKey: key, itemKind: 'record', label: found.label, recordId: found.recordId, recordVersionNo: found.versionNo, textSha256: ref.textSha256 },
      };
    }
    const fileKey = passageFileKeys[passage++] ?? null;
    const { text, readerStart } = passageRequestText(found.sourceKind, found.readerText);
    return {
      key, fileKey,
      item: {
        key, kind: 'passage', label: 'source', text, record: null,
        passage: { sourceId: found.sourceId, revisionId: found.revisionId, startChar: found.startChar, endChar: found.endChar, readerStart, segments: found.segments, revisionText: '' },
      },
      ref: {
        itemKey: key, itemKind: 'passage', label: 'source', sourceId: found.sourceId, revisionId: found.revisionId, startChar: found.startChar,
        endChar: found.endChar, textSha256: ref.textSha256,
      },
    };
  });
}

const wrapSearch = (items: BuiltItem[]): string => searchResultText(items.map(b => ({ fileKey: b.fileKey, wrapped: wrapItem(b.key, b.item.text) })));

/** The revision texts of the passages found, for the citation check (ADR-0020 §4 maps quotes back to the revision). */
export async function withRevisionTexts(exec: Exec, items: AiAskSentItem[]): Promise<AiAskSentItem[]> {
  const ids = [...new Set(items.flatMap(i => (i.passage && !i.passage.revisionText ? [i.passage.revisionId] : [])))];
  if (!ids.length) return items;
  const rows = await exec.select({ id: sourceRevision.id, text: sourceRevision.contentText }).from(sourceRevision).where(inArray(sourceRevision.id, ids));
  const textOf = new Map(rows.map(r => [r.id, r.text]));
  return items.map(i => (i.passage && !i.passage.revisionText ? { ...i, passage: { ...i.passage, revisionText: textOf.get(i.passage.revisionId) ?? '' } } : i));
}

// ----- a list page ----------------------------------------------------------------------------------------------------

interface ListRow {
  kind: 'file' | 'folder' | 'project' | 'chat';
  id: string;
  title: string;
  chars: number | null;
  date: Date;
  /** An earlier chat: the number of its newest turn that can be read. */
  turns?: number;
}

/**
 * One page of what a scope holds at the top, or in a folder or project: folders and projects first, then files, each by
 * title (case ignored) and id; at the top, then the person's earlier chats the scope allows (ADR-0024 §7). Never a
 * never-send source or chat, a withheld folder or project name, another person's chat, or anything outside the scope. A
 * folder's row gives no count.
 */
async function listPage(
  exec: Exec, scope: WorkScope, container: { kind: 'folder' | 'project'; id: string } | null, page: number,
  withheld: { projects: Set<string>; folders: Set<string> }, personId: string,
): Promise<{ rows: ListRow[]; pages: number }> {
  const ws = scope.workspaceId;
  const member = scopeMember(scope);
  const files = scope.turn.scope.files;
  const containers: Array<{ kind: 'folder' | 'project'; id: string; title: string; date: Date; projectId: string }> = [];
  let fileQuery: SQL;
  const attached = sql`SELECT a.source_id FROM chat_attachment a WHERE a.chat_id = ${scope.chatId}::uuid`;
  if (container?.kind === 'folder') {
    const subs = await exec.select({ id: folder.id, name: folder.name, createdAt: folder.createdAt, projectId: folder.projectId }).from(folder)
      .where(and(eq(folder.parentFolderId, container.id), eq(folder.workspaceId, ws)));
    containers.push(...subs.map(f => ({ kind: 'folder' as const, id: f.id, title: f.name, date: f.createdAt, projectId: f.projectId })));
    fileQuery = sql`SELECT fs.source_id FROM folder_source fs WHERE fs.folder_id = ${container.id}::uuid`;
  } else if (container?.kind === 'project' || (!container && files.kind === 'project')) {
    const projectId = container?.id ?? (files.kind === 'project' ? files.projectId : '');
    const tops = await exec.select({ id: folder.id, name: folder.name, createdAt: folder.createdAt, projectId: folder.projectId }).from(folder)
      .where(and(eq(folder.projectId, projectId), sql`${folder.parentFolderId} IS NULL`, eq(folder.workspaceId, ws)));
    containers.push(...tops.map(f => ({ kind: 'folder' as const, id: f.id, title: f.name, date: f.createdAt, projectId: f.projectId })));
    fileQuery = sql`SELECT sp.source_id FROM source_project sp WHERE sp.project_id = ${projectId}::uuid AND NOT EXISTS (
      SELECT 1 FROM folder_source fs JOIN folder f ON f.id = fs.folder_id WHERE fs.source_id = sp.source_id AND f.project_id = ${projectId}::uuid)`;
    if (!container) fileQuery = sql`${fileQuery} UNION ${attached}`;
  } else if (!container && files.kind === 'folder') {
    const subs = await exec.select({ id: folder.id, name: folder.name, createdAt: folder.createdAt, projectId: folder.projectId }).from(folder)
      .where(and(eq(folder.parentFolderId, files.folderId), eq(folder.workspaceId, ws)));
    containers.push(...subs.map(f => ({ kind: 'folder' as const, id: f.id, title: f.name, date: f.createdAt, projectId: f.projectId })));
    fileQuery = sql`SELECT fs.source_id FROM folder_source fs WHERE fs.folder_id = ${files.folderId}::uuid UNION ${attached}`;
  } else if (!container && files.kind === 'workspace') {
    const projects = await exec.select({ id: project.id, name: project.name, createdAt: project.createdAt }).from(project).where(eq(project.workspaceId, ws));
    containers.push(...projects.map(p => ({ kind: 'project' as const, id: p.id, title: p.name, date: p.createdAt, projectId: p.id })));
    // The files in no project and no folder, and the attachments.
    fileQuery = sql`SELECT s.id FROM source s WHERE s.workspace_id = ${ws}::uuid
      AND NOT EXISTS (SELECT 1 FROM source_project sp WHERE sp.source_id = s.id)
      AND NOT EXISTS (SELECT 1 FROM folder_source fs WHERE fs.source_id = s.id)
      UNION ${attached}`;
  } else {
    // A named scope: the files named and the attachments.
    fileQuery = sql`SELECT i.target_id FROM chat_scope_item i WHERE i.chat_scope_id = ${scope.turn.rowId}::uuid AND i.kind = 'source' UNION ${attached}`;
  }
  const allowedContainers = [];
  for (const c of containers) {
    if (c.kind === 'project' ? withheld.projects.has(c.id) : withheld.folders.has(c.id)) continue;
    const target = { kind: c.kind, id: c.id, projectId: c.projectId };
    if (!(await containerInVersion(exec, scope.turn, ws, target)) || !(await containerInVersion(exec, scope.newest, ws, target))) continue;
    allowedContainers.push(c);
  }
  const fileRows = (await exec.execute<{ id: string; title: string; created_at: Date | string }>(sql`
    SELECT s.id, s.title, s.created_at FROM source s
    WHERE s.workspace_id = ${ws}::uuid AND s.kind <> 'chat' AND s.ai_allowed AND s.id IN (${fileQuery}) AND ${member(sql`s.id`)}`)).rows;
  const byTitle = (a: { title: string; id: string }, b: { title: string; id: string }) =>
    a.title.toLowerCase().localeCompare(b.title.toLowerCase()) || a.id.localeCompare(b.id);
  const chats = container ? [] : await listableChats(exec, { workspaceId: ws, selfChatId: scope.chatId, personId, only: chatsInScope(scope) });
  const all: ListRow[] = [
    ...allowedContainers.sort(byTitle).map(c => ({ kind: c.kind, id: c.id, title: c.title, chars: null, date: c.date })),
    ...fileRows.map(f => ({ id: f.id, title: f.title, date: new Date(f.created_at) })).sort(byTitle)
      .map(f => ({ kind: 'file' as const, id: f.id, title: f.title, chars: 0, date: f.date })),
    ...chats.map(ch => ({ id: ch.id, title: ch.title, date: ch.createdAt, turns: ch.turns })).sort(byTitle)
      .map(ch => ({ kind: 'chat' as const, id: ch.id, title: ch.title, chars: null, date: ch.date, turns: ch.turns })),
  ];
  const pages = Math.max(1, Math.ceil(all.length / LIST_PAGE_ROWS));
  const rows = all.slice((page - 1) * LIST_PAGE_ROWS, page * LIST_PAGE_ROWS);
  const fileIds = rows.filter(r => r.kind === 'file').map(r => r.id);
  if (fileIds.length) {
    // Characters as a reader's position counts them (UTF-16, as every read's `start`).
    const lengths = (await exec.execute<{ id: string; chars: number }>(sql`
      SELECT n.source_id AS id,
        char_length(r.content_text) + coalesce(array_length(regexp_split_to_array(r.content_text, '[\\U00010000-\\U0010FFFF]'), 1) - 1, 0) AS chars
      FROM (SELECT DISTINCT ON (source_id) source_id, id FROM source_revision
        WHERE source_id IN (${sql.join(fileIds.map(i => sql`${i}::uuid`), sql`, `)}) ORDER BY source_id, revision_no DESC) n
      JOIN source_revision r ON r.id = n.id`)).rows;
    const lengthOf = new Map(lengths.map(l => [l.id, Number(l.chars)]));
    for (const r of rows) if (r.kind === 'file') r.chars = lengthOf.get(r.id) ?? 0;
  }
  return { rows, pages };
}

/** This attempt's reads of a turn so far (attachments, and every round from `firstRoundNo` on), in order. */
export async function turnReads(exec: Exec, turnId: string, firstRoundNo: number, attachmentReadIds: string[]): Promise<ChatReadRow[]> {
  const rows = await exec.select().from(chatRead).where(eq(chatRead.chatTurnId, turnId)).orderBy(asc(chatRead.roundNo), asc(chatRead.orderNo));
  const attached = new Set(attachmentReadIds);
  return rows.filter(r => (r.roundNo === 0 && attached.has(r.id)) || r.roundNo >= firstRoundNo);
}

/** Adds a round's never-send matches to the turn's count (the person sees a count, never a title). */
export async function countNeverSend(exec: Exec, turnId: string, n: number): Promise<void> {
  if (n > 0) await exec.update(chatTurn).set({ neverSendLeftOut: sql`${chatTurn.neverSendLeftOut} + ${n}` }).where(eq(chatTurn.id, turnId));
}
