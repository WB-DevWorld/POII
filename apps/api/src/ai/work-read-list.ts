// ADR-0024 §11 (§15 PR 6), the list of reads of a turn of "Work with a model", for the person: in "What was sent", in
// the turn's view and in the round check of "Ask every time". Information policy. Reads only.
//
// Each read, in order: the round and its place; what was asked (the kind, and the target as a key POII issued in this
// chat with what it names now); the outcome (sent whole, in part with which characters of how many, or not sent and
// why; nothing yet while the person has not chosen; for an earlier chat, which of its turns); the size of the text as
// sent and the first 12 characters of its sha256; and the round whose request carried it. Never the text of a read, never
// a never-send title (a file or chat marked never send to AI, a chat whose title is cut from a first message that matches
// never-send material: disclosure-chat.ts chatsWithNeverSendTitle, a folder or project whose name is withheld:
// disclosure.ts withheldNames), and never what the model wrote as arguments (a key it made up, the words it searched
// for): only keys POII issued are named.
//
// ADR-0025 §3 (with the owner's decision of 2026-12-14 on files attached): a file read or attached whole or in part also
// names where in the file the characters sent lie (its pages, slides, a sheet's cells, paragraphs under a heading), from
// the revision's map, while its title may be shown.
import { CHAT_READ_MAX_PLACES, type ChatReadView, type ChatRoundView, type ChatTurnItemView, type ChatTurnWorkView, type Place } from '@poii/contracts';
import { and, eq, inArray } from 'drizzle-orm';
import { loadRevisionMaps, placesIn } from '../common/revision-maps.js';
import { iso } from '../common/util.js';
import {
  aiPreview, chatKey, chatMaterial, folder, project, source, type ChatReadRow, type ChatRoundRow, type ChatTurnRow,
} from '../db/schema/index.js';
import type { Exec } from '../db/types.js';
import type { MapPart } from '../domain/place.js';
import { resolveItems } from '../modules/chats/chat-views.js';
import { chatsWithNeverSendTitle } from './disclosure-chat.js';
import { withheldNames } from './disclosure.js';
import { microToUsd } from './pricing.js';
import { carriedBy, workAttempt } from './work-rounds.js';
import { workTaskInput } from './work-turn.js';

type Target = NonNullable<ChatReadView['target']>;

/** The key a read request named, as the model wrote it (an attachment names its file by the source). */
function askedKey(read: ChatReadRow): string | null {
  const args = read.arguments ?? {};
  const pick = (name: string) => (typeof args[name] === 'string' && args[name] ? args[name] as string : null);
  switch (read.kind) {
    case 'read_file':
    case 'search':
      return pick('file');
    case 'list':
      return pick('folder');
    case 'read_chat':
      return pick('chat');
    default:
      return null;
  }
}

/**
 * The places of the characters `start` to `end` of a file's revision: one for pages, slides or paragraphs, one per sheet
 * for a workbook (at most CHAT_READ_MAX_PLACES). Empty for text and for a span with no place.
 */
async function readPlaces(exec: Exec, revisionId: string, map: readonly MapPart[], start: number, end: number): Promise<Place[]> {
  const sheets = map.filter(p => p.kind === 'sheet' && p.endChar > p.startChar && p.startChar < end && p.endChar > start);
  const spans = sheets.length
    ? sheets.slice(0, CHAT_READ_MAX_PLACES).map(p => ({ startChar: Math.max(start, p.startChar), endChar: Math.min(end, p.endChar) }))
    : [{ startChar: start, endChar: end }];
  return (await placesIn(exec, revisionId, map, spans)).filter((p): p is Place => !!p);
}

