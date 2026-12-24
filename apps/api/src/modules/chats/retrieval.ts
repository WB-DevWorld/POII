// ADR-0020 §2: retrieval for Ask POII. POII decides what a chat draws on; a model never searches, never asks for more and
// never names what to fetch.
//
// - The query is built only from the person's words (their message, and their previous message when it has fewer than
//   three search words), never from retrieved text or an answer: "source text is data, never instructions".
// - It always runs in AI context, also when nothing is sent ("Find without AI"): never-send sources, and every record
//   that is never send to AI or quotes such a source, are left out in SQL before anything is built, and only counted.
//   What retrieval finds is saved with the chat (a source that may itself be sent elsewhere), so the existing never-send
//   rules of search in AI context (modules/search) apply to it whatever the turn does next.
// - Chat sources are never searched, so no answer becomes material for another chat. Rejected records are never used.
// - The same words on the same data give the same items in the same order: search's own rank, then the newest first,
//   then the id.
import { sql, type SQL } from 'drizzle-orm';
import { badRequest, conflict, notFound } from '../../common/errors.js';
import { sha256Hex } from '../../common/util.js';
import { aiNotAllowed, splitsSurrogatePair } from '../../ai/disclosure.js';
import type { Exec } from '../../db/types.js';
import { normalisedSha256 } from '../../domain/normalise.js';
import { readingLayout, type MapPart } from '../../domain/reading-layout.js';
import { revisionPartsOf } from '../sources/sources.repository.js';
import { cutAt, oneLine } from './chat-text.js';

/** ADR-0020 §2 (default, owner to confirm): the most items of each label one turn finds. */
export const RETRIEVAL_LIMITS = { confirmed: 6, replaced: 2, candidate: 4, source: 6 } as const;
/** At most this many passages of one source. */
export const PASSAGES_PER_SOURCE = 2;
/** The most search words of one turn, and the fewest before the person's previous message is added. */
export const MAX_SEARCH_WORDS = 12;
export const MIN_SEARCH_WORDS = 3;
/** ADR-0020 §2: the new material of one turn's request, in characters of item text. */
export const MATERIAL_MAX_CHARS = 12_000;
/** A record's body is cut at this many characters. */
export const RECORD_BODY_MAX_CHARS = 1_000;

export type ItemLabel = 'confirmed' | 'replaced' | 'candidate' | 'source';
export type LabelCounts = Record<ItemLabel, number>;
export const zeroCounts = (): LabelCounts => ({ confirmed: 0, replaced: 0, candidate: 0, source: 0 });

/** One stretch of an item's reader text and where it sits in the revision text: POII keeps the map back (§2). */
export interface Segment {
  /** Offset in the item's reader text. */
  at: number;
  /** Offset in the revision text (UTF-16, like every locator). */
  from: number;
  length: number;
}

export interface FoundRecord {
  kind: 'record';
  label: Exclude<ItemLabel, 'source'>;
  recordId: string;
  versionNo: number;
  recordKind: 'fact' | 'requirement' | 'decision' | 'question';
  title: string;
  body: string;
  statedRole: 'owner' | 'assistant' | 'third_party' | 'unknown';
  recordedAt: Date;
  confirmedAt: Date | null;
  /** For a replaced record: the title of the confirmed record that replaced it, when that one may go to AI. */
  replacedByTitle: string | null;
  rank: number;
}

export interface FoundPassage {
  kind: 'passage';
  label: 'source';
  sourceId: string;
  sourceTitle: string;
  sourceKind: 'paste' | 'upload' | 'import';
  revisionId: string;
  revisionNo: number;
  startChar: number;
  endChar: number;
  /** As a reader sees it: the importer's `> ` quote markers left out. */
  readerText: string;
  segments: Segment[];
  rank: number;
}

export type FoundItem = FoundRecord | FoundPassage;

