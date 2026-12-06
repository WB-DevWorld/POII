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

/** The words for what a restore brought back, by the API's key (`RestoreResponse.restored`): one, many. */
const RESTORED_WORDS: Record<string, [one: string, many: string]> = {
  sources: ['source', 'sources'],
  revisions: ['source version', 'source versions'],
  records: ['record', 'records'],
  approvals: ['confirmation', 'confirmations'],
  evidence: ['quoted passage', 'quoted passages'],
  versions: ['record version', 'record versions'],
  actors: ['person or program', 'people and programs'],
  tombstones: ['note of a deletion', 'notes of deletions'],
  auditEvents: ['log entry', 'log entries'],
  sourceArrivals: ['arrival', 'arrivals'],
};

type Restored = { workspaceId: string; restored: Record<string, number>; alreadyRestored?: boolean; formatVersion?: number; backupSha256?: string };

/**
 * The message a finished restore shows: what was brought back, in plain words. The workspace's id and the API's own
 * names for the counts are not in it; `restoreTechnical` gives them for "Technical details". A count the table above
 * does not know is shown under the API's name, so nothing is hidden.
 */
export function restoreMessage(result: Restored): string {
  const parts = Object.entries(result.restored).map(([name, n]) => {
    const words = RESTORED_WORDS[name];
    return words ? plural(n, words[0], words[1]) : `${n} ${name}`;
  });
  const head = result.alreadyRestored ? 'This backup was already restored into this workspace; nothing changed' : 'Restore finished into this workspace';
  return `${head}: ${parts.join(', ')}.`;
}

/** What "Technical details" lists for a finished restore: the workspace id, the backup's hash and every count under the API's name. */
export function restoreTechnical(result: Restored): [name: string, value: string][] {
  const rows: [string, string][] = [['Workspace id', result.workspaceId]];
  if (result.formatVersion !== undefined) rows.push(['Format version', String(result.formatVersion)]);
  if (result.backupSha256) rows.push(['SHA-256 of the backup', result.backupSha256]);
  rows.push(['Rows restored', Object.entries(result.restored).map(([name, n]) => `${name}: ${n}`).join(', ')]);
  return rows;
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
