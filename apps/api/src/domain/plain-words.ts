// Plain words that context packs and agent instruction files add next to POII's codes (ADR-0014).
// The codes are never replaced or removed: agents and programs keep reading them. These words are the same as
// the web app's labels (apps/web/src/lib/labels.ts); test/plain-words.test.ts checks them against docs/glossary.md.
import type { AnchorResult, LifecycleStatus, Place, RecordKind, ReviewState, StatedRole, StatementMode } from '@poii/contracts';

export const recordKindWords: Record<RecordKind, string> = {
  fact: 'Fact',
  requirement: 'Requirement',
  decision: 'Decision',
  question: 'Open question',
};

export const reviewStateWords: Record<ReviewState, string> = {
  candidate: 'Awaiting review',
  confirmed: 'Confirmed',
  rejected: 'Rejected',
};

export const lifecycleStatusWords: Record<LifecycleStatus, string> = {
  proposed: 'Proposed',
  decided: 'Decided',
  implemented: 'Implemented',
  observed: 'Seen in practice',
  unknown: 'Stage not known',
};

export const statedRoleWords: Record<StatedRole, string> = {
  owner: 'Owner',
  assistant: 'AI assistant',
  third_party: 'Someone else',
  unknown: 'Role not known',
};

export const statementModeWords: Record<StatementMode, string> = {
  quoted: 'Exact quote',
  pasted: 'Pasted text',
  paraphrased: 'In other words',
  ai_extracted: 'Drafted by AI',
};

export const anchorResultWords: Record<AnchorResult, string> = {
  exact: 'Passage unchanged',
  moved: 'Passage moved',
  lost: 'Passage not found',
};

export const stalenessWords: Record<'observed' | 'stale' | 'unknown', string> = {
  observed: 'Recently seen',
  stale: 'Not seen lately',
  unknown: 'Never checked',
};

/** Every vocabulary above with its code, for the glossary check. */
export const plainWordTables: Record<string, string>[] = [
  recordKindWords,
  reviewStateWords,
  lifecycleStatusWords,
  statedRoleWords,
  statementModeWords,
  anchorResultWords,
  stalenessWords,
];

const word = (table: Record<string, string>, value: string | null | undefined) =>
  value ? (table[value] ?? value.replace(/_/g, ' ')) : 'not recorded';

/** "Decision, confirmed; stage: Decided; still current." Never replaces the coded line it follows. */
export function plainRecordLine(r: { kind: string; reviewState: string; lifecycleStatus: string; current: boolean }): string {
  const review = r.reviewState === 'candidate' ? 'awaiting review (not confirmed, treat as unconfirmed)' : word(reviewStateWords, r.reviewState).toLowerCase();
  const current = r.current ? 'still current' : 'not current (replaced or rejected)';
  return `${word(recordKindWords, r.kind)}, ${review}; stage: ${word(lifecycleStatusWords, r.lifecycleStatus)}; ${current}.`;
}

export const roleWord = (role: string) => word(statedRoleWords, role);
export const modeWord = (mode: string) => word(statementModeWords, mode);
export const anchorWord = (result: string) => word(anchorResultWords, result);
export const stalenessWord = (label: string) => word(stalenessWords, label);
export const kindWord = (kind: string) => word(recordKindWords, kind);
export const stageWord = (status: string) => word(lifecycleStatusWords, status);

/** Public glossary of the words and codes. The POII repository is public. */
export const GLOSSARY_URL = 'https://github.com/WB-DevWorld/POII/blob/main/docs/glossary.md';

/** A sheet's name or a heading's words on one line: they are text from the file, never a line of POII's own. */
const oneLine = (name: string) => name.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').trim();
const fromTo = (one: string, many: string, p: { from: number; to: number }) => (p.from === p.to ? `${one} ${p.from}` : `${many} ${p.from} to ${p.to}`);

/**
 * ADR-0025 §3: where a passage of a file lies, as people read it: "page 4", "pages 4 to 5", "sheet Prices, B2:D9",
 * "slide 7", "slide 7, notes", "paragraph 12, under 'Pricing'". The same words as the web app's citations.
 */
export function placeWords(place: Place): string {
  switch (place.kind) {
    case 'page': return fromTo('page', 'pages', place);
    case 'sheet': return `sheet ${oneLine(place.sheet)}, ${place.range}`;
    case 'slide': return `${fromTo('slide', 'slides', place)}${place.notes ? ', notes' : ''}`;
    case 'paragraph': return `${fromTo('paragraph', 'paragraphs', place)}${place.heading ? `, under '${oneLine(place.heading)}'` : ''}`;
  }
}