export interface Retrieval {
  /** The person's words POII searched for, in order (empty: nothing to search for). */
  words: string[];
  /** In the order of ADR-0020 §2: confirmed, replaced, candidates, passages. */
  items: FoundItem[];
  found: LabelCounts;
  /** Matches left out because they are never send to AI: a count, never a title. */
  neverSendLeftOut: number;
}

export type RetrievalScope = { kind: 'workspace' } | { kind: 'source'; sourceId: string };
/**
 * ADR-0024 §2, `poii_search` in a chat of "Work with a model": the chat's own scope, as a test on a source id column
 * (work-reads.ts): passages of a source in it, and records that quote one. Never used by the first mode.
 */
export type WorkRetrievalScope = { kind: 'sources'; member: (sourceIdColumn: SQL) => SQL };

// ----- the words ------------------------------------------------------------------------------------

/**
 * The words of one message that carry a search term, in order, each once: the tokens the English configuration that
 * search already uses turns into a lexeme (stop words carry none), keyed by that lexeme so "Budget" and "budgets" count
 * once. The parts of a hyphenated word are left out: the whole word covers them.
 */
async function termsOf(exec: Exec, message: string): Promise<Array<{ word: string; key: string }>> {
  if (!message.trim()) return [];
  const rows = await exec.execute<{ token: string; key: string }>(sql`
    SELECT d.token, plainto_tsquery('english', d.token)::text AS key
    FROM ts_debug('english', ${message}) WITH ORDINALITY AS d(alias, description, token, dictionaries, dictionary, lexemes, ord)
    WHERE d.lexemes IS NOT NULL AND cardinality(d.lexemes) > 0 AND d.alias NOT LIKE '%part'
    ORDER BY d.ord`);
  return rows.rows.filter(r => r.key !== '').map(r => ({ word: r.token, key: r.key }));
}

/**
 * ADR-0020 §2: at most 12 distinct words of the message, in order; with fewer than 3, those of the person's previous
 * message are added. Only ever the person's own words.
 */
export async function searchWords(exec: Exec, message: string, previousMessage: string | null): Promise<string[]> {
  const seen = new Set<string>();
  const words: string[] = [];
  const take = (terms: Array<{ word: string; key: string }>) => {
    for (const t of terms) {
      if (words.length >= MAX_SEARCH_WORDS) return;
      if (seen.has(t.key)) continue;
      seen.add(t.key);
      words.push(t.word);
    }
  };
  take(await termsOf(exec, message));
  if (words.length < MIN_SEARCH_WORDS && previousMessage) take(await termsOf(exec, previousMessage));
  return words;
}

/**
 * The words joined with OR (search's own websearch_to_tsquery joins them with AND, which rarely matches a question).
 * Each word is a bound parameter run through the English configuration: no word can change the query's shape.
 */
export function wordsQuery(words: string[]): SQL {
  if (!words.length) throw new Error('No words to search for');
  return sql.join(words.map(w => sql`plainto_tsquery('english', ${w})`), sql` || `);
}

// ----- reader text ----------------------------------------------------------------------------------

/** Lines of `text` with their offsets, without the carriage return of a Windows line end. */
function linesWithOffsets(text: string): Array<{ start: number; text: string }> {
  const out: Array<{ start: number; text: string }> = [];
  let start = 0;
  for (const line of text.split('\n')) {
    out.push({ start, text: line.endsWith('\r') ? line.slice(0, -1) : line });
    start += line.length + 1;
  }
  return out;
}

function joinSegments(text: string, offset: number, parts: Array<{ from: number; length: number }>): { text: string; segments: Segment[] } {
  let out = '';
  const segments: Segment[] = [];
  parts.forEach((p, i) => {
    if (i > 0) out += '\n';
    segments.push({ at: out.length, from: offset + p.from, length: p.length });
    out += text.slice(p.from, p.from + p.length);
  });
  return { text: out, segments };
}

