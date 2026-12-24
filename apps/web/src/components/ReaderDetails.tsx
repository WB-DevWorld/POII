import type { ReactNode } from 'react';
import type { ActorView, LinkView, ReadingView, RecognitionView, RecordSummary, SourceDetail } from '@poii/contracts';
import { addRevisionAction, deleteSourceAction, updateSourceAction } from '@/app/actions';
import { DraftForm } from '@/app/offline/DraftForm';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { AiBadge, Attribution, CodeTag, KindBadge, ReviewBadge, StatusBadge } from '@/components/Badges';
import { FileSendField } from '@/components/FileSendField';
import { ProblemNotice } from '@/components/ProblemNotice';
import { Recognition } from '@/components/Recognition';
import { SourceLabels, type SourceLabelsLoaded } from '@/components/SourceLabels';
import { SourceLinks } from '@/components/SourceLinks';
import type { Problem, Result } from '@/lib/api';
import { detailsFoldParam } from '@/lib/folds';
import { FILE_ONLY_ACCEPT } from '@/lib/file-parts';
import { whereFrom } from '@/lib/files';
import type { linkingOf } from '@/lib/links';
import { formatTime } from '@/lib/format';
import { sourceKindTerms } from '@/lib/labels';
import type { DraftSpec } from '@/lib/offline-drafts-forms';
import { LONG_VALUE, formatWords, originEntries, type VersionRow } from '@/lib/reader-details';
import d from './ReaderDetails.module.css';

// The "Details" part of the Reader's panel (ADR-0023 §5: the details page /sources/[id] folds into the Reader). Every
// function the details page had is here, as a fold of the New look (steps 3 to 5, choices 1, 4, 5 and 7): where it came
// from; AI and this source (never send to AI, find decisions in this file); write a record (several passages, who said it,
// replaces an earlier record); the records that quote it, each with "Add another passage from this source"; labels; links to other sources; already in POII; versions (read one, add one, by text
// or a file); share and archive; delete (what is lost, what stays, a reason, a check box); technical details. The
// marks that quote it are the panel's "Marks"; a passage added to a record (`?addTo=`) is "This passage". The details
// page's address leads here (lib/folds.ts sourceFold); its anchors (#labels, #suggested, #links, #add-link,
// #recognition) are inside these folds, and `?fold=` opens the fold a link means, in any browser.
//
// ADR-0023 §6: words first; ids, hashes and codes only under "Technical details" (and in `data-code`, ADR-0014 §1).
// The part is plain HTML rendered on the server, opened by a link (`?panel=details#reader-panel`); each fold is a
// native disclosure and each form posts without JavaScript. "Where it came from" and "AI and this source" start open,
// the others closed; "Versions" starts open while an earlier version is read, "Links" while a link is being made.
// The labels on the controls are the details page's own, unchanged (choice 22).

