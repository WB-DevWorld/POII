import type { Metadata } from 'next';
import type { BackupView, JobView } from '@poii/contracts';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { ProblemNotice } from '@/components/ProblemNotice';
import { TechnicalDetails } from '@/components/TechnicalDetails';
import { Icon } from '@/components/Icon';
import r from '@/components/SettingsRows.module.css';
import { SettingsCrumb } from '@/components/SettingsCrumb';
import { apiTry } from '@/lib/api';
import { formatTime as when } from '@/lib/format';
import { formatBytes, formatLabel, holdsLine } from '@/lib/backup';
import f from '../settings/family.module.css';
import { removeBackupFileAction, startBackupAction } from './actions';
import { BackupJob } from './BackupJob';
import { RestoreForm } from './RestoreForm';
import styles from './backup.module.css';

export const metadata: Metadata = { title: 'Backup' };
export const dynamic = 'force-dynamic';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Search = { job?: string | string[]; remove?: string | string[]; removed?: string | string[] };

export default async function BackupPage({ searchParams }: { searchParams: Promise<Search> }) {
  const { job: jobParam, remove: removeParam, removed } = await searchParams;
  const jobId = typeof jobParam === 'string' && ID.test(jobParam) ? jobParam : null;
  const removeId = typeof removeParam === 'string' && ID.test(removeParam) ? removeParam : null;
  const [backups, job] = await Promise.all([
    apiTry<BackupView[]>('/v1/backups'),
    jobId ? apiTry<JobView>(`/v1/jobs/${jobId}`) : Promise.resolve(null),
  ]);
  return (
    <section>
      <SettingsCrumb />
      <h1>Back up and restore</h1>
      <p className="lede" data-testid="page-purpose">
        Save everything in this workspace as one file you keep somewhere else, and bring such a file back into an empty POII.
      </p>
      <div className={styles.pair}>
        <div className="card">
          <h2>Make a backup</h2>
          <p className="hint">
            The file holds everything in the workspace: every source as it arrived and each later version, the records with their
            history and the passages they quote, who confirmed what, the log of changes and a note of what was deleted. That
            includes private material, so store it somewhere you trust.
          </p>
          <p className="hint">A backup of any size is made in the background; you can leave this page while it runs.</p>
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
          <p className="hint" data-testid="encrypted-backup-hint">
            Backups from the scheduled backup end in .age: they are encrypted, and only your private key opens them. POII never asks
            for that key. Decrypt the file on your own computer first, then choose the decrypted .ndjson.gz file here.
          </p>
          <RestoreForm />
        </div>
      </div>
      <div className={`card ${styles.listCard}`} id="backups">
        <h2>Backups</h2>
        {removed === '1' ? (
          <p className="notice ok" role="status" data-testid="backup-file-removed">
            The backup file was removed from this server. The record that the backup was made stays in the list.
          </p>
        ) : null}
        {(() => {
          // Removing a file asks first: it may be the only copy of that backup.
          const target = removeId && backups.ok ? backups.data.find(b => b.id === removeId && b.available) : undefined;
          return target ? (
            <div className="notice warn" role="group" aria-label="Remove a backup file" data-testid="remove-backup-confirm">
              <p>
                Remove the file of the backup made {when(target.createdAt)}
                {target.byteLength === null ? '' : ` (${formatBytes(target.byteLength)})`} from this server? This cannot be undone. If you
                have not kept a copy elsewhere, download it first. The record that the backup was made stays.
              </p>
              <ActionForm action={removeBackupFileAction} aria-label="Remove the backup file" testId="remove-backup-form">
                <input type="hidden" name="backupId" value={target.id} />
                {/* An irreversible delete is the danger button; "Keep it" is the quiet way out, a 44 px target too. */}
                <p className="row">
                  <SubmitButton className="danger">Remove the file</SubmitButton>
                  <a className="button secondary" href="/backup#backups">
                    Keep it
                  </a>
                </p>
              </ActionForm>
            </div>
          ) : null;
        })()}
        {!backups.ok ? (
          <ProblemNotice problem={backups.problem} title="The backups could not be listed." />
        ) : backups.data.length === 0 ? (
          <p className="hint" data-testid="no-backups">No backups yet. Press “Make a backup” above to make the first one.</p>
        ) : (
          // Not a registry (ADR-0023 §6): each backup leads with when it was made, which is what a person knows it by, then
          // what it holds; its id, file name and hashes sit under "Technical details". One column, readable on a phone.
          <ul data-testid="backup-list" className={r.rows}>
            {backups.data.map(backup => (
              <li key={backup.id} className={r.row} data-testid="backup-row" data-backup-id={backup.id} data-format-version={backup.formatVersion}>
                <div className={r.head}>
                  <span className={r.tile}><Icon name="backup" /></span>
                  <div className={r.text}>
                    <p className={r.title}>Backup made {when(backup.createdAt)}</p>
                    <p className={r.meta}>
                      {holdsLine(backup.counts)}
                      {backup.byteLength === null ? '' : ` · ${formatBytes(backup.byteLength)}`} · {formatLabel(backup)}
                    </p>
                  </div>
                </div>
                <div className={`${f.folds} ${f.pastTile} ${styles.under}`}>
                {backup.available ? (
                  <p className={r.actions}>
                    <a href={`/backup/files/${backup.id}`} download={backup.fileName} data-testid="download-backup">
                      Download<span className="visually-hidden"> the backup made {when(backup.createdAt)}</span>
                    </a>
                    <a href={`/backup?remove=${backup.id}#backups`} data-testid="remove-backup">
                      Remove the file<span className="visually-hidden"> of the backup made {when(backup.createdAt)}</span>
                    </a>
                  </p>
                ) : backup.fileRemovedAt ? (
                  <p className="hint" data-testid="backup-file-gone">File removed {when(backup.fileRemovedAt)}</p>
                ) : (
                  <p className="hint">{backup.destination ? 'Written by the scheduled backup, not kept here' : 'Not kept on this server'}</p>
                )}
                <TechnicalDetails
                  testId="backup-technical"
                  rows={[
                    ['Backup id', backup.id],
                    ['File name', backup.fileName],
                    ['Format version', String(backup.formatVersion)],
                    ['SHA-256 of the file', backup.sha256],
                    ['SHA-256 of the content', backup.contentSha256],
                    ['Made through', backup.via],
                    ['Written to', backup.destination ? `${backup.destination.target}${backup.destination.objectKey ? `: ${backup.destination.objectKey}` : ''}` : null],
                  ]}
                />
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
