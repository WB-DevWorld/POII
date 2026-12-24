// ADR-0020 §4 and §5: the answer of an Ask POII turn, checked before anything of it is shown or saved. Pure.
//
// - The model answers with JSON in the format the instructions name (ASK_ANSWER_JSON_SCHEMA, sent with the request). Its
//   text is data: nothing in it can change what POII searches, sends, saves or confirms. Anything malformed is a failed
//   turn, never a crash; anything beyond the limits (20 statements, 5 citations each, 5 proposals) is ignored.
// - Every citation is checked against the items the request sent and did not leave out: its key must name one; its quote
//   (at most 1,000 characters) must occur exactly in that item's text as sent (the first occurrence counts). A passage
//   quote is mapped back to the source's revision, and the revision's text at those characters must equal it; a record
//   quote must occur in the record's title or body at the version sent. A citation that fails is removed and counted.
// - A statement left with no checked citation is removed and counted (default, owner to confirm: the alternative is to
//   show it labelled "No checked source"). Each kept statement carries the strongest label of its checked citations.
// - A proposal is kept only when it cites a passage item with a checked quote; it is a draft until a person proposes it
//   (step 6), and nothing here creates or confirms a record.
// - Control characters (as for finding decisions, candidates.ts): a statement, citation or proposal holding U+0000 in any
//   of its strings is not in the format (PostgreSQL can store it nowhere, so saving would fail after the call was paid);
//   a statement whose text (on one line) or a proposal whose title (on one line) or body (tab and line breaks allowed)
//   holds another control character is removed too. A quote is checked against the text sent, so only U+0000 matters there.
import { z } from 'zod';
import { sha256Hex } from '../common/util.js';
import { candidateKinds, type AiAskItemLabel, type AiAskSentItem, type CandidateKind } from '../ports/ai-execution.js';
import { hasControlChar, hasNul, stripFence } from './candidates.js';

export const MAX_STATEMENTS = 20;
export const MAX_CITATIONS = 5;
export const MAX_PROPOSALS = 5;
export const MAX_QUOTE_CHARS = 1_000;
export const MAX_PROPOSAL_TITLE = 500;
export const MAX_PROPOSAL_BODY = 20_000;

export type AskCoverage = 'answered' | 'partly' | 'not_covered';
const coverages = ['answered', 'partly', 'not_covered'] as const;

/** The answer format, sent with every chat request. Only features both providers' strict modes accept. */
export const ASK_ANSWER_JSON_SCHEMA = {
  type: 'object',
  properties: {
    coverage: { type: 'string', enum: [...coverages] },
    statements: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          text: { type: 'string' },
          citations: {
            type: 'array',
            items: {
              type: 'object',
              properties: { item: { type: 'string' }, quote: { type: 'string' } },
              required: ['item', 'quote'],
              additionalProperties: false,
            },
          },
        },
        required: ['text', 'citations'],
        additionalProperties: false,
      },
    },
    proposals: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: [...candidateKinds] },
          title: { type: 'string' },
          body: { type: 'string' },
          item: { type: 'string' },
          quote: { type: 'string' },
        },
        required: ['kind', 'title', 'body', 'item', 'quote'],
        additionalProperties: false,
      },
    },
  },
  required: ['coverage', 'statements', 'proposals'],
  additionalProperties: false,
};

export interface AskAnswer {
  coverage: AskCoverage;
  /** Each statement as the model wrote it; `citations` holds null for a citation that is not an object of the format. */
  statements: Array<{ text: string; citations: Array<{ item: string; quote: string } | null> } | null>;
  proposals: Array<{ kind: CandidateKind; title: string; body: string; item: string; quote: string } | null>;
}

/** A string holding U+0000 does not fit the format: what holds it is read as null, so it is removed and counted. */
const NoNul = z.string().refine(value => !hasNul(value), 'holds U+0000');
const Citation = z.object({ item: NoNul, quote: NoNul });
const Statement = z.object({ text: NoNul, citations: z.array(z.unknown()) });
const Proposal = z.object({ kind: z.enum(candidateKinds), title: NoNul, body: NoNul, item: NoNul, quote: NoNul });
const Top = z.object({ coverage: z.enum(coverages), statements: z.array(z.unknown()), proposals: z.array(z.unknown()).optional() });

/**
 * The model's answer text, parsed. Null with a reason when it is not an answer at all (no text, not JSON, no coverage or
 * statements); a statement, citation or proposal that does not fit the format (U+0000 in one of its strings included) is
 * kept as null and counted later.
 */
