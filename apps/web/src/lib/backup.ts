// Pure helpers for the Backup page: sizes, what a backup holds, and the words a finished restore is reported in.
import type { BackupView, JobView } from '@poii/contracts';

/** "980 bytes", "12.4 KB", "3.1 MB", "1.20 GB" (1 KB = 1024 bytes). */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return 'size not recorded';
  if (bytes < 1024) return `${bytes} bytes`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(unit >= 2 ? 2 : 1)} ${units[unit]}`;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "3 sources, 9 records, 7 confirmations" from a backup's counts. */
export function holdsLine(counts: Record<string, number>): string {
  return [
    plural(counts.sources ?? 0, 'source', 'sources'),
    plural(counts.records ?? 0, 'record', 'records'),
    plural(counts.approvals ?? 0, 'confirmation', 'confirmations'),
  ].join(', ');
}

/** "current format (.ndjson.gz)" or "older format (.json)". */
export function formatLabel(backup: Pick<BackupView, 'formatVersion'>): string {
  return backup.formatVersion >= 2 ? 'current format (.ndjson.gz)' : 'older format (.json)';
}

/** The message a finished restore shows: the workspace and every count, as the API reported them. */
export function restoreMessage(result: { workspaceId: string; restored: Record<string, number>; alreadyRestored?: boolean }): string {
  const parts = Object.entries(result.restored).map(([key, n]) => `${n} ${key}`);
  const head = result.alreadyRestored
    ? `This backup was already restored into workspace ${result.workspaceId}; nothing changed`
    : `Restore finished into workspace ${result.workspaceId}`;
  return `${head}: ${parts.join(', ')}.`;
}

/** An encrypted backup from the scheduled runner (`….ndjson.gz.age`): it has to be decrypted before it is restored. */
export function isEncryptedBackupName(name: string): boolean {
  return /.age$/i.test(name.trim());
}

export const finished = (job: Pick<JobView, 'status'>) => job.status === 'succeeded' || job.status === 'failed' || job.status === 'cancelled';

/** 0–100 when the job knows its total, else null. */
export function percent(job: Pick<JobView, 'progress'>): number | null {
  const { done, total } = job.progress;
  if (!total || done === undefined) return null;
  return Math.max(0, Math.min(100, Math.floor((done / total) * 100)));
}
