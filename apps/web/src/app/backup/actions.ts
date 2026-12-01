'use server';

// The Backup page's one server action: start the `backup.create` job, then show its progress on the page.
import { redirect } from 'next/navigation';
import type { JobView } from '@poii/contracts';
import type { ActionState } from '@/lib/action-state';
import { apiJson, toProblem } from '@/lib/api';

export async function startBackupAction(_state: ActionState, _fd: FormData): Promise<ActionState> {
  let job: JobView;
  try {
    job = await apiJson<JobView>('/v1/backups', { method: 'POST', body: {} });
  } catch (error) {
    return { ok: false, problem: toProblem(error) };
  }
  redirect(`/backup?job=${job.id}`);
}
