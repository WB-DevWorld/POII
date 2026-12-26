// The words of a record itself: its kind, review, stage, times, and who said or confirmed it (ADR-0014, docs/glossary.md).
// Part of lib/labels.ts, which gives these out again, so a page may read either. They are in a file of their own because
// the Reader's forms run in the browser: a client component that needs only these imports them from here, and its page
// does not download the words of every other form (docs/quality/page-budgets.md, page weight).
import type { ActorKind, Authority, LifecycleStatus, RecordKind, ReviewState, StatedRole, StatementMode, TimeStatus } from '@poii/contracts';

export type Term = { label: string; meaning: string };

/** Must name every code of the contract and nothing else, so `tsc` fails when the contract gains a code without a label. */
export type Vocabulary<C extends string> = Record<C, Term>;

export const recordKindTerms: Vocabulary<RecordKind> = {
  fact: { label: 'Fact', meaning: 'Something that is or was true.' },
  requirement: { label: 'Requirement', meaning: 'Something that must be true or must be done.' },
  decision: { label: 'Decision', meaning: 'A choice that was made.' },
  question: { label: 'Open question', meaning: 'Something not yet answered or decided.' },
};

/**
 * A shape for each kind, shown beside its word and in its colour, so a kind never depends on colour alone (the
 * reading-first sketches: "kind is shown by word, shape and colour together"). Decorative: always aria-hidden.
 */
export const recordKindShapes: Record<RecordKind, string> = { decision: '◆', requirement: '■', fact: '●', question: '▲' };

/** The kinds counted in a heading ("Decisions · 3"). */
export const recordKindPlurals: Record<RecordKind, string> = {
  fact: 'Facts',
  requirement: 'Requirements',
  decision: 'Decisions',
  question: 'Open questions',
};

/** The shape for a kind; a code this table does not know gets none. */
export function shapeOf(kind: string): string {
  return (recordKindShapes as Record<string, string>)[kind] ?? '';
}

export const reviewStateTerms: Vocabulary<ReviewState> = {
  candidate: {
    label: 'Awaiting review',
    meaning: 'Saved, but nobody with authority has confirmed it yet. Agents and exports treat it as unconfirmed.',
  },
  confirmed: { label: 'Confirmed', meaning: 'A person with authority confirmed it. The confirmation is recorded with name and time.' },
  rejected: { label: 'Rejected', meaning: 'A person with authority rejected it, with a reason. It is kept for history.' },
};

export const lifecycleStatusTerms: Vocabulary<LifecycleStatus> = {
  proposed: { label: 'Proposed', meaning: 'Suggested, not decided.' },
  decided: { label: 'Decided', meaning: 'Agreed, not yet carried out.' },
  implemented: { label: 'Implemented', meaning: 'Carried out or put in place.' },
  observed: { label: 'Seen in practice', meaning: 'Someone saw it to be true in reality, at the observed time.' },
  unknown: { label: 'Stage not known', meaning: 'Nobody has said where it stands. Not the same as "no".' },
};

export const statedRoleTerms: Vocabulary<StatedRole> = {
  owner: { label: 'Owner', meaning: 'The workspace owner said it.' },
  assistant: { label: 'AI assistant', meaning: 'An AI assistant said or wrote it. Never counts as the owner speaking.' },
  third_party: { label: 'Someone else', meaning: 'A person other than the owner said it, such as a colleague or supplier.' },
  unknown: { label: 'Role not known', meaning: 'It is not recorded in which role it was said.' },
};

export const statementModeTerms: Vocabulary<StatementMode> = {
  quoted: { label: 'Exact quote', meaning: 'The words are quoted exactly from the source.' },
  pasted: { label: 'Pasted text', meaning: 'Text pasted in as it was, for example from a chat.' },
  paraphrased: { label: 'In other words', meaning: 'A summary or paraphrase of what the source says.' },
  ai_extracted: { label: 'Drafted by AI', meaning: 'An AI drafted it from the source. It stays awaiting review until a person confirms it.' },
};

export const timeStatusTerms: Vocabulary<TimeStatus> = {
  known: { label: 'Known', meaning: 'The time is known and recorded.' },
  unknown: { label: 'Not known', meaning: 'Nobody has recorded the time. Not the same as "never".' },
  not_applicable: { label: 'Not applicable', meaning: 'A time does not make sense for this record.' },
  conflicting: { label: 'Sources disagree', meaning: 'Sources give different times. Each competing value is listed.' },
};

export const actorKindTerms: Vocabulary<ActorKind> = {
  person: { label: 'Person', meaning: 'A human.' },
  ai_assistant: { label: 'AI assistant', meaning: 'An AI assistant such as ChatGPT or Claude.' },
  agent_token: { label: 'Agent with a token', meaning: 'A program or AI agent using an access token.' },
  system: { label: 'POII itself', meaning: 'A change POII made on its own, such as re-anchoring a passage.' },
};

export const authorityTerms: Vocabulary<Authority> = {
  owner: { label: 'owner', meaning: 'The workspace owner, who can confirm anything.' },
  delegated: { label: 'delegated', meaning: 'Someone the owner gave authority to confirm.' },
};

/** The label for a code; an unknown code is shown as it is, so nothing is ever hidden. */
export function labelOf(terms: Record<string, Term>, code: string | null | undefined): string {
  if (!code) return '';
  return terms[code]?.label ?? code.replace(/_/g, ' ');
}

/** Tooltip text: what the word means, plus the code the API and agents use. */
export function codeTitle(terms: Record<string, Term>, code: string | null | undefined): string | undefined {
  if (!code) return undefined;
  const meaning = terms[code]?.meaning;
  return meaning ? `${meaning} (code: ${code})` : `code: ${code}`;
}