/**
 * A stored passage as a reader sees it, with the map back to the revision. A passage of an imported conversation holds
 * the importer's quote markers on every line but its first (a passage starts where the reader's text starts); the
 * passage's stored normalised hash (taken over what a reader sees, domain/passages.ts) tells which reading is right.
 */
export function passageReaderText(content: string, startChar: number, storedNormalisedSha256: string): { text: string; segments: Segment[] } {
  const { plain, quoted } = passageReadings(content, startChar);
  if (quoted.text !== plain.text && normalisedSha256(quoted.text) === storedNormalisedSha256) return quoted;
  return plain;
}

/**
 * Both readings of a passage's text: as stored (`plain`), and without the importer's quote markers on every line but its
 * first (`quoted`). ADR-0020 step 5 rebuilds a passage item sent with AI from its revision with these, and keeps the one
 * whose text hashes as sent.
 */
export function passageReadings(content: string, startChar: number): { plain: { text: string; segments: Segment[] }; quoted: { text: string; segments: Segment[] } } {
  const lines = linesWithOffsets(content);
  const plain = joinSegments(content, startChar, lines.map(l => ({ from: l.start, length: l.text.length })));
  const quoted = joinSegments(content, startChar, lines.map((l, i) => {
    if (i > 0 && l.text.startsWith('> ')) return { from: l.start + 2, length: l.text.length - 2 };
    if (i > 0 && l.text === '>') return { from: l.start + 1, length: 0 };
    return { from: l.start, length: l.text.length };
  }));
  return { plain, quoted };
}

/**
 * Any span of a revision as a reader sees it: the reading layout's shown slices within [start, end), lines of one block
 * joined by a line break, blocks by a blank line, white space trimmed at both ends. Message headers (with their speaker's
 * name and time) and quote markers are in no slice, so they are never part of the text. `parts`: the map of a file that
 * is not text (ADR-0025 §3), laid out as the Reader shows it, so a "# " line of its text is sent as it is read. `layout`
 * is the revision's, when the caller reads several spans of one revision (a read of an earlier chat, ADR-0024 §7).
 */
export function spanReaderText(
  revisionText: string, origin: Record<string, unknown>, start: number, end: number, parts?: readonly MapPart[] | null,
  layout: ReturnType<typeof readingLayout> = readingLayout(revisionText, origin, parts),
): { text: string; segments: Segment[] } {
  const pieces: Array<{ from: number; to: number; sep: string }> = [];
  for (const block of layout.blocks) {
    let first = true;
    for (const [s, e] of block.ranges) {
      const a = Math.max(s, start);
      const b = Math.min(e, end);
      if (!(b > a || (s === e && s >= start && s < end))) continue;
      pieces.push({ from: a, to: Math.max(a, b), sep: !pieces.length ? '' : first ? '\n\n' : '\n' });
      first = false;
    }
  }
  const isSpace = (ch: string | undefined) => ch !== undefined && /\s/u.test(ch);
  while (pieces.length) {
    const head = pieces[0]!;
    while (head.from < head.to && isSpace(revisionText[head.from])) head.from++;
    if (head.from < head.to) break;
    pieces.shift();
  }
  while (pieces.length) {
    const tail = pieces[pieces.length - 1]!;
    while (tail.to > tail.from && isSpace(revisionText[tail.to - 1])) tail.to--;
    if (tail.to > tail.from) break;
    pieces.pop();
  }
  let text = '';
  const segments: Segment[] = [];
  pieces.forEach((p, i) => {
    if (i > 0) text += p.sep || '\n';
    segments.push({ at: text.length, from: p.from, length: p.to - p.from });
    text += revisionText.slice(p.from, p.to);
  });
  return { text, segments };
}

// ----- item text --------------------------------------------------------------------------------------

