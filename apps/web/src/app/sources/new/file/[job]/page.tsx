import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { BRING_IN_FILE_JOB, FileBroughtIn, type JobView } from '@poii/contracts';
import { JobWatcher } from '@/components/JobWatcher';
import { PageHead } from '@/components/PageHead';
import { ProblemNotice } from '@/components/ProblemNotice';
import { apiTry } from '@/lib/api';
import { broughtInNotice } from '@/lib/file-parts';
import { isId } from '@/lib/forward';
import { first, type SearchParams } from '@/lib/notices';

// ADR-0025 §1 and §9: the page a person waits on while POII reads a file they brought in. "Reading the file…" while the
// job runs; it checks again by itself with JavaScript, and offers "Check again" without (components/JobWatcher.tsx).
// When the job is done it opens the file in the Reader, which says what was read and what was not. A file POII does
// not keep (sound, video, an archive) ends here, with nothing kept.

export const metadata: Metadata = { title: 'Reading the file' };

type Params = Promise<{ job: string }>;

/** A refusal or a failure in words: the job's own message names what happened; the code stays in `data-code`. */
function failedWords(job: JobView): string {
  if (job.error?.code === 'file_kind_refused') return `${job.error.message}. Nothing was kept.`;
  if (job.status === 'cancelled') return 'Reading the file was cancelled. Nothing new was kept.';
  return job.error?.message ? `${job.error.message}.` : 'POII could not bring the file in.';
}

export default async function FileReadingPage({ params, searchParams }: { params: Params; searchParams: SearchParams }) {
  const { job } = await params;
  const sp = await searchParams;
  const sourceParam = first(sp.source);
  const sourceId = sourceParam && isId(sourceParam) ? sourceParam : undefined;
  const back = sourceId ? { href: `/sources/${encodeURIComponent(sourceId)}`, text: 'Back to the source' } : { href: '/sources/new', text: 'Add a source' };
  const here = `/sources/new/file/${encodeURIComponent(job)}${sourceId ? `?source=${encodeURIComponent(sourceId)}` : ''}`;
  const found = isId(job) ? await apiTry<JobView>(`/v1/jobs/${encodeURIComponent(job)}`) : null;

  if (!found || !found.ok || found.data.kind !== BRING_IN_FILE_JOB) {
    return (
      <section>
        <h1>Reading the file</h1>
        {found && !found.ok && found.problem.status !== 404 ? (
          <ProblemNotice problem={found.problem} title="POII could not say how reading the file is going." />
        ) : (
          <p className="notice warn" role="status" data-testid="file-job-unknown">
            There is no file being read at this address. It may have been brought in already: look for it under Sources.
          </p>
        )}
        <p className="row">
          <a className="button" href={here}>Check again</a> <a className="button secondary" href="/sources">Sources</a>
        </p>
      </section>
    );
  }

  const view = found.data;
  if (view.status === 'succeeded') {
    const result = FileBroughtIn.safeParse(view.result);
    if (result.success) {
      redirect(`/sources/${encodeURIComponent(result.data.sourceId)}/read?notice=${broughtInNotice(result.data, !!sourceId)}`);
    }
  }

  const ended = view.status === 'failed' || view.status === 'cancelled' || view.status === 'succeeded';
  return (
    <section>
      {ended ? (
        <>
          <h1>The file was not brought in</h1>
          <p className="notice danger" role="alert" data-testid="file-job-failed" data-code={view.error?.code ?? view.status}>
            {view.status === 'succeeded' ? 'POII brought the file in, but could not say where it is. Look for it under Sources.' : failedWords(view)}
          </p>
          <p className="row">
            <a className="button" href={back.href}>{back.text}</a> <a className="button secondary" href="/sources">Sources</a>
          </p>
        </>
      ) : (
        <>
          <PageHead title="Reading the file">
            POII keeps the file unchanged and reads its text in the background. It opens in the Reader when it is done.
          </PageHead>
          <div className="card">
            <JobWatcher jobId={view.id} label="Reading the file" checkHref={here} />
            <p className="hint">You can leave this page: the file is read all the same, and it is listed under Sources once it is in.</p>
          </div>
        </>
      )}
    </section>
  );
}
