// ADR-0024 §7 and §9, "Work with a model": the answer of a turn, checked before anything of it is shown or saved. Pure.
//
// - The same answer shape as ADR-0020 §4 (ask-answer.ts), with one addition: each statement has a `basis`.
//   - `records`: it carries at least one citation, and every citation is checked exactly as in the first mode (its key
//     names an item the turn's requests held and did not leave out, its quote is exact, it maps to a revision's
//     characters). A statement whose citations all fail is removed and counted: a claim that named a source and got it
//     wrong never stays on the page, and never turns into an uncited one.
//   - `model`: it carries no citation. It is the model's own reasoning or knowledge, kept and labelled on the statement
//     itself (default, owner to confirm; open question 8).
//   Builder's resolution: the citations decide, not the word the model wrote. A statement that carries any citation is
//   checked as `records`, whatever basis it names; one with none is kept only when it says `model` (a statement that
//   claims records and cites nothing is removed and counted). A version 1 answer has no basis: every statement of it is
//   checked as `records`, as before.
// - A quote from an earlier chat the model read (`poii_read_chat`) is labelled by the block it lies in: the person's
//   words `earlier_message`, an earlier answer `earlier_answer`; a quote in POII's own block, or across two blocks, fails.
//   Both labels rank below every other (ADR-0024 §7), so a statement whose only support is an earlier chat carries one of
//   them, never "From your records".
// - Proposals (§9) are unchanged in what they may cite: only a passage of a source that is not a chat, by an exact quote.
//   One that cites an earlier answer, an earlier message, a record's own text, a statement or nothing is dropped and
//   counted. The model's reasoning can be the reason a person proposes something, never the evidence for it.
// - Up to CHAT_WORK_MAX_STATEMENTS statements (40; default, owner to confirm), 5 citations each, 5 proposals.
import { CHAT_WORK_MAX_STATEMENTS } from '@poii/contracts';
import { z } from 'zod';
import { sha256Hex } from '../common/util.js';
import { candidateKinds, type AiAskItemLabel, type AiAskSentItem, type CandidateKind } from '../ports/ai-execution.js';
import {
  ASK_ANSWER_JSON_SCHEMA, MAX_CITATIONS, MAX_PROPOSAL_BODY, MAX_PROPOSAL_TITLE, MAX_PROPOSALS, MAX_STATEMENTS, placeQuote, type AskCoverage,
  type CheckedCitation, type CheckedProposal,
} from './ask-answer.js';
import { hasControlChar, hasNul, stripFence } from './candidates.js';

export type WorkBasis = 'records' | 'model';
/** ADR-0024 §7: a citation's label, strongest first: ADR-0020's, then a passage of an earlier chat. */
export type WorkCitationLabel = AiAskItemLabel | 'earlier_answer' | 'earlier_message';
const STRENGTH: readonly WorkCitationLabel[] = ['confirmed', 'replaced', 'candidate', 'source', 'earlier_answer', 'earlier_message'];
export const strongestWorkLabel = (labels: WorkCitationLabel[]): WorkCitationLabel => STRENGTH.find(l => labels.includes(l)) ?? 'earlier_message';
/** The labels that are never "From your records" (ADR-0024 §7). */
export const isEarlierChatLabel = (label: WorkCitationLabel | null): boolean => label === 'earlier_answer' || label === 'earlier_message';

const coverages = ['answered', 'partly', 'not_covered'] as const;
const bases = ['records', 'model'] as const;

/**
 * ADR-0024 §9: the answer format of version 2 of the work instructions, sent with every round of a turn. Only features
 * both providers' strict modes accept (every property required, enums, no length limits). The model writes `basis`
 * `model` with an empty `citations` for a statement of its own.
 */
export const WORK_ANSWER_JSON_SCHEMA = {
  type: 'object',
  properties: {
    coverage: { type: 'string', enum: [...coverages] },
    statements: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          text: { type: 'string' },
          basis: { type: 'string', enum: [...bases] },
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
        required: ['text', 'basis', 'citations'],
        additionalProperties: false,
      },
    },
    proposals: ASK_ANSWER_JSON_SCHEMA.properties.proposals,
  },
  required: ['coverage', 'statements', 'proposals'],
  additionalProperties: false,
};

/**
 * The answer format that goes with a version of the work instructions: version 1 asked for ADR-0020's (every statement
 * cited), version 2 adds the basis. The version is bound by the preview's envelope, so the format is too.
 */
