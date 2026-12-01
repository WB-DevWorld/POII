'use server';

// Server actions of the import library (ADR-0015 §4). Kept apart from app/actions.ts.
import { redirect } from 'next/navigation';
import { ImportDecision, type ImportReviewView } from '@poii/contracts';
import type { ActionState } from '@/lib/action-state';
import { apiJson, toProblem } from '@/lib/api';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const id = (fd: FormData, name: string) => {
  const value = String(fd.get(name) ?? '');
  if (!ID.test(value)) throw new Error(`Missing ${name}`);
  return value;
};
const fail = (error: unknown): ActionState => ({ ok: false, problem: toProblem(error) });
const invalid = (message: string): ActionState => ({ ok: false, problem: { code: 'validation_failed', message, status: 400 } });

/** The filter a page is showing, carried in hidden fields, so "all matching" means what the person sees. */
function filterFrom(fd: FormData) {
  const filter: Record<string, string> = {};
  for (const key of ['q', 'project', 'from', 'to', 'decision', 'state', 'kind', 'importStatus']) {
    const value = String(fd.get(`f_${key}`) ?? '').trim();
    if (value) filter[key] = value;
  }
  return filter;
}

/** Marks the ticked items, or every item matching the page's filter ("all matching"). */
export async function decideAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  let batchId: string;
  let back: string;
  try {
    batchId = id(fd, 'batchId');
    // The clicked button says both: "selected:bring_in", "all:skip" …
    const [scope, chosen] = String(fd.get('do') ?? '').split(':');
    const decision = ImportDecision.parse(chosen);
    const itemIds = fd.getAll('itemId').map(String).filter(v => ID.test(v));
    if (scope === 'selected' && !itemIds.length) return invalid('Tick the items first, or choose "all matching".');
    const body = scope === 'all' ? { decision, filter: filterFrom(fd) } : { decision, itemIds };
    const result = await apiJson<{ changed: number }>(`/v1/import-batches/${batchId}/decisions`, { method: 'POST', body });
    // Back to the page the person was on, which is always this batch's page.
    const from = String(fd.get('back') ?? '');
    back = from.startsWith(`/imports/library/${batchId}`) && !from.includes('//') ? from : `/imports/library/${batchId}`;
    back = `${back.replace(/[?&]changed=\d+/, '')}${back.includes('?') ? '&' : '?'}changed=${result.changed}`;
  } catch (error) {
    return fail(error);
  }
  redirect(back);
}

/** One item, from its own page: mark it, then show the next one. */
export async function decideOneAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  let next: string;
  try {
    const batchId = id(fd, 'batchId');
    const itemId = id(fd, 'itemId');
    const decision = ImportDecision.parse(fd.get('decision'));
    await apiJson(`/v1/import-batches/${batchId}/decisions`, { method: 'POST', body: { decision, itemIds: [itemId] } });
    const after = String(fd.get('nextItemId') ?? '');
    next = ID.test(after) ? `/imports/library/${batchId}/items/${after}` : `/imports/library/${batchId}/items/${itemId}`;
  } catch (error) {
    return fail(error);
  }
  redirect(next);
}

/** Starts importing every item marked "bring in" that is not imported yet. */
export async function importAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  let batchId: string;
  let jobId: string;
  try {
    batchId = id(fd, 'batchId');
    const result = await apiJson<{ jobId: string; queued: number }>(`/v1/import-batches/${batchId}/import`, {
      method: 'POST', body: { aiAllowed: fd.get('neverSendToAi') !== 'on' },
    });
    jobId = result.jobId;
  } catch (error) {
    return fail(error);
  }
  redirect(`/imports/library/${batchId}?importJob=${jobId}`);
}

/** In the review queue: this one is done; open the next imported item, or the batch when none is left. */
export async function reviewedAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  let next: string;
  try {
    const batchId = id(fd, 'batchId');
    const itemId = id(fd, 'itemId');
    const review = await apiJson<ImportReviewView>(`/v1/import-batches/${batchId}/items/${itemId}/reviewed`, { method: 'POST', body: {} });
    next = review.next?.sourceId
      ? `/sources/${review.next.sourceId}/read?review=${batchId}`
      : `/imports/library/${batchId}?reviewed=all`;
  } catch (error) {
    return fail(error);
  }
  redirect(next);
}

/** An export project's own id: ChatGPT "g-p-…", a Claude project uuid. Only plain id characters. */
const EXPORT_PROJECT = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;

/**
 * ADR-0015 §5: the ticked export projects become POII projects (or go into the one chosen for each). Their conversations
 * are filed there by a rule, now and when more arrive from them. A person with authority decides; the API says so
 * plainly otherwise.
 */
export async function acceptProjectsAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  let back: string;
  try {
    const batchId = id(fd, 'batchId');
    const accept = [...new Set(fd.getAll('accept').map(String))].filter(v => EXPORT_PROJECT.test(v)).map(exportProjectId => {
      const into = String(fd.get(`into:${exportProjectId}`) ?? '');
      return ID.test(into) ? { exportProjectId, projectId: into } : { exportProjectId };
    });
    if (!accept.length) return invalid('Tick the projects to bring into Files and folders first.');
    const result = await apiJson<{ projects: Array<{ created: boolean }>; filed: number }>(`/v1/import-batches/${batchId}/projects`, {
      method: 'POST', body: { accept },
    });
    const made = result.projects.filter(p => p.created).length;
    back = `/imports/library/${batchId}?accepted=${result.projects.length}&made=${made}&filed=${result.filed}#export-projects`;
  } catch (error) {
    return fail(error);
  }
  redirect(back);
}
