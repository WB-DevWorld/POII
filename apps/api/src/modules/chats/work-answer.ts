// ADR-0024 §9, "Work with a model": POII's block under an answer of the second mode, from POII's own counts and the keys
// the kept statements cite; never the model's words, never a title or a file's text (the chat's text is a source that
// may be sent elsewhere, as poii-answer.ts says for the first mode). Pure.
//
// - Under an answer: "Not from confirmed records" when no checked citation is to a confirmed record, the keys the
//   statements cite with their labels and kinds (`R…` a file the model read, `M…` an item of a search), what the
//   citation check removed, and what the turn read: files whole and in part, requests not read, rounds.
// - With no kept statement it is the whole reply: "Nothing the model read covers this.", with the same counts.
// Basis `model` (a statement of the model's own, kept and labelled) and the citation labels of earlier chats come with
// ADR-0024 §15 PR 5; until then a statement with no checked citation is removed and counted, as in the first mode.
import { labelWords, recordKindWords } from './retrieval.js';
import { NOT_FROM_CONFIRMED, type CitedItem } from './poii-answer.js';

export const NOTHING_READ_COVERS_THIS = 'Nothing the model read covers this.';
export const CHECKED_AGAINST_READS = 'POII checked every citation against what was read; a statement it cannot point to is never shown.';
export const READS_LISTED = 'Every read is listed with this turn, with what was sent.';

export interface WorkAnswerBlock {
  /** The items the kept statements cite, each once, in key order. */
  cited: CitedItem[];
  statementsKept: number;
  statementsRemoved: number;
  citationsRemoved: number;
  /** The model's own `not_covered`: POII says nothing covers it whatever it removed. */
  modelNotCovered: boolean;
  /** This turn's reads (attachments included): sent whole, sent in part, not sent; and its rounds. */
  reads: { whole: number; part: number; refused: number };
  rounds: number;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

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

const citedLine = (c: CitedItem) => `${c.key} · ${labelWords(c.label)} · ${c.recordKind ? `${recordKindWords(c.recordKind)} record` : c.key.startsWith('R') ? 'File read' : 'Passage'}`;

/** POII's block under an answer of the second mode (see the top of this file). */
export function workAnswerBlock(b: WorkAnswerBlock): { text: string; nothingCovers: boolean } {
  const removed = removedLine(b);
  if (!b.statementsKept) {
    const parts = [NOTHING_READ_COVERS_THIS];
    if (!b.modelNotCovered && removed) parts.push(removed);
    parts.push(readsLine(b));
    return { text: parts.join('\n\n'), nothingCovers: true };
  }
  const parts: string[] = [];
  if (!b.cited.some(c => c.label === 'confirmed')) {
    const drew = { replaced: 0, candidate: 0, source: 0 };
    for (const c of b.cited) if (c.label !== 'confirmed') drew[c.label]++;
    const what = [
      drew.replaced ? plural(drew.replaced, 'replaced record', 'replaced records') : null,
      drew.candidate ? plural(drew.candidate, 'record awaiting review', 'records awaiting review') : null,
      drew.source ? plural(drew.source, 'passage or file from a source', 'passages or files from sources') : null,
    ].filter((x): x is string => !!x).join(', ');
    parts.push(`${NOT_FROM_CONFIRMED} This answer draws on ${what}.`);
  }
  parts.push(`Cited:\n${b.cited.map(citedLine).join('\n')}`);
  parts.push(removed ? `${CHECKED_AGAINST_READS}\n${removed}` : CHECKED_AGAINST_READS);
  parts.push(readsLine(b));
  return { text: parts.join('\n\n'), nothingCovers: false };
}
