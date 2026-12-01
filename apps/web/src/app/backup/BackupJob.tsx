'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import type { JobView } from '@poii/contracts';
import { ProblemNotice } from '@/components/ProblemNotice';
import { finished, percent } from '@/lib/backup';
import styles from './backup.module.css';

// ADR-0017: the backup is made in the background. This shows how far it got and refreshes the page when it is done,
// so the new backup appears in the list. Without JavaScript the page says the same and a link checks again.
export function BackupJob({ initial }: { initial: JobView }) {
  const router = useRouter();
  const [job, setJob] = useState<JobView>(initial);

  useEffect(() => {
    if (finished(initial)) return;
    let stopped = false;
    const tick = async () => {
      try {
        const r = await fetch(`/api/jobs/${initial.id}`, { cache: 'no-store' });
        if (r.ok) {
          const next = (await r.json()) as JobView;
          if (stopped) return;
          setJob(next);
          if (finished(next)) {
            router.refresh();
            return;
          }
        }
      } catch {
        // Offline for a moment: try again.
      }
      if (!stopped) setTimeout(tick, 1000);
    };
    const first = setTimeout(tick, 500);
    return () => {
      stopped = true;
      clearTimeout(first);
    };
  }, [initial, router]);

  if (job.status === 'failed' || job.status === 'cancelled') {
    return (
      <div data-testid="backup-job" data-status={job.status}>
        <ProblemNotice
          title={job.status === 'cancelled' ? 'The backup was stopped.' : 'The backup could not be made.'}
          problem={{ code: job.error?.code ?? job.status, message: job.error?.message ?? 'Nothing was saved. Try again.' }}
        />
      </div>
    );
  }
  if (job.status === 'succeeded') {
    return (
      <p className="notice ok" role="status" data-testid="backup-job" data-status="succeeded" data-backup-id={String(job.result?.backupId ?? '')}>
        The backup is ready. Download it from the list below and keep it somewhere safe.
      </p>
    );
  }
  const share = percent(job);
  return (
    <div className={styles.progress} role="status" aria-live="polite" data-testid="backup-job" data-status={job.status}>
      <p>
        Making the backup{job.progress.message ? `: ${job.progress.message}` : '…'}
        {share !== null ? ` (${share}%)` : ''}
      </p>
      <progress max={100} value={share ?? undefined} aria-label="Backup progress" />
      <p className="hint">You can leave this page; the backup goes on and appears in the list when it is ready.</p>
      <noscript>
        <p>
          <a href={`/backup?job=${job.id}`}>Check again</a>
        </p>
      </noscript>
    </div>
  );
}
