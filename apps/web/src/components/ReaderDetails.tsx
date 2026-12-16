import type { ReadingView } from '@poii/contracts';
import { AiBadge, CodeTag } from '@/components/Badges';
import { ProblemNotice } from '@/components/ProblemNotice';
import type { Problem } from '@/lib/api';
import { whereFrom } from '@/lib/files';
import { formatTime } from '@/lib/format';
import { sourceKindTerms } from '@/lib/labels';
import { LONG_VALUE, formatWords, originEntries, type VersionRow } from '@/lib/reader-details';
import d from './ReaderDetails.module.css';

// The Reader's "Details" panel (ADR-0023 §5): what only the details page (/sources/[id]) showed about a source and
// that changes nothing. How it came in, whether it is archived, when it was created, its format, where it came from,
// its versions with their times and notes (each opens the Reader at that version), how many records quote it, and,
// under "Technical details", the size and SHA-256 of the version being read, the ids and what the origin recorded.
//
// Read-only on purpose: the controls that change a source (never send to AI, archive, add a version, delete, the
// record form, labels, links) stay on the details page until each is moved in a pull request of its own.
//
// ADR-0023 §6: words first; ids, hashes and codes only under "Technical details" (and in `data-code`, ADR-0014 §1).
// The panel is plain HTML rendered on the server, opened by a link (`?details=1#reader-details`), so it works without
// JavaScript; "Technical details" is a native disclosure. It sits in the Reader's rail: beside the text on a wide
// screen, a section after the text on a phone or a tablet, where the link's anchor leads to it.

export function ReaderDetails({
  view, versions, versionsProblem, versionHref, closeHref,
}: {
  view: Pick<ReadingView, 'source' | 'revision'>;
  /** The source's versions, newest first; null when the list could not be loaded. */
  versions: VersionRow[] | null;
  versionsProblem?: Problem;
  /** The Reader at a version, with this panel still open. */
  versionHref: (version: VersionRow) => string;
  closeHref: string;
}) {
  const { source, revision } = view;
  const origin = originEntries(source.origin);
  return (
    <section className={d.panel} id="reader-details" aria-labelledby="reader-details-title" data-testid="reader-details">
      <h2 id="reader-details-title" className={d.title}>Details</h2>
      <p className={d.lead}>What POII holds about this source. Nothing here changes it.</p>
      <p className={`row tags ${d.tags}`}>
        <CodeTag terms={sourceKindTerms} code={source.kind} testId="details-kind" />
        <AiBadge allowed={source.aiAllowed} />
        {source.archivedAt ? (
          <span className="tag warn" data-testid="details-archived">
            Archived since {formatTime(source.archivedAt)}
          </span>
        ) : null}
      </p>
      {source.archivedAt ? (
        <p className={d.lead}>An archived source is left out of the default list and of context packs. Nothing is deleted.</p>
      ) : null}

      <dl className={d.facts}>
        <div>
          <dt>Where it came from</dt>
          <dd data-testid="details-from">{whereFrom(source)}</dd>
        </div>
        <div>
          <dt>Created</dt>
          <dd data-testid="details-created">{formatTime(source.createdAt)}</dd>
        </div>
        <div>
          <dt>Format</dt>
          <dd data-testid="details-format" data-code={source.mediaType}>{formatWords(source.mediaType)}</dd>
        </div>
        <div>
          <dt>Records that quote it</dt>
          <dd data-testid="details-records">{source.recordCount}</dd>
        </div>
        {source.candidateCount ? (
          <div>
            <dt>Of those, waiting for review</dt>
            <dd data-testid="details-waiting">{source.candidateCount}</dd>
          </div>
        ) : null}
      </dl>

      <h3 className={d.subtitle} id="reader-details-versions">
        Versions · <span data-testid="details-version-count">{source.revisionCount}</span>
      </h3>
      {versions ? (
        <ol className={d.versions} aria-labelledby="reader-details-versions" data-testid="details-versions">
          {versions.map(v => (
            <li key={v.id} data-testid="details-version" data-version={v.no}>
              <a href={versionHref(v)} aria-current={v.reading ? 'true' : undefined}>
                Version {v.no}
                {v.newest ? ' (newest)' : ''}
              </a>
              <span className={d.when}>
                {formatTime(v.createdAt)}
                {v.reading ? ' · the one you are reading' : ''}
              </span>
              {v.note ? <span className={d.note}>Note: {v.note}</span> : null}
            </li>
          ))}
        </ol>
      ) : (
        <>
          {versionsProblem ? <ProblemNotice problem={versionsProblem} title="The list of versions could not be loaded." /> : null}
          <p className={d.lead}>
            You are reading version {revision.revisionNo} of {source.revisionCount}, from {formatTime(revision.createdAt)}.
          </p>
        </>
      )}

      <details className={d.technical} data-testid="details-technical">
        <summary>Technical details</summary>
        <dl className={d.facts}>
          <div>
            <dt>Size of version {revision.revisionNo}</dt>
            <dd data-testid="details-size">
              {revision.lineCount} {revision.lineCount === 1 ? 'line' : 'lines'} · {revision.byteLength} {revision.byteLength === 1 ? 'byte' : 'bytes'}
            </dd>
          </div>
          <div>
            <dt>SHA-256 of version {revision.revisionNo}</dt>
            <dd className={d.code} data-testid="details-sha">{revision.contentSha256}</dd>
          </div>
          <div>
            <dt>Media type</dt>
            <dd className={d.code} data-testid="details-media-type">{source.mediaType}</dd>
          </div>
          <div>
            <dt>How it came in, as a code</dt>
            <dd className={d.code}>{source.kind}</dd>
          </div>
          <div>
            <dt>Source id</dt>
            <dd className={d.code}>{source.id}</dd>
          </div>
          <div>
            <dt>Id of version {revision.revisionNo}</dt>
            <dd className={d.code}>{revision.id}</dd>
          </div>
          {origin.map(entry => (
            <div key={entry.name} data-testid="details-origin" data-origin={entry.name}>
              <dt>Origin {entry.name}</dt>
              <dd className={d.code}>
                {entry.value.length > LONG_VALUE ? (
                  <details className={d.long}>
                    <summary>{entry.value.length} characters</summary>
                    <span>{entry.value}</span>
                  </details>
                ) : (
                  entry.value
                )}
              </dd>
            </div>
          ))}
        </dl>
      </details>

      <p className={d.links}>
        <a href={`/sources/${encodeURIComponent(source.id)}`} data-testid="details-manage">Manage this source</a>
        <a href={closeHref} data-testid="details-close">Close details</a>
      </p>
      <p className={d.lead}>
        Never send to AI, archive, add a version, delete, labels and links are on the page “Manage this source” leads to.
      </p>
    </section>
  );
}