export const workAnswerSchema = (instructionsVersion: number): object => (instructionsVersion >= 2 ? WORK_ANSWER_JSON_SCHEMA : ASK_ANSWER_JSON_SCHEMA);

export interface WorkAnswer {
  coverage: AskCoverage;
  /** `basis` null: the statement names none (a version 1 answer), so it is checked as `records`. */
  statements: Array<{ text: string; basis: WorkBasis | null; citations: Array<{ item: string; quote: string } | null> } | null>;
  proposals: Array<{ kind: CandidateKind; title: string; body: string; item: string; quote: string } | null>;
}

const NoNul = z.string().refine(value => !hasNul(value), 'holds U+0000');
const Citation = z.object({ item: NoNul, quote: NoNul });
const Statement = z.object({ text: NoNul, basis: z.enum(bases).optional(), citations: z.array(z.unknown()) });
const Proposal = z.object({ kind: z.enum(candidateKinds), title: NoNul, body: NoNul, item: NoNul, quote: NoNul });
const Top = z.object({ coverage: z.enum(coverages), statements: z.array(z.unknown()), proposals: z.array(z.unknown()).optional() });

/**
 * The model's answer text, parsed (as ask-answer.ts parseAskAnswer; from version 2 of the instructions with the basis and
 * up to 40 statements, before it as the first mode's: no basis, up to 20). Null with a reason when it is not an answer
 * at all; a statement, citation or proposal that does not fit the format is kept as null and counted later.
 */
export function parseWorkAnswer(text: string | null | undefined, instructionsVersion: number): { answer: WorkAnswer | null; error: string | null } {
  const withBasis = instructionsVersion >= 2;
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
      statements: top.data.statements.slice(0, withBasis ? CHAT_WORK_MAX_STATEMENTS : MAX_STATEMENTS).map(raw => {
        const s = Statement.safeParse(raw);
        if (!s.success) return null;
        return {
          text: s.data.text, basis: withBasis ? s.data.basis ?? null : null,
          citations: s.data.citations.slice(0, MAX_CITATIONS).map(c => {
            const parsed = Citation.safeParse(c);
            return parsed.success ? parsed.data : null;
          }),
        };
      }),
      proposals: (top.data.proposals ?? []).slice(0, MAX_PROPOSALS).map(raw => {
        const p = Proposal.safeParse(raw);
        return p.success ? p.data : null;
      }),
    },
    error: null,
  };
}

export interface CheckedWorkCitation extends Omit<CheckedCitation, 'label'> {
  label: WorkCitationLabel;
}

export interface CheckedWorkStatement {
  statementNo: number;
  /** The model's words, on one line. */
  text: string;
  basis: WorkBasis;
  /** The strongest label of its checked citations; null for a statement of the model's own. */
  label: WorkCitationLabel | null;
  citations: CheckedWorkCitation[];
}

export interface CheckedWorkAnswer {
  coverage: AskCoverage;
  statements: CheckedWorkStatement[];
  statementsRemoved: number;
  citationsRemoved: number;
  /** Of the statements kept, those of the model's own (basis `model`). */
  statementsModel: number;
  /** Of the statements kept, those whose only support is an earlier chat (never counted under "From your records"). */
  statementsEarlier: number;
  proposals: CheckedProposal[];
  proposalsDropped: number;
}

const oneLine = (text: string) => text.replace(/\s+/gu, ' ').trim();

/** The label of a quote placed in a read of an earlier chat: its block's, or null (POII's block, or across blocks). */
function chatBlockLabel(item: AiAskSentItem, start: number, end: number): 'earlier_answer' | 'earlier_message' | null {
  const block = item.chat?.blocks.find(b => start >= b.start && end <= b.end);
  return block?.label ?? null;
}

