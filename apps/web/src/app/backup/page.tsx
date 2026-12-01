import type { Metadata } from 'next';
import type { BackupView, JobView } from '@poii/contracts';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { ProblemNotice } from '@/components/ProblemNotice';
import { apiTry } from '@/lib/api';
import { formatBytes, formatLabel, holdsLine } from '@/lib/backup';
import { startBackupAction } from './actions';
import { BackupJob } from './BackupJob';
import { RestoreForm } from './RestoreForm';
import styles from './backup.module.css';

export const metadata: Metadata = { title: 'Backup' };
export const dynamic = 'force-dynamic';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const when = (iso: string) => `${new Date(iso).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

export default async function BackupPage({ searchParams }: { searchParams: Promise<{ job?: string | string[] }> }) {
  const { job: jobParam } = await searchParams;
  const jobId = typeof jobParam === 'string' && ID.test(jobParam) ? jobParam : null;
  const [backups, job] = await Promise.all([
    apiTry<BackupView[]>('/v1/backups'),
    jobId ? apiTry<JobView>(`/v1/jobs/${jobId}`) : Promise.resolve(null),
  ]);
  return (
    <section>
      <h1>Back up and restore</h1>
      <p className="lede">
        A backup is the complete workspace in one compressed file: sources with their original bytes, revisions, records and
        their history, evidence, confirmations, arrivals, the audit log and a note of everything deleted, all with their
        original ids. Backups of any size are made and restored in the background, so you can leave this page while they run.
        A restore only works into an empty workspace.
      </p>
      <div className="grid-2">
        <div className="card">
          <h2>Make a backup</h2>
          <p className="hint">The file contains everything in the workspace, including private evidence. Store it somewhere you trust.</p>
          {job && !job.ok ? <ProblemNotice problem={job.problem} title="This backup cannot be followed here." /> : null}
          {job?.ok && job.data.kind === 'backup.create' ? <BackupJob key={job.data.id} initial={job.data} /> : null}
          <ActionForm action={startBackupAction} aria-label="Make a backup" testId="backup-form">
            <SubmitButton>Make a backup</SubmitButton>
          </ActionForm>
        </div>
        <div className="card">
          <h2>Restore</h2>
          <p className="hint">
            Restore only works into an empty workspace, such as a clean install. Restoring the same backup twice changes nothing.
            Backups in the current format (.ndjson.gz) and older backups (.json) both restore. The whole file is checked before
            anything is written; a damaged or changed file is refused.
          </p>
          <RestoreForm />
        </div>
      </div>
      <div className="card">
        <h2>Backups</h2>
        {!backups.ok ? (
          <ProblemNotice problem={backups.problem} />
        ) : backups.data.length === 0 ? (
          <p className="hint" data-testid="no-backups">No backups yet. Make one above.</p>
        ) : (
          <div className={styles.tableWrap}>
            <table data-testid="backup-list" className={styles.list}>
              <thead>
                <tr><th>Made</th><th>Holds</th><th>Size</th><th>Format</th><th><span className="visually-hidden">Download</span></th></tr>
              </thead>
              <tbody>
                {backups.data.map(backup => (
                  <tr key={backup.id} data-backup-id={backup.id} data-format-version={backup.formatVersion}>
                    <td className="nowrap">{when(backup.createdAt)}</td>
                    <td>{holdsLine(backup.counts)}</td>
                    <td className="nowrap">{backup.byteLength === null ? '—' : formatBytes(backup.byteLength)}</td>
                    <td>{formatLabel(backup)}</td>
                    <td>
                      {backup.available ? (
                        <a href={`/backup/files/${backup.id}`} download={backup.fileName} data-testid="download-backup">
                          Download<span className="visually-hidden"> the backup made {when(backup.createdAt)}</span>
                        </a>
                      ) : (
                        <span className="hint" title={backup.destination ? `${backup.destination.target}: ${backup.destination.objectKey ?? ''}` : undefined}>
                          {backup.destination ? 'Written by the scheduled backup, not kept here' : 'Not kept on this server'}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
