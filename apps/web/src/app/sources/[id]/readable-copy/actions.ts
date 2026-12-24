'use server';

// ADR-0023 §8: asks the API for a new readable copy of a conversation from its raw export (lib/readable-copy.ts). The
// API checks everything and starts a background job; this page then follows it. A refusal comes back to the form in
// plain words (ProblemNotice, readableCopyProblem): readable_copy_current, raw_export_not_held, original_missing and the rest.
import { redirect } from 'next/navigation';
import type { RevisionFromOriginalResponse } from '@poii/contracts';
import type { ActionState } from '@/lib/action-state';
import { apiJson, toProblem } from '@/lib/api';
import { backView, readableCopyJobHref, readableCopyProblem } from '@/lib/readable-copy';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function makeReadableCopyAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  let next: string;
  try {
    const sourceId = String(fd.get('sourceId') ?? '');
    if (!ID.test(sourceId)) throw new Error('Missing sourceId');
    const { jobId } = await apiJson<RevisionFromOriginalResponse>(`/v1/sources/${sourceId}/revisions/from-original`, { method: 'POST', body: {} });
    next = readableCopyJobHref(sourceId, jobId, backView(String(fd.get('view') ?? '')));
  } catch (error) {
    return { ok: false, problem: readableCopyProblem(toProblem(error)) };
  }
  redirect(next);
}
