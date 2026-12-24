// How many sources have passages not organised yet (ADR-0021 §2, §3): the count the review queue, Files and folders and
// the Reader show next to "Suggest labels and folders", read from `GET /v1/ai/organise/pending`. Plain functions with no
// 'use client', unit-tested in test/organise-pending.test.ts; only types come from @poii/contracts (the most sources one
// run takes, and the most a list is read to, are handed in by the component that shows the words).
//
// AI is never asked by itself: new arrivals wait until a person asks, so these places say how many wait, with the button
// next to the count. The API reads a list exactly as a run takes it: a folder with the folders inside it, a project with
// its folders, and archived sources too (a run takes them; Files and folders' "Active only" filter does not narrow it),
// to the newest 10,000 a run reads. The words say so where the list on screen shows less. In the Reader the count is
// of the one source: whether it has anything new. A count sends nothing. A never-send source is counted as a number
// and nothing more: no title, no id. When the API cannot answer, no count is shown: never a guess.
import type { MeResponse, OrganisePending, OrganisePendingFrom } from '@poii/contracts';
import { fromParam } from '../app/ai/organise/logic';
import type { FilesArchived } from './files';

/** The API path of the count. */
export const PENDING_API = '/v1/ai/organise/pending';

/**
 * Who sees a list's "Suggest labels and folders" and its count: a person who may spend on AI (`ai_execute`, who alone
 * starts a run), while AI is on.
 */
export function mayOrganise(me: Pick<MeResponse, 'aiEnabled' | 'allowed'> | null | undefined): boolean {
  return !!me?.aiEnabled && (me.allowed?.includes('ai_execute') ?? false);
}

/**
 * The count for a list, written as the organising page's address writes it (`?from=folder:<id>`), or for one source
 * (`source:<id>`, the Reader's: a run takes one source by its id, so the organising page has no `from` for it).
 */
export function pendingApiPath(from: OrganisePendingFrom): string {
  return `${PENDING_API}?from=${encodeURIComponent(from.kind === 'source' ? `source:${from.id}` : fromParam(from))}`;
}

/** Every source the list holds, as a run's list reads it: still to do, marked never send to AI, and with nothing new. */
export const listedCount = (p: OrganisePending): number => p.sources + p.neverSend + p.nothingNew;

/**
 * Where the count was taken, for its words: Files and folders (`files`: a folder, a project or the saved view "Not in a
 * folder yet"), what an import batch brought in (`import_batch`: its page, or the review walk through it), or one source
 * (`source`: the Reader). What the
 * count takes that the list on screen does not show: `folders`, the folders inside a folder, or what is filed in a
 * project's folders while the project shows only what is in none of them; `archived`, Files and folders' filter, while
 * the list shows only active or only archived sources (the count takes both, as a run does).
 */
export type PendingPlace = {
  kind: 'files' | 'import_batch' | 'source';
  folders?: 'inside_folder' | 'in_project';
  archived?: FilesArchived;
};

/** A number as the words write it: 10,000. */
export const num = (n: number): string => n.toLocaleString('en-US');

const where = (place: PendingPlace): string => (place.kind === 'import_batch' ? 'brought in' : 'here');

/**
 * The count in words. `lead`: "12 sources here have passages not organised yet." (ADR-0021 §2), or "No source here has
 * …"; "brought in" for an import batch. `rest`: what the list also holds, which a run leaves out, and how much one run
 * takes, in the organising page's words ("26 with nothing new; 2 marked never send to AI, left out; 40 more than one
 * run takes, for a later run."), then what the count takes that the list on screen does not show, and, past the most a
 * list is read to, that it counts only those. Empty when nothing. `runMax`: the most sources one run takes
 * (ORGANISE_RUN_MAX_SOURCES); `fromMax`: the most a list is read to (ORGANISE_FROM_MAX_SOURCES). One source (the
 * Reader): whether it has anything new, in a sentence of its own.
 */
export function pendingWords(p: OrganisePending, place: PendingPlace, runMax: number, fromMax: number): { lead: string; rest: string } {
  if (place.kind === 'source') return sourceWords(p);
  const lead = p.sources === 0
    ? `No source ${where(place)} has passages not organised yet.`
    : `${p.sources === 1 ? '1 source' : `${num(p.sources)} sources`} ${where(place)} ${p.sources === 1 ? 'has' : 'have'} passages not organised yet.`;
  const parts = [
    ...(p.nothingNew ? [`${num(p.nothingNew)} with nothing new`] : []),
    ...(p.neverSend ? [`${num(p.neverSend)} marked never send to AI, left out`] : []),
    ...(p.sources > runMax ? [`${num(p.sources - runMax)} more than one run takes, for a later run`] : []),
  ];
  const takes = [
    ...(place.folders === 'inside_folder' ? ['This counts the folders inside this one too.'] : []),
    ...(place.folders === 'in_project' ? ['This counts what is filed in its folders too.'] : []),
    ...(place.archived === 'active' ? ['It counts archived sources too, as a run takes them; the list below shows active ones only.'] : []),
    ...(place.archived === 'archived' ? ['It counts sources in use too, as a run takes them; the list below shows archived ones only.'] : []),
    ...(p.limited
      ? [place.kind === 'import_batch'
        ? `A run reads the first ${num(fromMax)} items brought in, so this counts those.`
        : `A run reads the newest ${num(fromMax)} sources here, so this counts those.`]
      : []),
  ];
  return { lead, rest: [...(parts.length ? [`${parts.join('; ')}.`] : []), ...takes].join(' ') };
}

/** One source's count (the Reader): still to do, marked never send to AI, or nothing new. */
function sourceWords(p: OrganisePending): { lead: string; rest: string } {
  if (p.sources) return { lead: 'This source has passages not organised yet.', rest: '' };
  if (p.neverSend) return { lead: 'This source is marked never send to AI.', rest: 'Nothing in it is sent.' };
  return { lead: 'This source has nothing new to organise.', rest: 'Everything in it was organised before, or it has no text.' };
}
