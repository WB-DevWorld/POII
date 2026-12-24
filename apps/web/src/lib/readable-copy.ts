// ADR-0023 §8, "a new readable copy is made from it only when a person asks" (docs/conversation-import.md, "The
// readable copy can be made again"). When the importer that made a conversation's readable copy has a newer version,
// the Reader's raw export bar offers to make the copy again; a page says what happens before anything does
// (app/sources/[id]/readable-copy), and its button asks the API (`POST /v1/sources/:id/revisions/from-original`),
// which makes it in the background. Everything here is pure, so it is unit-tested in test/readable-copy.test.ts.
import type { AnchorResult, ReadingPageView, RevisionFromOriginalResult, TextMadeBy } from '@poii/contracts';
import { rawExportState, viewParam, type ReaderView } from './raw-views';

/** The importer version that made the readable copy being read, and the one POII runs now. */
export type ReadableAgain = { name: string; from: number; to: number };

/**
 * Whether a new readable copy can be asked for: the raw export is held, and the readable copy was made by an older
 * version of the importer than the one POII runs now (`textMadeBy`, its `currentVersion`).
 */
export function readableAgain(textMadeBy: TextMadeBy | null | undefined, held: boolean): ReadableAgain | null {
  if (!held || !textMadeBy || textMadeBy.currentVersion === undefined || textMadeBy.currentVersion <= textMadeBy.version) return null;
  return { name: textMadeBy.name, from: textMadeBy.version, to: textMadeBy.currentVersion };
}

/**
 * Whether the Reader offers a new readable copy: as readableAgain, for the version being read, and only when it is the
 * current one. An earlier version is not offered: the new copy is always made from the current version's raw export.
 */
export function readableAgainOf(view: Pick<ReadingPageView, 'source' | 'revision'>): ReadableAgain | null {
  if (!view.revision.isCurrent) return null;
  return readableAgain(view.revision.textMadeBy, rawExportState(view) === 'held');
}

/** The page that asks first. */
export const readableCopyPath = (sourceId: string) => `/sources/${encodeURIComponent(sourceId)}/readable-copy`;

/** `?view=` carried from the Reader to that page and back, so Cancel and "Read it" return to the same view. */
export function backView(value: string | string[] | undefined): ReaderView | undefined {
  const view = viewParam(Array.isArray(value) ? value[0] : value);
  return view === 'read' ? undefined : view;
}

/** The Reader of the source, in a view other than Read when one is given. */
export function readerHref(sourceId: string, view?: ReaderView): string {
  return `/sources/${encodeURIComponent(sourceId)}/read${view && view !== 'read' ? `?view=${view}` : ''}`;
}

/** That page with a job to follow, and the view to return to. */
export function readableCopyJobHref(sourceId: string, jobId: string, view?: ReaderView): string {
  const query = new URLSearchParams({ job: jobId });
  if (view && view !== 'read') query.set('view', view);
  return `${readableCopyPath(sourceId)}?${query.toString()}`;
}

/**
 * How the marks re-anchored on the new copy (`result.reanchored`), as the anchor results they had (anchorResultTerms:
 * Passage unchanged, Passage moved, Passage not found), the ones with none left out. Empty when there were no marks.
 */
export function reanchoredRows(reanchored: RevisionFromOriginalResult['reanchored']): Array<{ code: AnchorResult; count: number }> {
  const order: AnchorResult[] = ['exact', 'moved', 'lost'];
  return order.map(code => ({ code, count: reanchored[code] })).filter(row => row.count > 0);
}

/** "1 mark", "3 marks". */
export const marksCount = (n: number) => `${n} ${n === 1 ? 'mark' : 'marks'}`;

/** What a refusal or a stopped job means and what to do, by the API's code. Said here, on the server, not in `explainCode`. */
const PROBLEMS: Readonly<Record<string, string>> = {
  readable_copy_current: 'This readable copy was already made by the importer POII runs now, so there is nothing to make again. Nothing was changed.',
  raw_export_not_held: 'POII does not hold the raw export of this version, so a new readable copy cannot be made from it. Nothing was changed.',
  not_a_conversation_import: 'This source was not brought in from a ChatGPT or Claude export, so it has no raw export to read again. Nothing was changed.',
  original_missing: 'POII has a record of the raw export, but its bytes are missing from storage. Nothing was made from it and nothing was changed.',
  original_changed: 'The stored raw export is no longer the one POII kept: its bytes changed. Nothing was made from it and nothing was changed.',
  original_unreadable: 'The current importer could not read this raw export, so no new readable copy was made. Nothing was changed.',
  revision_content_exists: 'This text is already an earlier version of the source, so no new version was made. Nothing was changed.',
  revision_changed: 'This source got a newer version while the new readable copy was being made, so nothing was made. Read the newest version and ask again if you still want it.',
};

/** The problem with its plain words, when it is one of this page's own; any other as it came (ProblemNotice has words for it). */
export function readableCopyProblem<P extends { code: string; message: string }>(problem: P): P & { plain?: string } {
  return Object.hasOwn(PROBLEMS, problem.code) ? { ...problem, plain: PROBLEMS[problem.code] } : problem;
}