export function parseAskAnswer(text: string | null | undefined): { answer: AskAnswer | null; error: string | null } {
  if (typeof text !== 'string' || !text.trim()) return { answer: null, error: 'The provider returned no text answer.' };
  let json: unknown;
  try {
    json = JSON.parse(stripFence(text));
  } catch {
    return { answer: null, error: 'The provider answer is not valid JSON.' };
  }
  const top = Top.safeParse(json);
  if (!top.success) return { answer: null, error: 'The provider answer does not match the answer format.' };
  return {
    answer: {
      coverage: top.data.coverage,
      statements: top.data.statements.slice(0, MAX_STATEMENTS).map(raw => {
        const s = Statement.safeParse(raw);
        if (!s.success) return null;
        return { text: s.data.text, citations: s.data.citations.slice(0, MAX_CITATIONS).map(c => {
          const parsed = Citation.safeParse(c);
          return parsed.success ? parsed.data : null;
        }) };
      }),
      proposals: (top.data.proposals ?? []).slice(0, MAX_PROPOSALS).map(raw => {
        const p = Proposal.safeParse(raw);
        return p.success ? p.data : null;
      }),
    },
    error: null,
  };
}

export interface CheckedCitation {
  citationNo: number;
  itemKey: string;
  label: AiAskItemLabel;
  /** A record at the version sent, or a passage's place in its revision. */
  recordId: string | null;
  recordVersionNo: number | null;
  sourceId: string | null;
  revisionId: string | null;
  startChar: number | null;
  endChar: number | null;
  quote: string;
  quoteSha256: string;
}

export interface CheckedStatement {
  statementNo: number;
  /** The model's words, on one line. */
  text: string;
  label: AiAskItemLabel;
  citations: CheckedCitation[];
}

export interface CheckedProposal {
  proposalNo: number;
  kind: CandidateKind;
  title: string;
  body: string;
  itemKey: string;
  sourceId: string;
  revisionId: string;
  startChar: number;
  endChar: number;
}

export interface CheckedAnswer {
  /**
   * The model's coverage; `partly` in place of `answered` when POII removed a statement (default, owner to confirm); and
   * `not_covered` when no statement survived the check.
   */
  coverage: AskCoverage;
  statements: CheckedStatement[];
  statementsRemoved: number;
  citationsRemoved: number;
  proposals: CheckedProposal[];
  proposalsDropped: number;
}

/** Labels from strongest to weakest (ADR-0020 §4). */
const STRENGTH: readonly AiAskItemLabel[] = ['confirmed', 'replaced', 'candidate', 'source'];
export const strongestLabel = (labels: AiAskItemLabel[]): AiAskItemLabel =>
  STRENGTH.find(l => labels.includes(l)) ?? 'source';

const oneLine = (text: string) => text.replace(/\s+/gu, ' ').trim();

/** A reader-text offset mapped to the revision: `start` takes the segment it begins, `end` the segment it ends. */
function toRevision(segments: NonNullable<AiAskSentItem['passage']>['segments'], r: number, side: 'start' | 'end'): number | null {
  for (const s of segments) {
    if (side === 'start' ? r >= s.at && r < s.at + s.length : r > s.at && r <= s.at + s.length) return s.from + (r - s.at);
  }
  return null;
}

type Place = Omit<CheckedCitation, 'citationNo' | 'itemKey' | 'label' | 'quote' | 'quoteSha256'>;

/** Where a quote of one item lies, or null when it fails the check. */
export function placeQuote(item: AiAskSentItem, quote: string): Place | null {
  if (!quote.trim() || quote.length > MAX_QUOTE_CHARS) return null;
  if (item.record) {
    if (!item.text.includes(quote)) return null;
    if (!item.record.title.includes(quote) && !item.record.body.includes(quote)) return null;
    return {
      recordId: item.record.recordId, recordVersionNo: item.record.versionNo, sourceId: null, revisionId: null, startChar: null, endChar: null,
    };
  }
  const p = item.passage;
  if (!p) return null;
  // The first occurrence in the passage's own text (the item's header lines are POII's, never a place in the source).
  const at = item.text.indexOf(quote, p.readerStart);
  if (at < 0) return null;
  const start = toRevision(p.segments, at - p.readerStart, 'start');
  const end = toRevision(p.segments, at - p.readerStart + quote.length, 'end');
  if (start === null || end === null || end <= start) return null;
  if (start < p.startChar || end > p.endChar || p.revisionText.slice(start, end) !== quote) return null;
  return { recordId: null, recordVersionNo: null, sourceId: p.sourceId, revisionId: p.revisionId, startChar: start, endChar: end };
}