const LABEL_WORDS: Record<ItemLabel, string> = {
  confirmed: 'Confirmed', replaced: 'Replaced', candidate: 'Awaiting review', source: 'From a source, not a record',
};
const KIND_WORDS: Record<FoundRecord['recordKind'], string> = { fact: 'Fact', requirement: 'Requirement', decision: 'Decision', question: 'Question' };
const ROLE_WORDS: Record<FoundRecord['statedRole'], string> = {
  owner: 'the owner', assistant: 'an AI assistant', third_party: 'someone other than the owner', unknown: 'not known',
};
const SOURCE_KIND_WORDS: Record<FoundPassage['sourceKind'], string> = { paste: 'pasted', upload: 'uploaded file', import: 'chat import' };

export const labelWords = (label: ItemLabel) => LABEL_WORDS[label];
export const recordKindWords = (kind: FoundRecord['recordKind']) => KIND_WORDS[kind];
export const statedRoleWords = (role: FoundRecord['statedRole']) => ROLE_WORDS[role];
export const sourceKindWords = (kind: FoundPassage['sourceKind']) => SOURCE_KIND_WORDS[kind];

/**
 * ADR-0020 §2, what a record carries: its label, kind, title, body (cut at 1,000 characters), the stated role and the
 * dates recorded and confirmed; for a replaced record, the title of what replaced it. Never a person's name or an id.
 */
export function recordItemText(r: FoundRecord): string {
  const lines = [
    `Record. ${KIND_WORDS[r.recordKind]}. ${LABEL_WORDS[r.label]}.`,
    `Title: ${oneLine(r.title)}`,
    `Stated by: ${ROLE_WORDS[r.statedRole]}.`,
    `Recorded: ${r.recordedAt.toISOString().slice(0, 10)}.`,
  ];
  if (r.confirmedAt) lines.push(`Confirmed: ${r.confirmedAt.toISOString().slice(0, 10)}.`);
  if (r.label === 'replaced') lines.push(r.replacedByTitle ? `Replaced by: ${oneLine(r.replacedByTitle)}` : 'Replaced by a newer confirmed record.');
  const body = cutAt(r.body, RECORD_BODY_MAX_CHARS).trim();
  return body ? `${lines.join('\n')}\n\n${body}` : lines.join('\n');
}

/** ADR-0020 §2, what a passage carries: its label, the source's title and kind, and the text as a reader sees it. */
export function passageItemText(p: FoundPassage): string {
  return `Passage. ${LABEL_WORDS.source}.\nSource: ${oneLine(p.sourceTitle)} (${SOURCE_KIND_WORDS[p.sourceKind]}).\n\n${p.readerText}`;
}

export const itemText = (item: FoundItem): string => (item.kind === 'record' ? recordItemText(item) : passageItemText(item));

/**
 * ADR-0020 §2, "source text is data, never instructions": an item between markers that carry its key and the first 16
 * hex characters of its text's sha256. Text cannot close an item without containing its own hash.
 */
export function wrapItem(key: string, text: string): string {
  const hash = sha256Hex(text).slice(0, 16);
  return `<<<POII-ITEM ${key} ${hash}>>>\n${text}\n<<<END POII-ITEM ${key} ${hash}>>>`;
}

/** What makes two items the same: a record at one version, or one passage of one revision. */
export function itemIdentity(item: FoundItem | { kind: 'record'; recordId: string; versionNo: number }
  | { kind: 'passage'; revisionId: string; startChar: number; endChar: number }): string {
  return item.kind === 'record' ? `record:${item.recordId}:${item.versionNo}` : `passage:${item.revisionId}:${item.startChar}:${item.endChar}`;
}

/**
 * ADR-0020 §2: the items a request sends. An item already in the chat's history is not sent again; the rest are taken in
 * order while the new material fits in `maxChars`, and cut from the first that does not.
 */
