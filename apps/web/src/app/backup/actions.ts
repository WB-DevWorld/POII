'use server';

// The Backup page's one server action: start the `backup.create` job, then show its progress on the page.
import { redirect } from 'next/navigation';
import type { JobView } from '@poii/contracts';
import type { ActionState } from '@/lib/action-state';
import { apiJson, toProblem } from '@/lib/api';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Removes one backup's file from this install's storage; the record that it was made stays (ADR-0015 §8). */
export async function removeBackupFileAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const id = String(fd.get('backupId') ?? '');
  if (!ID.test(id)) return { ok: false, problem: { code: 'invalid_input', message: 'Reload the page and choose the backup again.' } };
  try {
    await apiJson(`/v1/backups/${id}/file`, { method: 'DELETE' });
  } catch (error) {
    return { ok: false, problem: toProblem(error) };
  }
  redirect('/backup?removed=1#backups');
}

export async function startBackupAction(_state: ActionState, _fd: FormData): Promise<ActionState> {
  let job: JobView;
  try {
    job = await apiJson<JobView>('/v1/backups', { method: 'POST', body: {} });
  } catch (error) {
    return { ok: false, problem: toProblem(error) };
  }
  redirect(`/backup?job=${job.id}`);
}
