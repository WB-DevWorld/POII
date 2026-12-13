// ADR-0024 §7 and §9, "Work with a model": POII's block under an answer of the second mode, from POII's own counts and
// the keys the kept statements cite; never the model's words, never a title or a file's text (the chat's text is a
// source that may be sent elsewhere, as poii-answer.ts says for the first mode). Pure.
//
// - Under an answer: the coverage line ("From your records: 4 statements. From the model: 3.", or "Nothing in this
//   answer comes from your records."; statements whose only support is an earlier chat are never counted as from your
//   records, and are counted on their own); "Not from confirmed records" when statements rest on records or sources and
//   none cites a confirmed record; the keys the statements cite with their labels and kinds (`R…` a file or an earlier
//   chat the model read, `M…` an item of a search); what the citation check removed; and what the turn read: files
//   whole and in part, requests not read, rounds.
// - With no kept statement it is the whole reply: "Nothing the model read covers this.", with the same counts.
// - A statement of the model's own (basis `model`) cites nothing and is kept, labelled on the statement itself; a
//   statement whose citations all failed is removed and counted, never kept as the model's.
import { labelWords, recordKindWords } from './retrieval.js';
import { NOT_FROM_CONFIRMED } from './poii-answer.js';
import type { AiAskItemLabel, CandidateKind } from '../../ports/ai-execution.js';

export const NOTHING_READ_COVERS_THIS = 'Nothing the model read covers this.';
export const CHECKED_AGAINST_READS = 'POII checked every citation against what was read; a statement it cannot point to is never shown.';
/** ADR-0024 §9: the same, when the answer keeps statements of the model's own. */
export const CHECKED_WITH_MODEL = 'POII checked every citation against what was read and removed those it could not find. A statement '
  + 'marked as the model\'s cites nothing: it is the model\'s own reasoning, not your records.';
export const NOTHING_FROM_RECORDS = 'Nothing in this answer comes from your records.';
export const READS_LISTED = 'Every read is listed with this turn, with what was sent.';

/** ADR-0024 §7: a citation's label in the second mode. */
export type WorkCitedLabel = AiAskItemLabel | 'earlier_answer' | 'earlier_message';

/** One cited key with one of its labels; a read of an earlier chat may be cited with both of its labels. */
export interface WorkCitedItem {
  key: string;
  label: WorkCitedLabel;
  recordKind: CandidateKind | null;
  /** What an `R…` key read: a file (attached or read) or an earlier chat. */
  read?: 'file' | 'chat';
}