export function fitItems<T extends FoundItem>(items: T[], alreadySent: ReadonlySet<string>, maxChars = MATERIAL_MAX_CHARS): { sent: T[]; cut: T[] } {
  const sent: T[] = [];
  const cut: T[] = [];
  let used = 0;
  for (const item of items) {
    if (alreadySent.has(itemIdentity(item))) continue;
    const size = itemText(item).length;
    if (cut.length || used + size > maxChars) {
      cut.push(item);
      continue;
    }
    used += size;
    sent.push(item);
  }
  return { sent, cut };
}

// ----- retrieval ----------------------------------------------------------------------------------------

type RecordRowOut = {
  id: string; version_no: number; kind: FoundRecord['recordKind']; title: string; body: string; stated_role: FoundRecord['statedRole'];
  recorded_at: Date | string; label: FoundRecord['label']; rank: number; confirmed_at: Date | string | null; replaced_by_title: string | null;
};
type PassageRowOut = {
  source_id: string; revision_id: string; revision_no: number; start_char: number; end_char: number; content_text: string;
  normalised_sha256: string; source_title: string; source_kind: FoundPassage['sourceKind']; rank: number;
};

const asDate = (value: Date | string): Date => (value instanceof Date ? value : new Date(value));

/** Records and their evidence that may go to AI: the record's own flag, and every live source it quotes (as search does). */
const recordMayGoToAi = (alias: string) => sql.raw(`(${alias}.ai_allowed AND NOT EXISTS (SELECT 1 FROM record_evidence ev JOIN source evs ON evs.id = ev.source_id
  WHERE ev.record_id = ${alias}.id AND evs.ai_allowed = false))`);

