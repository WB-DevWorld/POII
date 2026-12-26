'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState, type FormEvent } from 'react';
import type { JobView, RestoreJobResult } from '@poii/contracts';
import { ProblemNotice } from '@/components/ProblemNotice';
import { TechnicalDetails } from '@/components/TechnicalDetails';
import type { Problem } from '@/lib/api';
import { finished, formatBytes, isEncryptedBackupName, percent, restoreMessage, restoreTechnical } from '@/lib/backup';
import { sendFile, UploadProblem, type FileLike, type UploaderDeps } from '@/lib/uploader';
import styles from './backup.module.css';

type Phase =
  | { kind: 'idle' }
  | { kind: 'working'; message: string; share: number | null }
  | { kind: 'done'; message: string; technical: [name: string, value: string][] }
  | { kind: 'problem'; problem: Problem; title: string };

function browserStorage(): UploaderDeps['storage'] {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/**
 * Restore from a backup file of any size (ADR-0015 §8): the file goes to POII in parts through the resumable upload
 * (a dropped connection costs one part, and the upload resumes), then the restore runs in the background while this
 * shows how far it got. Restore only goes into an empty workspace; the API checks the whole file before writing.
 */
export function RestoreForm() {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const busy = phase.kind === 'working';

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const file = input.current?.files?.[0] as FileLike | undefined;
    if (!file) {
      setPhase({ kind: 'problem', title: 'Choose a file first.', problem: { code: 'invalid_input', message: 'Choose a backup file (.ndjson.gz, or an older .json backup).' } });
      return;
    }
    // ADR-0015 §8: an encrypted backup opens only with the owner's private key, which never comes to POII; ProblemNotice
    // says what to do, from the code. Said before anything is sent. A renamed .age file is refused by the API instead.
    if (isEncryptedBackupName(file.name)) {
      setPhase({ kind: 'problem', title: 'This backup is encrypted.', problem: { code: 'encrypted', message: `${file.name} ends in .age; nothing was sent.` } });
      return;
    }
    try {
      const deps: UploaderDeps = {
        fetch: window.fetch.bind(window), storage: browserStorage(), sleep,
        online: () => (navigator.onLine ? Promise.resolve() : new Promise(resolve => window.addEventListener('online', () => resolve(), { once: true }))),
      };
      setPhase({ kind: 'working', message: `Sending the file (${formatBytes(file.size)})`, share: 0 });
      const uploadId = await sendFile(file, deps, progress => {
        const share = progress.totalBytes ? Math.floor((progress.sentBytes / progress.totalBytes) * 100) : null;
        setPhase({ kind: 'working', message: progress.phase === 'checking' ? 'Checking that the whole file arrived' : progress.message, share });
      });
      setPhase({ kind: 'working', message: 'Starting the restore', share: null });
      const started = await fetch('/api/restore', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ uploadId }) });
      const body = (await started.json().catch(() => null)) as (JobView & { error?: unknown; message?: string }) | null;
      if (started.status !== 202 || !body?.id) {
        const code = typeof body?.error === 'string' ? body.error : 'restore_not_started';
        setPhase({ kind: 'problem', title: 'The restore did not start.', problem: { code, message: body?.message ?? `POII answered ${started.status}.` } });
        return;
      }
      for (let job = body; ; ) {
        if (finished(job)) {
          if (job.status === 'succeeded') {
            const result = job.result as unknown as RestoreJobResult;
            setPhase({ kind: 'done', message: restoreMessage(result), technical: restoreTechnical(result) });
            router.refresh();
          } else {
            setPhase({
              kind: 'problem', title: job.status === 'cancelled' ? 'The restore was stopped.' : 'The backup was not restored.',
              problem: { code: job.error?.code ?? job.status, message: job.error?.message ?? 'Nothing was changed.' },
            });
          }
          return;
        }
        setPhase({ kind: 'working', message: job.progress.message ?? 'Waiting to start', share: percent(job) });
        await sleep(1000);
        const r = await fetch(`/api/jobs/${job.id}`, { cache: 'no-store' });
        if (r.ok) job = (await r.json()) as JobView;
      }
    } catch (error) {
      const message = error instanceof UploadProblem || error instanceof Error ? error.message : String(error);
      setPhase({ kind: 'problem', title: 'The file could not be sent.', problem: { code: 'upload_failed', message } });
    }
  }

  return (
    <form onSubmit={onSubmit} aria-label="Restore backup" data-testid="restore-form" aria-busy={busy}>
      {phase.kind === 'problem' ? <ProblemNotice problem={phase.problem} title={phase.title} /> : null}
      {phase.kind === 'done' ? (
        <div className="notice ok" role="status" data-testid="action-message">
          <p className={styles.restored}>{phase.message}</p>
          <TechnicalDetails rows={phase.technical} testId="restore-technical" />
        </div>
      ) : null}
      {/* Without JavaScript the form cannot send the file in parts, and pressing Restore would only reload the page. */}
      <noscript>
        <p className="notice warn" data-testid="restore-needs-script">
          Restoring needs JavaScript in this browser: the file is sent in parts, so a large backup survives a dropped
          connection. Turn JavaScript on to restore here, or follow “Restore the workspace from a backup” in the runbook
          docs/runbooks/rollback-and-restore.md.
        </p>
      </noscript>
      <label htmlFor="restore-file">Backup file (.ndjson.gz, or an older .json)</label>
      <input id="restore-file" className={styles.file} name="backup" type="file" accept=".gz,.json,application/gzip,application/json" ref={input} required disabled={busy} />
      {/* The page's one main action is "Make a backup" (ADR-0023 §6); Restore is the quieter button. */}
      <div className="row actions">
        <button type="submit" className="secondary" disabled={busy} aria-disabled={busy}>
          {busy ? 'Working…' : 'Restore'}
        </button>
      </div>
      {phase.kind === 'working' ? (
        <div className={styles.progress} role="status" aria-live="polite" data-testid="restore-progress">
          <p>
            {phase.message}
            {phase.share !== null ? ` (${phase.share}%)` : ''}
          </p>
          <progress max={100} value={phase.share ?? undefined} aria-label="Restore progress" />
        </div>
      ) : null}
    </form>
  );
}
