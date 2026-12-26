import type { Metadata } from 'next';
import { RevisionFromOriginalResult, type JobView, type MeResponse, type SourceDetail } from '@poii/contracts';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { JobWatcher } from '@/components/JobWatcher';
import { ProblemNotice } from '@/components/ProblemNotice';
import { apiTry } from '@/lib/api';
import { anchorResultTerms, codeTitle, labelOf, rawExportStateTerms, readableCopyOutcomeTerms } from '@/lib/labels';
import { first, type SearchParams } from '@/lib/notices';
import { backView, marksCount, readableAgain, readableCopyJobHref, readableCopyProblem, readerHref, reanchoredRows } from '@/lib/readable-copy';
import { makeReadableCopyAction } from './actions';

// ADR-0023 §8, "a new readable copy is made from it only when a person asks": the page the Reader's raw export bar
// opens when an older version of the conversation importer made the readable copy (lib/readable-copy.ts). It says what
// happens before anything does; its button asks the API, which makes the copy in the background, and the page then
// follows that job (`?job=`, JobWatcher; without JavaScript a "Check again" link) and says what came of it. `?view=`
// carries the Reader's view, so going back returns to it. Works without JavaScript: plain links and one form.

export const metadata: Metadata = { title: 'A new readable copy' };

type Params = Promise<{ id: string }>;

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The job the API starts (apps/api/src/modules/sources/revision-from-original.service.ts). */
const JOB_KIND = 'source.revision_from_original';
const TITLE = 'Make a new readable copy';

export default async function ReadableCopyPage({ params, searchParams }: { params: Params; searchParams: SearchParams }) {
  const { id } = await params;
  const sp = await searchParams;
  const view = backView(sp.view);
  const jobId = first(sp.job);
  const [detail, me, job] = await Promise.all([
    apiTry<SourceDetail>(`/v1/sources/${encodeURIComponent(id)}`),
    apiTry<MeResponse>('/v1/me'),
    jobId && ID.test(jobId) ? apiTry<JobView>(`/v1/jobs/${encodeURIComponent(jobId)}`) : null,
  ]);
  const back = readerHref(id, view);
  const crumbs = (
    <p className="crumbs">
      <a href={back}>Back to reading</a>
    </p>
  );
  if (!detail.ok) {
    return (
      <section>
        {crumbs}
        <h1>{TITLE}</h1>
        <ProblemNotice problem={detail.problem} title="The source could not be loaded." />
      </section>
    );
  }
  const source = detail.data;
  const current = source.currentRevision;
  const canPropose = me.ok && me.data.capabilities.canPropose;
  const held = source.rawExport.state === 'held';
  const offer = readableAgain(current.textMadeBy, held);
  const watched = job?.ok && job.data.kind === JOB_KIND ? job.data : null;
  const parsed = watched?.status === 'succeeded' ? RevisionFromOriginalResult.safeParse(watched.result) : null;
  const result = parsed?.success && parsed.data.sourceId === source.id ? parsed.data : null;
  const running = watched && (watched.status === 'queued' || watched.status === 'running');
  const stopped = watched && (watched.status === 'failed' || watched.status === 'cancelled');

  return (
    <section>
      {crumbs}
      <h1>{TITLE}</h1>
      <p className="lede" data-testid="page-purpose">
        Read the raw export POII holds of <strong>{source.title}</strong> again, with the version of the conversation importer POII
        runs now.
      </p>

      {job && !job.ok ? <ProblemNotice problem={job.problem} title="What came of asking could not be loaded." /> : null}

      {running ? (
        <div className="card">
          <JobWatcher jobId={watched.id} label="Making the new readable copy" checkHref={readableCopyJobHref(source.id, watched.id, view)} />
        </div>
      ) : null}

      {result ? (
        <div className="notice ok" role="status" data-testid="readable-copy-done" data-code={result.outcome} title={codeTitle(readableCopyOutcomeTerms, result.outcome)}>
          <strong>{labelOf(readableCopyOutcomeTerms, result.outcome)}.</strong>{' '}
          {result.outcome === 'revision_added' ? (
            <>
              Version {result.revisionNo} is the new readable copy, made by version {result.textMadeBy.version} of the importer. Version{' '}
              {result.revisionNo - 1} stays as it was and can still be read.
            </>
          ) : (
            <>
              Version {result.textMadeBy.version} of the importer makes exactly the text POII already holds, so no new version was made.
              POII now notes that the current importer made it.
            </>
          )}
          {result.outcome === 'revision_added' ? <ReanchoredList result={result} /> : null}
          <p className="row actions">
            <a className="button" href={back} data-testid="readable-copy-read">
              {result.outcome === 'revision_added' ? 'Read the new copy' : 'Back to reading'}
            </a>
          </p>
        </div>
      ) : null}

      {stopped ? (
        watched.error ? (
          <ProblemNotice problem={readableCopyProblem({ code: watched.error.code, message: watched.error.message })} title="No new readable copy was made." />
        ) : (
          <p className="notice danger" role="alert" data-testid="problem" data-code={watched.status}>
            <strong>No new readable copy was made.</strong> The job was stopped before it finished. Nothing was changed.
          </p>
        )
      ) : null}

      {running || result ? null : !canPropose ? (
        <p className="notice warn" role="status" data-testid="readable-copy-not-offered" data-code="role_not_allowed">
          Asking for a new readable copy needs a person who can add to this workspace. You can still read every version.
        </p>
      ) : !offer ? (
        <NotOffered held={held} state={source.rawExport.state} madeBy={current.textMadeBy} back={back} />
      ) : (
        <div className="card stack" data-testid="readable-copy-confirm">
          <h2>What happens</h2>
          <p>
            This readable copy (version {current.revisionNo} of the source) was made by version {offer.from} of the conversation importer.
            POII now runs version {offer.to}, which may read the export differently.
          </p>
          <ul>
            <li>
              POII reads the raw export it holds again, exactly as it sat in the export, and checks first that its bytes are unchanged.
            </li>
            <li>
              If the words come out different, they become <strong>a new version of this source</strong>, version {current.revisionNo + 1}.
              Version {current.revisionNo} stays as it is, and you can still read it.
            </li>
            <li>
              <strong>Your marks move with it where the words are the same.</strong> A mark whose words are not in the new copy stays on
              version {current.revisionNo}, where it was made, and its record says {labelOf(anchorResultTerms, 'lost')}.
            </li>
            <li>If the words come out the same, no new version is made; POII notes that the current importer made them.</li>
            <li>Nothing is confirmed, deleted or sent anywhere. It runs in the background, and this page says when it is done.</li>
          </ul>
          <ActionForm action={makeReadableCopyAction} aria-label="Make a new readable copy" testId="readable-copy-form">
            <input type="hidden" name="sourceId" value={source.id} />
            {view ? <input type="hidden" name="view" value={view} /> : null}
            <div className="row actions">
              <SubmitButton>Make the new readable copy</SubmitButton>
              <a className="button secondary" href={back}>
                Cancel
              </a>
            </div>
          </ActionForm>
        </div>
      )}
    </section>
  );
}