/** Each read as the person sees it in the list, in the order given. `rounds` are the rounds of the same sending. */
export async function readViews(
  exec: Exec, workspaceId: string, chatId: string, reads: ChatReadRow[], rounds: ReadonlyArray<Pick<ChatRoundRow, 'roundNo'>>, firstRoundNo: number,
): Promise<ChatReadView[]> {
  if (!reads.length) return [];
  const keys = await exec.select({ key: chatKey.key, kind: chatKey.kind, targetId: chatKey.targetId }).from(chatKey).where(eq(chatKey.chatId, chatId));
  const byKey = new Map(keys.map(k => [k.key, k]));
  const fileKeyOf = new Map(keys.filter(k => k.kind === 'file').map(k => [k.targetId, k.key]));
  const asked = reads.map(r => {
    if (r.kind === 'attachment') {
      const key = r.sourceId ? fileKeyOf.get(r.sourceId) : undefined;
      return key ? byKey.get(key)! : null;
    }
    const key = askedKey(r);
    return key ? byKey.get(key) ?? null : null;
  });
  const ids = (kinds: string[]) => [...new Set(asked.flatMap(a => (a && kinds.includes(a.kind) ? [a.targetId] : [])))];
  const sourceIds = ids(['file', 'chat']);
  const folderIds = ids(['folder']);
  const projectIds = ids(['project']);
  const sources = sourceIds.length
    ? await exec.select({ id: source.id, title: source.title, kind: source.kind, aiAllowed: source.aiAllowed }).from(source)
      .where(and(inArray(source.id, sourceIds), eq(source.workspaceId, workspaceId)))
    : [];
  const folders = folderIds.length
    ? await exec.select({ id: folder.id, name: folder.name }).from(folder).where(and(inArray(folder.id, folderIds), eq(folder.workspaceId, workspaceId)))
    : [];
  const projects = projectIds.length
    ? await exec.select({ id: project.id, name: project.name }).from(project).where(and(inArray(project.id, projectIds), eq(project.workspaceId, workspaceId)))
    : [];
  const withheld = folderIds.length || projectIds.length ? await withheldNames(exec, workspaceId) : null;
  const chatTitles = await chatsWithNeverSendTitle(exec, workspaceId, sources.filter(x => x.kind === 'chat' && x.aiAllowed).map(x => x.id));

  const targetOf = (a: (typeof asked)[number]): Target | null => {
    if (!a) return null;
    const kind = a.kind as Target['kind'];
    if (kind === 'file' || kind === 'chat') {
      const s = sources.find(x => x.id === a.targetId);
      const available = !!s && (kind === 'chat') === (s.kind === 'chat');
      return { kind, key: a.key, title: available && s!.aiAllowed && !chatTitles.has(s!.id) ? s!.title : null, available };
    }
    if (kind === 'folder') {
      const f = folders.find(x => x.id === a.targetId);
      return { kind, key: a.key, title: f && !withheld?.folders.has(f.id) ? f.name : null, available: !!f };
    }
    const p = projects.find(x => x.id === a.targetId);
    return { kind, key: a.key, title: p && !withheld?.projects.has(p.id) ? p.name : null, available: !!p };
  };

  // Where in each file the characters sent lie, for a file whose title is shown.
  const placed = reads.map((r, i) => {
    const t = targetOf(asked[i]!);
    return (r.kind === 'attachment' || r.kind === 'read_file') && (r.outcome === 'whole' || r.outcome === 'part') && t?.kind === 'file' && t.title !== null
      && r.revisionId && r.startChar !== null && r.endChar !== null && r.endChar > r.startChar ? r : null;
  });
  const maps = await loadRevisionMaps(exec, placed.flatMap(r => (r?.revisionId ? [r.revisionId] : [])));
  const places = await Promise.all(placed.map(r => {
    const map = r?.revisionId ? maps.get(r.revisionId) : undefined;
    return r && map ? readPlaces(exec, r.revisionId!, map, r.startChar!, r.endChar!) : Promise.resolve(null);
  }));

  return reads.map((r, i) => ({
    roundNo: r.roundNo,
    orderNo: r.orderNo,
    kind: r.kind as ChatReadView['kind'],
    target: targetOf(asked[i]!),
    outcome: r.outcome as ChatReadView['outcome'],
    reason: r.reason as ChatReadView['reason'],
    readKey: r.readKey,
    startChar: r.startChar,
    endChar: r.endChar,
    totalChars: r.totalChars,
    fromTurnNo: r.kind === 'read_chat' && (r.outcome === 'whole' || r.outcome === 'part') ? r.fromTurnNo : null,
    toTurnNo: r.kind === 'read_chat' && (r.outcome === 'whole' || r.outcome === 'part') ? r.toTurnNo : null,
    chars: r.charsSent,
    textSha256Prefix: r.textSha256 ? r.textSha256.slice(0, 12) : null,
    sentInRound: carriedBy(r, rounds, firstRoundNo),
    ...(places[i]?.length ? { places: places[i]! } : {}),
  }));
}