/** ADR-0024 §7 and §9: every statement, citation and proposal checked against what the turn's requests held. */
export function checkWorkAnswer(answer: WorkAnswer, items: AiAskSentItem[]): CheckedWorkAnswer {
  const byKey = new Map(items.map(i => [i.key, i]));
  const statements: CheckedWorkStatement[] = [];
  let statementsRemoved = 0;
  let citationsRemoved = 0;
  if (answer.coverage !== 'not_covered') {
    for (const raw of answer.statements) {
      if (!raw) {
        statementsRemoved++;
        continue;
      }
      const text = oneLine(raw.text);
      const textOk = !!text && !hasControlChar(text);
      if (!raw.citations.length) {
        // No citation: kept only as the model's own, and only when it says so.
        if (raw.basis === 'model' && textOk) {
          statements.push({ statementNo: statements.length + 1, text, basis: 'model', label: null, citations: [] });
        } else {
          statementsRemoved++;
        }
        continue;
      }
      const citations: CheckedWorkCitation[] = [];
      const seen = new Set<string>();
      for (const c of raw.citations) {
        const item = c ? byKey.get(c.item.trim()) : undefined;
        const place = c && item ? placeQuote(item, c.quote) : null;
        const label: WorkCitationLabel | null = !item || !place ? null
          : item.chat ? chatBlockLabel(item, place.startChar!, place.endChar!) : item.label;
        if (!c || !item || !place || !label) {
          citationsRemoved++;
          continue;
        }
        const same = `${item.key}:${place.startChar}:${place.endChar}:${sha256Hex(c.quote)}`;
        if (seen.has(same)) continue;
        seen.add(same);
        citations.push({ citationNo: citations.length + 1, itemKey: item.key, label, ...place, quote: c.quote, quoteSha256: sha256Hex(c.quote) });
      }
      if (!citations.length || !textOk) {
        statementsRemoved++;
        continue;
      }
      statements.push({ statementNo: statements.length + 1, text, basis: 'records', label: strongestWorkLabel(citations.map(c => c.label)), citations });
    }
  }
  const proposals: CheckedProposal[] = [];
  let proposalsDropped = 0;
  for (const raw of answer.proposals) {
    const item = raw ? byKey.get(raw.item.trim()) : undefined;
    // Only a passage of a source that is not a chat: never a record, an earlier chat, a statement or nothing.
    const place = raw && item?.passage && !item.chat ? placeQuote(item, raw.quote) : null;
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
  const coverage: AskCoverage = !statements.length ? 'not_covered' : statementsRemoved && answer.coverage === 'answered' ? 'partly' : answer.coverage;
  return {
    coverage, statements, statementsRemoved, citationsRemoved,
    statementsModel: statements.filter(s => s.basis === 'model').length,
    statementsEarlier: statements.filter(s => isEarlierChatLabel(s.label)).length,
    proposals, proposalsDropped,
  };
}

// ----- the answer block ----------------------------------------------------------------------------------------------

/** ADR-0024 §9: how a statement of the model's own starts in the chat's saved text, so a copied answer keeps its label. */
export const MODEL_STATEMENT_PREFIX = '(From the model)';

const KEYS_SUFFIX = / \[([A-Z][1-9][0-9]{0,3}(?:, [A-Z][1-9][0-9]{0,3})*)\]$/;

/**
 * ADR-0024 §9: the answer block of the second mode, in the model's words: each kept statement on its own line, a cited
 * one followed by its checked keys (`… [R1, M3]`, as in the first mode), one of the model's own starting with
 * "(From the model)"; statements separated by a blank line. Saved in the chat's text, attributed to the AI actor.
 */
export function workAnswerBlockText(statements: CheckedWorkStatement[]): string {
  return statements.map(s => (s.basis === 'model'
    ? `${MODEL_STATEMENT_PREFIX} ${s.text}`
    : `${s.text} [${[...new Set(s.citations.map(c => c.itemKey))].join(', ')}]`)).join('\n\n');
}

/**
 * The statements of a saved answer block of the second mode, in order. `cited[i]` says whether statement i + 1 has
 * citations stored: the stored rows decide its basis, never the words (a model's own statement may end in brackets).
 * Null when the block does not hold them as written by workAnswerBlockText.
 */
export function workStatementsOfBlock(block: string, cited: boolean[]): Array<{ text: string; keys: string[]; basis: WorkBasis }> | null {
  const lines = block.split('\n').filter(line => line.trim() !== '');
  if (lines.length !== cited.length) return null;
  const out: Array<{ text: string; keys: string[]; basis: WorkBasis }> = [];
  for (const [i, line] of lines.entries()) {
    if (cited[i]) {
      const m = KEYS_SUFFIX.exec(line);
      if (!m) return null;
      out.push({ text: line.slice(0, m.index), keys: m[1]!.split(', '), basis: 'records' });
    } else {
      if (!line.startsWith(`${MODEL_STATEMENT_PREFIX} `)) return null;
      out.push({ text: line.slice(MODEL_STATEMENT_PREFIX.length + 1), keys: [], basis: 'model' });
    }
  }
  return out;
}