function ReanchoredList({ result }: { result: RevisionFromOriginalResult }) {
  const rows = reanchoredRows(result.reanchored);
  if (!rows.length) return <p>The earlier version had no marks, so none needed to move.</p>;
  return (
    <>
      <ul className="compact" data-testid="readable-copy-reanchored">
        {rows.map(row => (
          <li key={row.code} data-code={row.code} title={codeTitle(anchorResultTerms, row.code)}>
            {labelOf(anchorResultTerms, row.code)}: {marksCount(row.count)}
          </li>
        ))}
      </ul>
      {result.reanchored.lost ? (
        <p>
          A mark whose passage was not found stays on version {result.revisionNo - 1}, where it was made. Check it there and quote the
          new copy instead if you still need it.
        </p>
      ) : null}
    </>
  );
}

function NotOffered({ held, state, madeBy, back }: { held: boolean; state: SourceDetail['rawExport']['state']; madeBy: SourceDetail['currentRevision']['textMadeBy']; back: string }) {
  return (
    <div className="notice" role="status" data-testid="readable-copy-not-offered" data-code={held ? 'readable_copy_current' : state}>
      {held ? (
        <>
          This readable copy was made by the importer POII runs now{madeBy ? ` (version ${madeBy.version})` : ''}, so there is nothing to
          make again.
        </>
      ) : (
        <>
          <strong title={codeTitle(rawExportStateTerms, state)}>{labelOf(rawExportStateTerms, state)}.</strong> A new readable copy is made
          only from a raw export POII holds.
        </>
      )}{' '}
      <a href={back}>Back to reading</a>
    </div>
  );
}
