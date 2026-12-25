'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import type { JobView } from '@poii/contracts';
import s from './JobWatcher.module.css';

// ADR-0017: a page that started a background job shows its progress and refreshes itself when the job is done.
// Without JavaScript the page says what is happening and offers a plain "Check again" link.
// `refreshEvery` (ms): the page is drawn again that often while the job runs too, for a page that shows the job's
// stored steps itself (ADR-0024 §13: a question's steps, "by the existing check-again watcher"; nothing is streamed).
export function JobWatcher({ jobId, label, checkHref, refreshEvery }: { jobId: string; label: string; checkHref: string; refreshEvery?: number }) {
  const router = useRouter();
  const [job, setJob] = useState<JobView | null>(null);

  useEffect(() => {
    let stopped = false;
    let drawnAt = Date.now();
    const tick = async () => {
      try {
        const r = await fetch(`/api/jobs/${jobId}`, { cache: 'no-store' });
        if (r.ok) {
          const next = (await r.json()) as JobView;
          if (stopped) return;
          setJob(next);
          if (next.status === 'succeeded' || next.status === 'failed' || next.status === 'cancelled') {
            router.refresh();
            return;
          }
          if (refreshEvery && Date.now() - drawnAt >= refreshEvery) {
            drawnAt = Date.now();
            router.refresh();
          }
        }
      } catch {
        // Offline for a moment: try again.
      }
      if (!stopped) setTimeout(tick, 1500);
    };
    void tick();
    return () => {
      stopped = true;
    };
  }, [jobId, router, refreshEvery]);

  const done = job?.progress.done ?? 0;
  const total = job?.progress.total ?? null;
  return (
    <div className={s.job} role="status" aria-live="polite" data-testid="job-watcher" data-status={job?.status ?? 'queued'}>
      <p>
        {label}
        {job?.progress.message ? `: ${job.progress.message}` : '…'}
      </p>
      {total ? <progress max={total} value={done} aria-label={label} /> : <progress aria-label={label} />}
      <noscript>
        <p>
          <a href={checkHref}>Check again</a>
        </p>
      </noscript>
    </div>
  );
}