/** Each round's figures (ADR-0024 §11: the request's sha256, tokens, the cost and its basis). */
export function roundViews(rounds: ChatRoundRow[]): ChatRoundView[] {
  return rounds.map(r => ({
    roundNo: r.roundNo,
    requestSha256: r.requestSha256,
    sentAt: iso(r.sentAt),
    endedAs: r.endedAs as ChatRoundView['endedAs'],
    endedAt: r.endedAt ? iso(r.endedAt) : null,
    replySha256: r.replySha256,
    inputTokens: r.inputTokens,
    cacheReadTokens: r.cacheReadTokens,
    cacheWriteTokens: r.cacheWriteTokens,
    outputTokens: r.outputTokens,
    costUsd: r.costMicroUsd === null ? null : microToUsd(r.costMicroUsd),
    basis: r.costBasis as ChatRoundView['basis'],
    boundUsd: microToUsd(r.boundMicroUsd),
  }));
}

/**
 * What a turn's requests sent, as items a reader opens: each file read or attached (`R…`, the characters sent) and each
 * search item (`M…`), in the order read, of reads a sent request carried. Lists are not items: nothing cites a title.
 */
async function sentItems(exec: Exec, reads: ChatReadRow[], rounds: ChatRoundRow[], firstRoundNo: number): Promise<ChatTurnItemView[]> {
  const sent = reads.filter(r => (r.outcome === 'whole' || r.outcome === 'part') && carriedBy(r, rounds, firstRoundNo) !== null);
  if (!sent.length) return [];
  const searches = sent.filter(r => r.kind === 'search').map(r => r.id);
  const material = searches.length ? await exec.select().from(chatMaterial).where(inArray(chatMaterial.chatReadId, searches)) : [];
  const files = sent.filter(r => (r.kind === 'attachment' || r.kind === 'read_file') && r.readKey && r.sourceId && r.revisionId);
  const rows = [
    ...material.filter(m => m.itemKind !== 'listed'),
    ...files.map(r => ({
      id: r.id, itemKey: r.readKey!, itemKind: 'passage', label: 'source', recordId: null, recordVersionNo: null, sourceId: r.sourceId,
      revisionId: r.revisionId, startChar: r.startChar, endChar: r.endChar,
    })),
  ];
  const resolved = await resolveItems(exec, rows);
  const keyNo = (key: string) => Number(key.slice(1));
  return sent.flatMap(r => {
    if (r.kind === 'search') {
      return material.filter(m => m.chatReadId === r.id && m.itemKind !== 'listed').sort((a, b) => keyNo(a.itemKey) - keyNo(b.itemKey))
        .map(m => resolved.get(m.id)!);
    }
    const item = resolved.get(r.id);
    return item ? [item] : [];
  });
}

/**
 * The rounds, the reads and the items of each turn of "Work with a model" in `turns` sent with AI (its newest sending, by
 * `chat_turn.preview_id`), by turn id. Turns of the first mode, and turns not sent with AI, are not listed.
 */
export async function turnWorkViews(
  exec: Exec, workspaceId: string, chatId: string, turns: ChatTurnRow[],
): Promise<Map<string, { view: ChatTurnWorkView; items: ChatTurnItemView[] }>> {
  const out = new Map<string, { view: ChatTurnWorkView; items: ChatTurnItemView[] }>();
  const previewIds = [...new Set(turns.flatMap(t => (t.previewId && t.state !== 'unsent' ? [t.previewId] : [])))];
  if (!previewIds.length) return out;
  const previews = await exec.select({ id: aiPreview.id, chatTurnId: aiPreview.chatTurnId, task: aiPreview.task, taskInput: aiPreview.taskInput })
    .from(aiPreview).where(and(inArray(aiPreview.id, previewIds), eq(aiPreview.workspaceId, workspaceId)));
  for (const turn of turns) {
    const p = previews.find(x => x.id === turn.previewId && x.chatTurnId === turn.id);
    const input = p && p.task === 'work' ? workTaskInput(p.taskInput) : null;
    if (!p || !input) continue;
    const attempt = await workAttempt(exec, p, input);
    out.set(turn.id, {
      view: {
        rounds: roundViews(attempt.rounds),
        reads: await readViews(exec, workspaceId, chatId, attempt.reads, attempt.rounds, input.firstRoundNo),
        // The limit this sending runs under, as its preview recorded it (a later change of the setting does not change it).
        maxRounds: input.limits.maxRounds,
      },
      items: await sentItems(exec, attempt.reads, attempt.rounds, input.firstRoundNo),
    });
  }
  return out;
}