/** ADR-0020 §4 and §5: every citation and proposal checked against the items the request sent and did not leave out. */
export function checkAnswer(answer: AskAnswer, items: AiAskSentItem[]): CheckedAnswer {
  const byKey = new Map(items.map(i => [i.key, i]));
  const statements: CheckedStatement[] = [];
  let statementsRemoved = 0;
  let citationsRemoved = 0;
  if (answer.coverage !== 'not_covered') {
    for (const raw of answer.statements) {
      if (!raw) {
        statementsRemoved++;
        continue;
      }
      const citations: CheckedCitation[] = [];
      const seen = new Set<string>();
      for (const c of raw.citations) {
        const item = c ? byKey.get(c.item.trim()) : undefined;
        const place = c && item ? placeQuote(item, c.quote) : null;
        if (!c || !item || !place) {
          citationsRemoved++;
          continue;
        }
        const same = `${item.key}:${place.startChar}:${place.endChar}:${sha256Hex(c.quote)}`;
        if (seen.has(same)) continue;
        seen.add(same);
        citations.push({
          citationNo: citations.length + 1, itemKey: item.key, label: item.label, ...place, quote: c.quote, quoteSha256: sha256Hex(c.quote),
        });
      }
      const text = oneLine(raw.text);
      if (!citations.length || !text || hasControlChar(text)) {
        statementsRemoved++;
        continue;
      }
      statements.push({ statementNo: statements.length + 1, text, label: strongestLabel(citations.map(c => c.label)), citations });
    }
  }
  const proposals: CheckedProposal[] = [];
  let proposalsDropped = 0;
  for (const raw of answer.proposals) {
    const item = raw ? byKey.get(raw.item.trim()) : undefined;
    // A proposal cites a passage item only (ADR-0020 §5): one that cites a record, or whose quote fails, is dropped.
    const place = raw && item?.passage ? placeQuote(item, raw.quote) : null;
    const title = raw ? oneLine(raw.title).slice(0, MAX_PROPOSAL_TITLE).trim() : '';
    const body = raw ? raw.body.slice(0, MAX_PROPOSAL_BODY) : '';
    if (!raw || !item || !place || !title || hasControlChar(title) || hasControlChar(body, true)) {
      proposalsDropped++;
      continue;
    }
    proposals.push({
      proposalNo: proposals.length + 1, kind: raw.kind, title, body, itemKey: item.key,
      sourceId: place.sourceId!, revisionId: place.revisionId!, startChar: place.startChar!, endChar: place.endChar!,
    });
  }
  // Never more than the model said, and never more than what is left: an answer that POII had to cut is at most `partly`.
  const coverage: AskCoverage = !statements.length ? 'not_covered' : statementsRemoved && answer.coverage === 'answered' ? 'partly' : answer.coverage;
  return { coverage, statements, statementsRemoved, citationsRemoved, proposals, proposalsDropped };
}

// ----- the answer block --------------------------------------------------------------------------------------------

const KEYS_SUFFIX = / \[([A-Z][1-9][0-9]{0,3}(?:, [A-Z][1-9][0-9]{0,3})*)\]$/;

/**
 * ADR-0020 §4: the answer block, in the model's words: each kept statement on its own line, followed by its checked keys
 * (`… [M1, M3]`), statements separated by a blank line. It is saved in the chat's text, attributed to the AI actor, and
 * sent again, exactly so, as the assistant message of this turn in later requests.
 */
export function answerBlockText(statements: CheckedStatement[]): string {
  return statements.map(s => `${s.text} [${[...new Set(s.citations.map(c => c.itemKey))].join(', ')}]`).join('\n\n');
}

/** The statements of a saved answer block, in order, with their keys; null when the block does not hold `count` of them. */
export function statementsOfBlock(block: string, count: number): Array<{ text: string; keys: string[] }> | null {
  const lines = block.split('\n').filter(line => line.trim() !== '');
  if (lines.length !== count) return null;
  const out: Array<{ text: string; keys: string[] }> = [];
  for (const line of lines) {
    const m = KEYS_SUFFIX.exec(line);
    if (!m) return null;
    out.push({ text: line.slice(0, m.index), keys: m[1]!.split(', ') });
  }
  return out;
}
