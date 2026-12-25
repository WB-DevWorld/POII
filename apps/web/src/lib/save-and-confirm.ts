// "Save and confirm" (components/SaveAndConfirm.tsx): what happens after the record is saved. Kept apart from the
// action so that every ending is tested (test/save-and-confirm.test.ts).
import type { RecordDetail } from '@poii/contracts';
import { toProblem } from './api';

/** The notice when the record was saved and the confirmation did not go through (lib/notices.ts). */
export type NotConfirmed = 'saved-not-confirmed' | 'saved-confirm-not-allowed';

/**
 * Confirms a record that was just saved. It never throws: the record exists by now, so a failure must lead the person
 * to it, not back to a form that would save it again. A record that is confirmed already (the same send repeated after
 * its answer was lost) is left as it is, and after a failure it is read once more, because the confirmation may have
 * gone through with only the answer lost.
 */
export async function confirmSaved(
  saved: RecordDetail,
  { confirm, read }: { confirm: (id: string) => Promise<RecordDetail>; read: (id: string) => Promise<RecordDetail> },
): Promise<{ record: RecordDetail; failed: NotConfirmed | null }> {
  if (saved.reviewState === 'confirmed') return { record: saved, failed: null };
  try {
    return { record: await confirm(saved.id), failed: null };
  } catch (error) {
    const now = await read(saved.id).catch(() => null);
    if (now?.reviewState === 'confirmed') return { record: now, failed: null };
    return { record: now ?? saved, failed: toProblem(error).status === 403 ? 'saved-confirm-not-allowed' : 'saved-not-confirmed' };
  }
}