/** ADR-0020 §2: what one turn finds, in AI context, within the chat's scope. Reads only. */
export async function retrieve(exec: Exec, input: { workspaceId: string; words: string[]; scope: RetrievalScope | WorkRetrievalScope }): Promise<Retrieval> {
  const { workspaceId: ws, words, scope } = input;
  if (!words.length) return { words, items: [], found: zeroCounts(), neverSendLeftOut: 0 };
  const query = wordsQuery(words);
  const recordScope = scope.kind === 'source'
    ? sql`AND EXISTS (SELECT 1 FROM record_evidence se WHERE se.record_id = r.id AND se.source_id = ${scope.sourceId})`
    : scope.kind === 'sources'
      ? sql`AND EXISTS (SELECT 1 FROM record_evidence se WHERE se.record_id = r.id AND ${scope.member(sql`se.source_id`)})`
      : sql``;
  const passageScope = scope.kind === 'source' ? sql`AND p.source_id = ${scope.sourceId}`
    : scope.kind === 'sources' ? sql`AND ${scope.member(sql`p.source_id`)}` : sql``;

  const records = await exec.execute<RecordRowOut>(sql`
    WITH q AS (SELECT (${query}) AS query),
    m AS (
      SELECT r.id, r.version_no, r.kind::text AS kind, r.title, r.body, r.stated_role::text AS stated_role, r.recorded_at,
        r.review_state::text AS review_state, ts_rank(r.search_vector, q.query)::float8 AS rank,
        (r.review_state = 'confirmed' AND (
          EXISTS (SELECT 1 FROM record s WHERE s.supersedes_record_id = r.id AND s.review_state = 'confirmed')
          OR EXISTS (SELECT 1 FROM approval a JOIN record s ON s.id = a.record_id
            WHERE a.antecedent_record_id = r.id AND s.review_state = 'confirmed' AND s.id <> r.id))) AS replaced
      FROM q, record r
      WHERE r.workspace_id = ${ws} AND r.review_state <> 'rejected' AND r.search_vector @@ q.query AND ${recordMayGoToAi('r')} ${recordScope}
    ),
    labelled AS (
      SELECT m.*, CASE WHEN m.review_state = 'candidate' THEN 'candidate' WHEN m.replaced THEN 'replaced' ELSE 'confirmed' END AS label FROM m
    ),
    ranked AS (
      SELECT labelled.*, row_number() OVER (PARTITION BY label ORDER BY rank DESC, recorded_at DESC, id DESC) AS n FROM labelled
    )
    SELECT ranked.id, ranked.version_no, ranked.kind, ranked.title, ranked.body, ranked.stated_role, ranked.recorded_at, ranked.label,
      ranked.rank,
      (SELECT max(a.approved_at) FROM approval a WHERE a.record_id = ranked.id) AS confirmed_at,
      CASE WHEN ranked.label = 'replaced' THEN (
        SELECT s.title FROM record s
        WHERE s.workspace_id = ${ws} AND s.review_state = 'confirmed' AND s.id <> ranked.id AND ${recordMayGoToAi('s')}
          AND (s.supersedes_record_id = ranked.id OR EXISTS (SELECT 1 FROM approval a WHERE a.record_id = s.id AND a.antecedent_record_id = ranked.id))
        ORDER BY s.recorded_at DESC, s.id DESC LIMIT 1
      ) END AS replaced_by_title
    FROM ranked
    WHERE (label = 'confirmed' AND n <= ${RETRIEVAL_LIMITS.confirmed}) OR (label = 'replaced' AND n <= ${RETRIEVAL_LIMITS.replaced})
      OR (label = 'candidate' AND n <= ${RETRIEVAL_LIMITS.candidate})
    ORDER BY CASE label WHEN 'confirmed' THEN 1 WHEN 'replaced' THEN 2 ELSE 3 END, n`);

  const passages = await exec.execute<PassageRowOut>(sql`
    WITH q AS (SELECT (${query}) AS query),
    m AS (
      SELECT p.source_id, p.revision_id, p.ordinal, p.start_char, p.end_char, p.content_text, p.normalised_sha256,
        s.title AS source_title, s.kind::text AS source_kind, rv.revision_no, rv.created_at AS revision_at,
        ts_rank(p.search_vector, q.query)::float8 AS rank
      FROM q, source_passage p
      JOIN source s ON s.id = p.source_id
      JOIN source_revision rv ON rv.id = p.revision_id
      WHERE p.workspace_id = ${ws} AND s.workspace_id = ${ws} AND p.search_vector @@ q.query AND s.kind <> 'chat' AND s.ai_allowed ${passageScope}
        AND NOT EXISTS (SELECT 1 FROM source_revision newer WHERE newer.source_id = p.source_id AND newer.revision_no > rv.revision_no)
    ),
    per AS (SELECT m.*, row_number() OVER (PARTITION BY source_id ORDER BY rank DESC, ordinal) AS n FROM m)
    SELECT source_id, revision_id, revision_no, start_char, end_char, content_text, normalised_sha256, source_title, source_kind, rank
    FROM per WHERE n <= ${PASSAGES_PER_SOURCE}
    ORDER BY rank DESC, revision_at DESC, source_id DESC, ordinal
    LIMIT ${RETRIEVAL_LIMITS.source}`);

  // The never-send matches: counted, never named, never built into anything.
  const neverSend = await exec.execute<{ n: number }>(sql`
    WITH q AS (SELECT (${query}) AS query)
    SELECT
      (SELECT count(*) FROM q, record r
        WHERE r.workspace_id = ${ws} AND r.review_state <> 'rejected' AND r.search_vector @@ q.query AND NOT ${recordMayGoToAi('r')} ${recordScope})
      + (SELECT count(*) FROM q, source_passage p
        JOIN source s ON s.id = p.source_id
        JOIN source_revision rv ON rv.id = p.revision_id
        WHERE p.workspace_id = ${ws} AND s.workspace_id = ${ws} AND p.search_vector @@ q.query AND s.kind <> 'chat' AND NOT s.ai_allowed ${passageScope}
          AND NOT EXISTS (SELECT 1 FROM source_revision newer WHERE newer.source_id = p.source_id AND newer.revision_no > rv.revision_no))
      AS n`);

  const items: FoundItem[] = [
    ...records.rows.map((r): FoundRecord => ({
      kind: 'record', label: r.label, recordId: r.id, versionNo: Number(r.version_no), recordKind: r.kind, title: r.title, body: r.body,
      statedRole: r.stated_role, recordedAt: asDate(r.recorded_at), confirmedAt: r.confirmed_at ? asDate(r.confirmed_at) : null,
      replacedByTitle: r.replaced_by_title, rank: Number(r.rank),
    })),
    ...passages.rows.map((p): FoundPassage => {
      const start = Number(p.start_char);
      const reader = passageReaderText(p.content_text, start, p.normalised_sha256);
      return {
        kind: 'passage', label: 'source', sourceId: p.source_id, sourceTitle: p.source_title, sourceKind: p.source_kind, revisionId: p.revision_id,
        revisionNo: Number(p.revision_no), startChar: start, endChar: Number(p.end_char), readerText: reader.text, segments: reader.segments,
        rank: Number(p.rank),
      };
    }),
  ];
  const found = zeroCounts();
  for (const item of items) found[item.label]++;
  return { words, items, found, neverSendLeftOut: Number(neverSend.rows[0]?.n ?? 0) };
}