export interface WorkAnswerBlock {
  /** The items the kept statements cite, each key and label once, in key order. */
  cited: WorkCitedItem[];
  statementsKept: number;
  /** Of the kept statements, those of the model's own (basis `model`). */
  statementsModel?: number;
  /** Of the kept statements, those whose only support is an earlier chat. */
  statementsEarlier?: number;
  statementsRemoved: number;
  citationsRemoved: number;
  /** The model's own `not_covered`: POII says nothing covers it whatever it removed. */
  modelNotCovered: boolean;
  /** This turn's reads (attachments included): sent whole, sent in part, not sent; and its rounds. */
  reads: { whole: number; part: number; refused: number };
  rounds: number;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const EARLIER_WORDS: Record<'earlier_answer' | 'earlier_message', string> = {
  earlier_answer: 'From an earlier answer, not a record', earlier_message: 'You wrote this in an earlier chat',
};
const citedLabelWords = (label: WorkCitedLabel) => (label === 'earlier_answer' || label === 'earlier_message' ? EARLIER_WORDS[label] : labelWords(label));

function removedLine(b: Pick<WorkAnswerBlock, 'statementsRemoved' | 'citationsRemoved'>): string | null {
  if (!b.statementsRemoved && !b.citationsRemoved) return null;
  return `POII removed ${plural(b.citationsRemoved, 'citation', 'citations')} it could not find in what was read, and `
    + `${plural(b.statementsRemoved, 'statement', 'statements')} left with no checked citation.`;
}

/** What the turn read and how many provider calls it took: counts only. */
export function readsLine(b: Pick<WorkAnswerBlock, 'reads' | 'rounds'>): string {
  const r = b.reads;
  return `Read for this answer: ${plural(r.whole, 'read sent whole', 'reads sent whole')}, ${plural(r.part, 'read sent in part', 'reads sent in part')}, `
    + `${plural(r.refused, 'request not read', 'requests not read')}, in ${plural(b.rounds, 'round', 'rounds')} with the model. ${READS_LISTED}`;
}

/**
 * ADR-0024 §9, the coverage line: "From your records: 4 statements. From the model: 3." or, when no statement rests on
 * your records, "Nothing in this answer comes from your records." Statements resting only on earlier chats (§7) are
 * counted on their own, never as from your records.
 */
export function coverageLine(b: Pick<WorkAnswerBlock, 'statementsKept' | 'statementsModel' | 'statementsEarlier'>): string {
  const model = b.statementsModel ?? 0;
  const earlier = b.statementsEarlier ?? 0;
  const records = b.statementsKept - model - earlier;
  const earlierPart = earlier ? ` From earlier chats: ${earlier}.` : '';
  if (records > 0) return `From your records: ${plural(records, 'statement', 'statements')}. From the model: ${model}.${earlierPart}`;
  return `${NOTHING_FROM_RECORDS}${model ? ` From the model: ${model}.` : ''}${earlierPart}`;
}

const citedLine = (c: WorkCitedItem) => {
  const kind = c.recordKind ? `${recordKindWords(c.recordKind)} record`
    : c.key.startsWith('R') ? (c.read === 'chat' ? 'Earlier chat read' : 'File read') : 'Passage';
  return `${c.key} · ${citedLabelWords(c.label)} · ${kind}`;
};

/** POII's block under an answer of the second mode (see the top of this file). */
export function workAnswerBlock(b: WorkAnswerBlock): { text: string; nothingCovers: boolean } {
  const removed = removedLine(b);
  if (!b.statementsKept) {
    const parts = [NOTHING_READ_COVERS_THIS];
    if (!b.modelNotCovered && removed) parts.push(removed);
    parts.push(readsLine(b));
    return { text: parts.join('\n\n'), nothingCovers: true };
  }
  const model = b.statementsModel ?? 0;
  const records = b.statementsKept - model - (b.statementsEarlier ?? 0);
  const parts: string[] = [coverageLine(b)];
  if (records > 0 && !b.cited.some(c => c.label === 'confirmed')) {
    const drew = { replaced: 0, candidate: 0, source: 0, earlier: 0 };
    for (const c of b.cited) {
      if (c.label === 'earlier_answer' || c.label === 'earlier_message') drew.earlier++;
      else if (c.label !== 'confirmed') drew[c.label]++;
    }
    const what = [
      drew.replaced ? plural(drew.replaced, 'replaced record', 'replaced records') : null,
      drew.candidate ? plural(drew.candidate, 'record awaiting review', 'records awaiting review') : null,
      drew.source ? plural(drew.source, 'passage or file from a source', 'passages or files from sources') : null,
      drew.earlier ? plural(drew.earlier, 'passage of an earlier chat', 'passages of earlier chats') : null,
    ].filter((x): x is string => !!x).join(', ');
    parts.push(`${NOT_FROM_CONFIRMED} This answer draws on ${what}.`);
  }
  if (b.cited.length) parts.push(`Cited:\n${b.cited.map(citedLine).join('\n')}`);
  const checked = model ? CHECKED_WITH_MODEL : CHECKED_AGAINST_READS;
  parts.push(removed ? `${checked}\n${removed}` : checked);
  parts.push(readsLine(b));
  return { text: parts.join('\n\n'), nothingCovers: false };
}