export function ReaderDetails({
  view, versions, versionsProblem, versionHref, aiHref, shareHref, detail, actors, searchParams, writeRecord, revisionDraft, citing, addPassageHref, loaded, facts, technical,
}: {
  view: Pick<ReadingView, 'source' | 'revision'>;
  /** The source's versions, newest first; null when the list could not be loaded. */
  versions: VersionRow[] | null;
  versionsProblem?: Problem;
  /** The Reader at a version, with this panel still open. */
  versionHref: (version: VersionRow) => string;
  /** "Find decisions in this file" (straight to "Check before it is sent"), when this person may use it here; null when not. */
  aiHref: string | null;
  /** "Share by link", when this person may share; null when not. */
  shareHref: string | null;
  /** The source with its versions and its newest text, for the labels; null when it could not be loaded. */
  detail: SourceDetail | null;
  actors?: ActorView[];
  /** The Reader's query: the links fold reads `linkq`, `linkTo` and `linked` from it. */
  searchParams: Record<string, string | string[] | undefined>;
  /** "New record from the selected text" (components/CandidateForm.tsx), made by the Reader. */
  writeRecord: ReactNode;
  revisionDraft?: DraftSpec;
  /** The records that quote this source, in any version (the details page's "Records citing this source"). */
  citing: Result<RecordSummary[]> | null;
  /** The Reader at this version, picking a passage to add to that record (`?addTo=`, "This passage"). */
  addPassageHref: (recordId: string) => string;
  /** What the Reader's context already holds for the labels, links and "already in POII" folds; each is read there otherwise. */
  loaded?: { labels?: SourceLabelsLoaded; links?: LinkView[]; linking?: ReturnType<typeof linkingOf>; recognition?: Result<RecognitionView> };
  /** More of what POII holds, after where it came from: for a file that is not text, its original (ADR-0025 §4). */
  facts?: ReactNode;
  /** More rows of "Technical details" (`<div><dt/><dd/></div>`): for a file, its original's SHA-256 and what read it. */
  technical?: ReactNode;
}) {
  const { source, revision } = view;
  const origin = originEntries(source.origin);
  const fold = detailsFoldParam(searchParams.fold);
  const linking = fold === 'links' || ['linkq', 'linkTo', 'linked'].some(key => searchParams[key] !== undefined);
  const quoted = source.recordCount;
  // A change made here goes back here (lib/reading.ts readingReturn), at the version being read.
  const back = (
    <>
      <input type="hidden" name="readSource" value={source.id} />
      {revision.isCurrent ? null : <input type="hidden" name="readRevision" value={revision.id} />}
      <input type="hidden" name="readPanel" value="details" />
    </>
  );
  return (
    <section className={d.panel} id="reader-details" aria-labelledby="reader-details-title" data-testid="reader-details">
      <h2 id="reader-details-title" className={d.title}>Details</h2>
      <p className={d.lead}>About this source. Nothing here changes what was said in it.</p>
      <p className={`row tags ${d.tags}`}>
        <CodeTag terms={sourceKindTerms} code={source.kind} testId="details-kind" />
        <AiBadge allowed={source.aiAllowed} />
        {source.archivedAt ? (
          <span className="tag warn" data-testid="details-archived">
            Archived since {formatTime(source.archivedAt)}
          </span>
        ) : null}
      </p>

      <details className={d.fold} open data-testid="details-from-fold">
        <summary>Where it came from</summary>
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
        {facts}
      </details>

      <details className={d.fold} open data-testid="details-ai-fold">
        <summary>AI and this source</summary>
        <div className={d.body}>
          <p className={d.lead} data-testid="details-ai-state">
            {source.aiAllowed
              ? 'This source may be sent to an AI provider, only when you ask. Marking it “Never send to AI” also covers every record made from it.'
              : 'This source and every record made from it are never sent to an AI provider.'}
          </p>
          <ActionForm action={updateSourceAction} aria-label="AI permission" testId="details-never-send">
            <input type="hidden" name="sourceId" value={source.id} />
            <input type="hidden" name="aiAllowed" value={source.aiAllowed ? 'false' : 'true'} />
            {back}
            <SubmitButton className="secondary">{source.aiAllowed ? 'Never send to AI' : 'Allow sending to AI'}</SubmitButton>
          </ActionForm>
          {aiHref ? (
            <>
              <p className={d.links}>
                <a className={`button secondary ${d.ghost}`} href={aiHref} data-testid="reader-ai">
                  Find decisions in this file
                </a>
              </p>
              <p className={d.lead}>Shows what would be sent and its cost first; what it finds waits for your review.</p>
            </>
          ) : null}
        </div>
      </details>

      <details className={d.fold} open={fold === 'write'} data-testid="details-write-fold">
        <summary>Write a record</summary>
        <div className={d.body}>{writeRecord}</div>
      </details>

      {/* The records that quote this source, in any version: the marks of this version are the panel's "Marks"; this
          list also holds the records that quote another version only. */}
      <details className={d.fold} data-testid="details-citing-fold">
        <summary>
          Records that quote it <span className={d.count}>{quoted}</span>
        </summary>
        <div className={d.body}>
          {!citing ? null : !citing.ok ? (
            <ProblemNotice problem={citing.problem} title="Records could not be loaded." />
          ) : citing.data.length === 0 ? (
            <p className={d.lead}>No records quote this source yet.</p>
          ) : (
            <ul className={`record-list ${d.citing}`} data-testid="citing-records">
              {citing.data.map(r => (
                <li key={r.id}>
                  <a href={`/records/${r.id}`}>{r.title}</a>
                  <div className="row tags">
                    <KindBadge kind={r.kind} />
                    <ReviewBadge state={r.reviewState} />
                    <StatusBadge status={r.lifecycleStatus} />
                    <Attribution by={r.statedByDisplayName} role={r.statedRole} mode={r.statementMode} />
                  </div>
                  {r.reviewState !== 'rejected' ? (
                    <a href={addPassageHref(r.id)} aria-label={`Add another passage from this source: ${r.title}`} data-testid="citing-add-passage">
                      Add another passage from this source
                    </a>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      </details>

      <details className={d.fold} open={fold === 'labels'} data-testid="details-labels-fold">
        <summary>Labels</summary>
        <div className={d.body}>
          {detail ? (
            <SourceLabels source={detail} actors={actors} folded loaded={loaded?.labels} />
          ) : (
            <p className={d.lead}>The labels could not be loaded. Reload the page to try again.</p>
          )}
        </div>
      </details>

      <details className={d.fold} open={linking} data-testid="details-links-fold">
        <summary>Links to other sources</summary>
        <div className={d.body}>
          <SourceLinks sourceId={source.id} searchParams={searchParams} folded links={loaded?.links} linking={loaded?.linking} />
        </div>
      </details>

      <details className={d.fold} open={fold === 'recognition'} data-testid="details-recognition-fold">
        <summary>Already in POII</summary>
        <div className={d.body}>
          <Recognition sourceId={source.id} revisionId={revision.isCurrent ? undefined : revision.id} folded loaded={loaded?.recognition} />
        </div>
      </details>

      <details className={d.fold} open={!revision.isCurrent} data-testid="details-versions-fold">
        <summary id="reader-details-versions">
          Versions <span className={d.count} data-testid="details-version-count">{source.revisionCount}</span>
        </summary>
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
        <details className={d.fold} data-testid="details-add-version">
          <summary>Add a version</summary>
          {revision.reading ? (
            // ADR-0025 §5: a source that is a file takes a new version of the file (other bytes), read as the first was.
            // The form goes to the reading job's page, as on the source's details page.
            <DraftForm action={addRevisionAction} aria-label="Add revision" draft={revisionDraft}>
              <input type="hidden" name="sourceId" value={source.id} />
              <input type="hidden" name="fileSource" value="1" />
              <label htmlFor="rev-file">New version of the file</label>
              <FileSendField id="rev-file" name="file" accept={FILE_ONLY_ACCEPT} sourceId={source.id} describedBy="rev-file-hint" />
              <label htmlFor="rev-note">Note</label>
              <input id="rev-note" name="note" maxLength={2000} />
              <p className="hint" id="rev-file-hint">
                The same file again changes nothing. POII keeps the new file unchanged, reads it, and looks for every quoted
                passage in its text, marking each one unchanged, moved or not found.
              </p>
              <SubmitButton className="secondary">Add revision</SubmitButton>
            </DraftForm>
          ) : (
            <DraftForm action={addRevisionAction} aria-label="Add revision" draft={revisionDraft}>
              <input type="hidden" name="sourceId" value={source.id} />
              {/* Back to the Reader at the new version, this part open. */}
              <input type="hidden" name="readSource" value={source.id} />
              <input type="hidden" name="readPanel" value="details" />
              <label htmlFor="rev-content">New content</label>
              <textarea id="rev-content" name="content" className="short raw" spellCheck={false} />
              <label htmlFor="rev-file">…or upload a file</label>
              <input id="rev-file" name="file" type="file" accept=".md,.markdown,.txt,.json,text/plain,text/markdown" />
              <label htmlFor="rev-note">Note</label>
              <input id="rev-note" name="note" maxLength={2000} />
              <p className="hint">
                Identical content changes nothing. POII looks for every quoted passage in the new version and marks each one
                unchanged, moved or not found.
              </p>
              <SubmitButton className="secondary">Add revision</SubmitButton>
            </DraftForm>
          )}
        </details>
      </details>

      <details className={d.fold} data-testid="details-share-fold">
        <summary>{shareHref ? 'Share and archive' : 'Archive'}</summary>
        <div className={d.body}>
          {shareHref ? (
            <p className={d.links}>
              <a className={`button secondary ${d.ghost}`} href={shareHref} data-testid="share-item">
                Share by link
              </a>
            </p>
          ) : null}
          <p className={d.lead} data-testid="details-archive-state">
            {source.archivedAt
              ? 'This source is archived: hidden from the usual list and left out of context packs. Unarchive it before quoting it in new records.'
              : 'Archived sources are hidden from the usual list and left out of context packs. Nothing is deleted.'}
          </p>
          <ActionForm action={updateSourceAction} aria-label="Archive" testId="details-archive">
            <input type="hidden" name="sourceId" value={source.id} />
            <input type="hidden" name="archived" value={source.archivedAt ? 'false' : 'true'} />
            {back}
            <SubmitButton className="secondary">{source.archivedAt ? 'Unarchive' : 'Archive'}</SubmitButton>
          </ActionForm>
        </div>
      </details>

      <details className={d.fold} data-testid="details-delete-fold">
        <summary>Delete</summary>
        <div className={d.body}>
          <div className={d.two}>
            <div className={d.lost}>
              <p className={d.twoTitle}>What is lost</p>
              <ul>
                <li>The text of this source and its search entries, at once. This cannot be undone.</li>
                {quoted ? (
                  <li>
                    The passages {quoted === 1 ? 'its record quotes' : `its ${quoted} records quote`}: they can no longer be
                    shown.
                  </li>
                ) : null}
              </ul>
            </div>
            <div>
              <p className={d.twoTitle}>What stays</p>
              <ul>
                {quoted ? <li>{quoted === 1 ? 'The record' : `The ${quoted} records`}, with their history and who confirmed them.</li> : null}
                <li>A line in every later export saying this source is unavailable (deleted).</li>
              </ul>
            </div>
          </div>
          <p className={d.lead}>To hide a source without losing it, archive it instead.</p>
          <ActionForm action={deleteSourceAction} aria-label="Delete source" testId="details-delete">
            <input type="hidden" name="sourceId" value={source.id} />
            <label htmlFor="del-reason">Reason (optional)</label>
            <input id="del-reason" name="reason" maxLength={2000} />
            <label className="check">
              <input type="checkbox" name="confirmDelete" required /> I understand that derived evidence becomes unavailable
            </label>
            <SubmitButton className="danger">Delete source</SubmitButton>
          </ActionForm>
        </div>
      </details>

      <details className={d.fold} data-testid="details-technical">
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
          {technical}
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
    </section>
  );
}