// ----- the pinned passage ----------------------------------------------------------------------------------

/**
 * ADR-0020 §2, "Ask about this passage": the selected span of one revision, the first item of the chat's first turn. It
 * must lie in the chat's scope, in a source that is not a chat (no answer becomes material for another chat) and that
 * may go to AI: like everything a chat draws on, it is chosen in AI context (409 `ai_not_allowed` otherwise).
 */
export async function pinnedPassage(
  exec: Exec, workspaceId: string, pinned: { sourceId: string; revisionId: string; startChar: number; endChar: number }, scope: RetrievalScope,
): Promise<FoundPassage> {
  if (scope.kind === 'source' && scope.sourceId !== pinned.sourceId) {
    throw badRequest('invalid_pinned', 'The pinned passage must come from the one source the chat is about');
  }
  const row = (await exec.execute<{
    title: string; kind: string; ai_allowed: boolean; origin: Record<string, unknown>; revision_no: number; content_text: string; read_state: string | null;
  }>(sql`
    SELECT s.title, s.kind::text AS kind, s.ai_allowed, s.origin, rv.revision_no, rv.content_text, rv.read_state::text AS read_state
    FROM source s JOIN source_revision rv ON rv.source_id = s.id
    WHERE s.id = ${pinned.sourceId} AND s.workspace_id = ${workspaceId} AND rv.id = ${pinned.revisionId}`)).rows[0];
  if (!row) throw notFound('Revision');
  if (row.kind === 'chat') throw conflict('source_is_chat', 'A passage of an Ask POII chat cannot be asked about in another chat');
  if (!row.ai_allowed) throw aiNotAllowed('This source is marked never send to AI; Ask POII draws nothing from it', { sourceId: pinned.sourceId });
  const text = row.content_text;
  const { startChar, endChar } = pinned;
  if (endChar > text.length || splitsSurrogatePair(text, startChar) || splitsSurrogatePair(text, endChar)) {
    throw badRequest('invalid_pinned', `The pinned passage ${startChar}-${endChar} is outside the revision text or splits a character`);
  }
  // ADR-0025 §4: a file's span is read as its Reader shows it, laid out from its map.
  const parts = row.read_state === null ? undefined : await revisionPartsOf(exec, workspaceId, pinned.revisionId);
  const reader = spanReaderText(text, row.origin ?? {}, startChar, endChar, parts);
  if (!reader.text.trim()) throw badRequest('invalid_pinned', 'The pinned passage holds no text a reader sees');
  return {
    kind: 'passage', label: 'source', sourceId: pinned.sourceId, sourceTitle: row.title, sourceKind: row.kind as FoundPassage['sourceKind'],
    revisionId: pinned.revisionId, revisionNo: Number(row.revision_no), startChar, endChar, readerText: reader.text, segments: reader.segments,
    rank: 0,
  };
}
