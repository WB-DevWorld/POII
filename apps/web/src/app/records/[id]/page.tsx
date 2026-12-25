import type { Metadata } from 'next';
import type { ActorView, RecordDetail, RecordKnownBy, RecordPageResponse, RecordSummary } from '@poii/contracts';
import { lifecycleStatuses } from '@poii/contracts';
import {
  confirmRecordAction,
  deleteRecordAction,
  rejectRecordAction,
  removeEvidenceAction,
  setStatusAction,
  updateRecordAction,
} from '@/app/actions';
import { DraftForm } from '@/app/offline/DraftForm';
import { OfflineMark } from '@/app/offline/OfflineMark';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { AiBadge, AnchorBadge, CodeTag, KindBadge, RetoldTag, ReviewBadge, StatusBadge, TimeValue } from '@/components/Badges';
import { PageNotice } from '@/components/PageNotice';
import { PlainConfirmLead, ReplaceChoice, ReplaceEarlier } from '@/components/ReplaceChoice';
import { RecordStory } from '@/components/RecordStory';
import { ProblemNotice } from '@/components/ProblemNotice';
import { RecordFields, TimeInputs } from '@/components/RecordFields';
import { INSTEAD, insteadOf } from '@/lib/confirm-refused';
import { meTry } from '@/lib/me';
import { apiTry, query, type Result } from '@/lib/api';
import { sharingHref } from '@/lib/share-links';
import { actorName, conflictSourceList, conflictsFor, formatDay, formatTime, inputFromIso } from '@/lib/format';
import { citationWhere, placeWords } from '@/lib/file-parts';
import {
  authorityTerms,
  changeKindTerms,
  codeTitle,
  evidenceRoleTerms,
  knownByStateTerms,
  labelOf,
  lifecycleStatusTerms,
  recordKindTerms,
  statedRoleTerms,
  statementModeTerms,
  timeStatusTerms,
} from '@/lib/labels';
import { first, type SearchParams } from '@/lib/notices';
import { draftSpec } from '@/lib/offline-drafts-forms';
import { offlinePerson } from '@/lib/offline-person';
import { recordDerived, recordNotKept } from '@/lib/offline-store';
import { readerPassageHref } from '@/lib/offsets';
import s from './record.module.css';

/** The stages the story's side panel offers in one press (sketch 4); "Change stage" below offers every one. */
const QUICK_STAGES = ['decided', 'implemented', 'observed'] as const;
const STAGE_HINT: Record<(typeof QUICK_STAGES)[number], string> = {
  decided: 'agreed, not built yet',
  implemented: 'built and released',
  observed: 'working for real',
};

// One record. By the rules of ADR-0023 §6 the page opens with the record's sentence and tells it as a story: the quote
// it came from, with the way back to where it was said, and what happened to it since (components/RecordStory.tsx, which
// is also the history as a list, every version in order). Each quoted passage leads with its words. Ids, version and
// revision numbers, positions, codes and the full data of each version sit under "Technical details", closed until
// opened, where support, scripts and agents still find them (ADR-0014 §1).

export const metadata: Metadata = { title: 'Record' };

type Params = Promise<{ id: string }>;

function shortId(id: string) {
  return id.slice(-8);
}

export default async function RecordPage({ params, searchParams }: { params: Params; searchParams: SearchParams }) {
  const { id } = await params;
  const sp = await searchParams;
  // Everything the page shows in one call (GET /v1/records/:id/page, owner's page budget), beside who is asking.
  const replaceQuery = (first(sp.replace) ?? '').trim().slice(0, 200);
  // After "it was already replaced by …": the record to replace instead (lib/confirm-refused.ts).
  const insteadId = insteadOf(first(sp[INSTEAD]));
  const [pageResult, me, person, insteadResult] = await Promise.all([
    apiTry<RecordPageResponse>(`/v1/records/${encodeURIComponent(id)}/page${query({ replace: replaceQuery || undefined })}`),
    meTry(),
    offlinePerson(),
    insteadId ? apiTry<RecordDetail>(`/v1/records/${insteadId}`) : null,
  ]);
  const result: Result<RecordDetail> = pageResult.ok ? { ok: true, data: pageResult.data.record } : pageResult;
  const actors: Result<ActorView[]> = pageResult.ok ? { ok: true, data: pageResult.data.actors } : pageResult;

  if (!result.ok) {
    return (
      <section>
        <h1>Record</h1>
        <PageNotice notice={sp.notice} />
        {result.problem.status === 404 ? (
          <p className="notice warn" role="status">
            This record does not exist or was deleted. Nothing else changed. Open another from the list of records.
          </p>
        ) : (
          <ProblemNotice problem={result.problem} title="The record could not be shown." />
        )}
        <p>
          <a href="/records">Back to records</a>
        </p>
      </section>
    );
  }

  const record = result.data;
  // "Does it replace an earlier decision?" (components/ReplaceChoice.tsx): asked of a decision that names none while
  // others count as decided, before the plain Confirm; after a plain Confirm, `?replace=` (the notice's "Choose which").
  const namesNone = record.kind === 'decision' && !record.supersedesRecordId && record.reviewState !== 'rejected';
  const page = (pageResult as { ok: true; data: RecordPageResponse }).data;
  const around: Result<RecordSummary[]> | null = page.around ? { ok: true, data: page.around } : null;
  const knownBy: Result<RecordKnownBy> | null = page.knownBy && !('problem' in page.knownBy) ? { ok: true, data: page.knownBy } : null;
  const known = knownBy?.ok ? knownBy.data : null;
  const canConfirm = me.ok ? me.data.capabilities.canConfirm : true;
  const canDelete = me.ok ? me.data.capabilities.canDelete : true;
  const isCandidate = record.reviewState === 'candidate';
  const isConfirmed = record.reviewState === 'confirmed';
  const instead = isCandidate && insteadResult?.ok && insteadResult.data.id !== record.id ? insteadResult.data : null;
  const replaces = instead ?? record.supersedes;
  const antecedentTitle = (antecedentId: string | null) =>
    antecedentId && record.supersedes?.id === antecedentId ? record.supersedes.title : null;
  // Typed drafts (ADR-0015 §10): kept on the device when they cannot be sent, never for never-send material.
  const draft = (form: 'record-confirm' | 'record-reject' | 'record-stage' | 'record-edit') =>
    draftSpec(person, form, [record.id], `record:${record.id}`, recordDerived(record));
  const conflicts = record.timeConflicts ?? [];
  // The API lets a proposer change a candidate's evidence; on a confirmed record it asks for authority.
  const canChangeEvidence = isCandidate || (isConfirmed && canConfirm);
  // The sources this record already cites, once each: the likeliest place for the next passage.
  const citedSources = [
    ...new Map(
      record.evidence.filter(e => e.available && e.sourceId).map(e => [e.sourceId as string, e.sourceTitle ?? 'Source'] as const),
    ),
  ];
  // What a competing time value can be said to come from: those sources, and any other a stored value names.
  const timeSources = conflictSourceList(citedSources.map(([sourceId, title]) => ({ id: sourceId, title })), conflicts);
  // The story's side panel (sketch 4): for a decision or a requirement that is not rejected, to whoever may propose.
  const canPropose = me.ok ? me.data.capabilities.canPropose : false;
  // Share links (ADR-0016 slice 2): only a confirmed record's story leaves POII, and only the owner shares.
  const canShare = me.ok && (me.data.allowed?.includes('share') ?? false) && record.reviewState === 'confirmed';
  const sidePanel = canPropose && record.reviewState !== 'rejected' && (record.kind === 'decision' || record.kind === 'requirement');
  // One press changes only the stage and keeps the observed time as it is; competing observed times need "Edit".
  const quickStageOk = record.observedAtStatus !== 'conflicting';
  // Of the decisions in force only what this page uses, worked out by the API (GET /v1/records/:id/page).
  const thisCurrent = page.decisions?.selected ?? undefined;
  // Replaced by a decision whose approval names this one: the record itself has no successor to show.
  const replacing = page.decisions?.replacedBy;
  const replacedNow = isConfirmed && !record.supersededBy.some(r => r.reviewState === 'confirmed') && replacing ? { record: replacing.by } : undefined;
  const offer = namesNone ? page.decisions?.replaceChoices ?? null : null;
  const askReplace = !!offer && offer.total > 0 && isCandidate && canConfirm && !instead;
  const askEarlier =
    !!offer && offer.total > 0 && first(sp.replace) !== undefined && !!thisCurrent && !thisCurrent.replaced.length &&
    !thisCurrent.approval.antecedentRecordId && canPropose && canConfirm;
  const replaceFind = { action: `/records/${encodeURIComponent(record.id)}`, hidden: {}, query: replaceQuery };

  return (
    <section className={s.record}>
      <p className="crumbs">
        <a href="/records">Records</a>
      </p>
      <h1 data-testid="record-title">{record.title}</h1>
      <p className="row tags">
        <KindBadge kind={record.kind} />
        <ReviewBadge state={record.reviewState} />
        <StatusBadge status={record.lifecycleStatus} />
        {record.supersededBy.some(s => s.reviewState === 'confirmed') || replacedNow ? (
          <span className="tag open" data-code="superseded" title="A confirmed record replaced this one">replaced</span>
        ) : record.supersededBy.length ? (
          <span className="tag" data-code="replacement_pending" title="A replacement is awaiting review">replacement awaiting review</span>
        ) : null}
        <AiBadge allowed={record.aiAllowed} />
      </p>
      <p className="lede" data-testid="page-purpose">
        Where this {labelOf(recordKindTerms, record.kind).toLowerCase()} came from, who said it and who confirmed it, and what happened to it since.
      </p>
      <OfflineMark item={`record:${record.id}`} notKept={recordNotKept(record)} />
      <PageNotice notice={sp.notice} link={namesNone ? `/records/${encodeURIComponent(record.id)}?replace=#replace-earlier` : null} />
      {replacedNow ? (
        <p className="notice warn" role="status" data-testid="record-replaced-now">
          No longer current: <a href={`/records/${replacedNow.record.id}`}>{replacedNow.record.title}</a> replaced it.
        </p>
      ) : null}
      {askEarlier && offer ? (
        <ReplaceEarlier recordId={record.id} choices={offer.shown} total={offer.total} find={replaceFind} id="record-earlier" testId="record-earlier" />
      ) : null}
      {record.reviewState === 'rejected' ? (
        <p className="notice danger" role="status">
          Rejected {formatTime(record.rejectedAt)}
          {record.rejectionReason ? `: ${record.rejectionReason}` : ''}
        </p>
      ) : null}
      {isCandidate && canConfirm ? (
        // The decision this page waits for comes first (the record sketch keeps it beside the story), not at the end.
        <section className={`card ${s.review}`} aria-labelledby="review-now" data-testid="review-now">
          <h2 id="review-now" className={s.head}>Waiting for your review</h2>
          {/* Side by side in a wide card; with the question about an earlier decision, the plain Confirm and Reject stand
              one under the other beside it, so neither side is left empty. */}
          <div className={`${s.answers}${askReplace ? ` ${s.asks}` : ''}`}>
            <div>
              <h3>Confirm</h3>
              <p data-testid="antecedent-preview">
                {replaces ? (
                  <>
                    Confirming records that this replaces <a href={`/records/${replaces.id}`}>{replaces.title}</a>, which then stops being current.
                  </>
                ) : askReplace ? (
                  'Confirming it on its own replaces no earlier decision. If it does replace one, choose it first.'
                ) : (
                  'Confirming replaces no earlier record.'
                )}
              </p>
              {me.ok ? (
                <p className="hint">
                  You confirm as {me.data.actor.displayName}
                  {me.data.actor.authority ? ` with ${labelOf(authorityTerms, me.data.actor.authority)} authority` : ''}. Your name and the time are recorded.
                </p>
              ) : null}
              {askReplace && offer ? (
                <ReplaceChoice
                  recordId={record.id}
                  choices={offer.shown}
                  total={offer.total}
                  find={replaceFind}
                  draft={draftSpec(person, 'record-replace', [record.id], `record:${record.id}`, recordDerived(record))}
                  id="record-replace"
                  testId="record-replace"
                />
              ) : null}
            </div>
            <DraftForm action={confirmRecordAction} className={s.form} aria-label="Confirm record" draft={draft('record-confirm')}>
              <input type="hidden" name="recordId" value={record.id} />
              {instead ? <input type="hidden" name="antecedentRecordId" value={instead.id} /> : null}
              {askReplace ? <PlainConfirmLead /> : null}
              <label htmlFor="confirm-note">Note (optional)</label>
              <input id="confirm-note" name="note" maxLength={2000} />
              <SubmitButton>Confirm</SubmitButton>
            </DraftForm>
            <div>
              <h3>Reject</h3>
              <p className="hint">The record is kept for history with your reason. It cannot be confirmed afterwards.</p>
              <DraftForm action={rejectRecordAction} className={s.form} aria-label="Reject record" draft={draft('record-reject')}>
                <input type="hidden" name="recordId" value={record.id} />
                <label htmlFor="reject-reason">Reason</label>
                <input id="reject-reason" name="reason" required maxLength={2000} />
                <SubmitButton className="secondary">Reject</SubmitButton>
              </DraftForm>
            </div>
          </div>
        </section>
      ) : null}
      <div className={s.storyRow}>
        <RecordStory record={record} related={around?.ok ? around.data : []} />
        {sidePanel || known ? (
          // Sketch 4, "A decision, told as a story": where it stands and what can be done, beside the story.
          <aside className={s.side} aria-label="Where it stands and what you can do" data-testid="story-side">
            {sidePanel ? (
              <>
                <section className="card" aria-labelledby="where-it-stands">
                  <h2 id="where-it-stands" className={s.head}>Where does it stand?</h2>
                  <ul className={s.stages} role="list">
                    {QUICK_STAGES.map(stage => (
                      <li key={stage}>
                        {record.lifecycleStatus === stage ? (
                          <p className={`${s.stage} ${s.stageNow}`} data-code={stage} data-testid="stage-now">
                            <strong className={s.stageWord}>{labelOf(lifecycleStatusTerms, stage)}</strong>
                            <span className={s.stageHint}>now · {STAGE_HINT[stage]}</span>
                          </p>
                        ) : quickStageOk ? (
                          <ActionForm action={setStatusAction} aria-label={`Set the stage to ${labelOf(lifecycleStatusTerms, stage)}`} testId={`stage-${stage}`}>
                            <input type="hidden" name="recordId" value={record.id} />
                            {/* Keep what is recorded about when it was seen; this only moves the stage. */}
                            <input type="hidden" name="observedAtStatus" value={record.observedAtStatus} />
                            {record.observedAtStatus === 'known' ? <input type="hidden" name="observedAt" value={inputFromIso(record.observedAt)} /> : null}
                            <SubmitButton className={`secondary ${s.stage}`} name="lifecycleStatus" value={stage}>
                              <span className={s.stageWord}>{labelOf(lifecycleStatusTerms, stage)}</span>
                              <span className={s.stageHint}>{STAGE_HINT[stage]}</span>
                            </SubmitButton>
                          </ActionForm>
                        ) : (
                          <p className={s.stage}><span className={s.stageWord}>{labelOf(lifecycleStatusTerms, stage)}</span></p>
                        )}
                      </li>
                    ))}
                  </ul>
                  <p className="hint">
                    {quickStageOk
                      ? 'Changing the stage is saved with your name and the time.'
                      : 'Its time seen in practice has competing values: change the stage under "Edit".'}
                  </p>
                </section>
                <section className="card" aria-label="Change it">
                  <ul className={s.sideLinks}>
                    <li>
                      <a className="button secondary" href={`/records/${record.id}?edit=1#edit`}>
                        {isConfirmed ? 'Edit its stage and times' : 'Edit the wording (keeps history)'}
                      </a>
                    </li>
                    <li>
                      <a className="button secondary" href={`/records/${record.id}/supersede`}>Replace with a newer {labelOf(recordKindTerms, record.kind).toLowerCase()}</a>
                    </li>
                    {canChangeEvidence ? (
                      <li>
                        <a className="button secondary" href="#cite-another">Add more evidence</a>
                      </li>
                    ) : null}
                  </ul>
                </section>
              </>
            ) : null}
            {known ? <KnownByBox known={known} kind={record.kind} /> : null}
          </aside>
        ) : null}
        {/* Under the story, and beside the panel where that is the longer of the two (record.module.css). */}
        <div className={s.who}>
          <div className="card" data-testid="attribution-block">
            <h2 className={s.head}>Who said it</h2>
            <p className="hint">Where the statement came from. Saying something is not confirming it.</p>
            <dl className={`pairs ${s.whoPairs}`}>
              <dt>Said by</dt>
              <dd>{record.statedByDisplayName ? actorName(record.statedByDisplayName) : <span className="tag warn" data-code="unknown">not recorded</span>}</dd>
              <dt>In the role of</dt>
              <dd>
                <CodeTag terms={statedRoleTerms} code={record.statedRole} testId="stated-role" />
              </dd>
              <dt>How it was captured</dt>
              <dd>
                <CodeTag terms={statementModeTerms} code={record.statementMode} testId="statement-mode" />
              </dd>
            </dl>
          </div>
          <div className="card" data-testid="approval-block">
            <h2 className={s.head}>Who confirmed it</h2>
            <p className="hint">Who confirmed it, with what authority, and which earlier record it replaced.</p>
            {record.approvals.length === 0 ? (
              <p data-testid="approval-summary">
                <strong>Not confirmed.</strong>{' '}
                {isCandidate ? 'It is awaiting review until a person with authority confirms it. Exports and agents treat it as unconfirmed.' : null}
              </p>
            ) : (
              <ul className="plain">
                {record.approvals.map(a => {
                  const replacedTitle = antecedentTitle(a.antecedentRecordId);
                  return (
                    <li key={a.id} data-testid="approval-summary">
                      Confirmed by <strong>{a.approvedByDisplayName}</strong> with{' '}
                      <strong data-code={a.authority} title={codeTitle(authorityTerms, a.authority)}>{labelOf(authorityTerms, a.authority)}</strong> authority on{' '}
                      <time dateTime={a.approvedAt}>{formatTime(a.approvedAt)}</time>
                      {a.antecedentRecordId ? (
                        <>
                          , replacing{' '}
                          <a href={`/records/${a.antecedentRecordId}`}>{replacedTitle ?? `record …${shortId(a.antecedentRecordId)}`}</a>
                        </>
                      ) : (
                        ', replacing no earlier record'
                      )}
                      .{a.note ? <div className="hint">Note: {a.note}</div> : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      </div>
      {record.body ? <div className={`record-body ${s.body}`}>{record.body}</div> : null}

      <section className="card" aria-labelledby="record-times">
        <h2 id="record-times" className={s.head}>Times</h2>
        <dl className={`meta ${s.times}`}>
          <div>
            <dt>Saved in POII</dt>
            <dd>{formatTime(record.recordedAt)}</dd>
          </div>
          <div>
            <dt>True from (effective)</dt>
            <dd data-testid="time-effective">
              <RecordTime value={record.effectiveAt} status={record.effectiveAtStatus} conflicts={conflictsFor('effective', conflicts)} sources={timeSources} />
            </dd>
          </div>
          <div>
            <dt>Seen in practice (observed)</dt>
            <dd data-testid="time-observed">
              <RecordTime value={record.observedAt} status={record.observedAtStatus} conflicts={conflictsFor('observed', conflicts)} sources={timeSources} />
            </dd>
          </div>
        </dl>
      </section>

      <section className="card" aria-labelledby="record-evidence">
      <h2 id="record-evidence" className={s.head}>Evidence</h2>
      <ul className={`evidence ${s.passages}`} data-testid="evidence-list">
        {record.evidence.map(e => (
          // The words first; then where they are from; what kind of evidence it is and whether it still matches, as tags.
          <li key={e.id} className={e.available ? '' : 'unavailable'}>
            {e.available ? <blockquote className={s.quoted}><mark>{e.locator.excerpt}</mark></blockquote> : null}
            {e.available && e.sourceId ? (
              <p className={s.evidenceFrom}>
                In{' '}
                {/* A passage opens in the Reader, under its page, sheet or slide for a file (ADR-0025 §4); its words name the place. */}
                <a href={readerPassageHref(e.sourceId, e.revisionId ?? e.locator.revisionId, e.locator.startChar, e.locator.endChar)} data-testid="evidence-link">
                  {e.sourceTitle ?? 'Source'}, {citationWhere(e.locator)}
                </a>
              </p>
            ) : (
              <p className={s.evidenceFrom}>
                {e.sourceTitle ?? 'The source'} was deleted, so this passage can no longer be shown
                {e.locator.place ? ` (it was on ${placeWords(e.locator.place)})` : ''}.
              </p>
            )}
            <div className="row tags">
              <CodeTag terms={evidenceRoleTerms} code={e.role} testId="evidence-role" />
              <AnchorBadge result={e.anchorResult} />
              {e.retold ? <RetoldTag /> : null}
              {e.available ? null : <span className="tag" data-code="unavailable">source deleted</span>}
              {e.sourceAiAllowed === false ? <AiBadge allowed={false} /> : null}
            </div>
            {canChangeEvidence && record.evidence.length > 1 ? (
              <ActionForm action={removeEvidenceAction} aria-label="Remove citation" testId="remove-evidence">
                <input type="hidden" name="recordId" value={record.id} />
                <input type="hidden" name="evidenceId" value={e.id} />
                <SubmitButton className="secondary">Remove this passage</SubmitButton>
              </ActionForm>
            ) : null}
          </li>
        ))}
      </ul>
      {canChangeEvidence ? (
        <div className={s.part} id="cite-another" data-testid="cite-another">
          <h3>Cite another passage</h3>
          <p className="hint">
            A record can quote more than one passage. Open the source that holds it, select the text, and add it to this record.
            {isConfirmed ? ' The record stays confirmed; the change is kept in its history.' : ''}
          </p>
          <ul className="compact">
            {citedSources.map(([sourceId, title]) => (
              <li key={sourceId}>
                <a href={`/sources/${sourceId}/read?addTo=${record.id}#add-evidence`}>{title}</a>
              </li>
            ))}
            <li>
              <a href={`/files?addTo=${record.id}`}>Another source…</a>
            </li>
          </ul>
        </div>
      ) : null}
      </section>

      <section className="card" aria-labelledby="record-replacements">
        <h2 id="record-replacements" className={s.head}>Replacements</h2>
        <dl className="pairs" data-testid="supersession">
          <dt>Replaces</dt>
          <dd>
            {record.supersedes ? (
              <>
                <a href={`/records/${record.supersedes.id}`}>{record.supersedes.title}</a> <ReviewBadge state={record.supersedes.reviewState} />
              </>
            ) : (
              'no earlier record'
            )}
          </dd>
          <dt>Replaced by</dt>
          <dd>
            {record.supersededBy.length ? (
              <ol className="compact">
                {record.supersededBy.map(s => (
                  <li key={s.id}>
                    <a href={`/records/${s.id}`}>{s.title}</a> <ReviewBadge state={s.reviewState} />
                  </li>
                ))}
                {record.supersededByMore ? <li className="hint">Between the last two, more records that are not listed here.</li> : null}
              </ol>
            ) : (
              'nothing yet'
            )}
          </dd>
        </dl>
      </section>

      {record.reviewState !== 'rejected' ? (
        <section className="card" aria-labelledby="record-actions">
          <h2 id="record-actions" className={s.head}>Actions</h2>
          {!me.ok ? <ProblemNotice problem={me.problem} title="POII could not check what you are allowed to do." /> : null}
          <div className={s.answers}>
            <div>
              <h3>Change stage</h3>
              <p className="hint">Where it stands now. Allowed on confirmed records too; the change is kept in the history.</p>
              <DraftForm action={setStatusAction} className={s.form} aria-label="Change stage" draft={draft('record-stage')}>
                <input type="hidden" name="recordId" value={record.id} />
                <label htmlFor="status-status">Stage</label>
                <select id="status-status" name="lifecycleStatus" defaultValue={record.lifecycleStatus}>
                  {lifecycleStatuses.map(s => (
                    <option key={s} value={s}>{labelOf(lifecycleStatusTerms, s)}</option>
                  ))}
                </select>
                <div className="inline-fields">
                  <div>
                    <label htmlFor="status-obs-status">Time seen in practice</label>
                    <select id="status-obs-status" name="observedAtStatus" defaultValue={record.observedAtStatus === 'conflicting' ? 'unknown' : record.observedAtStatus}>
                      <option value="known">{labelOf(timeStatusTerms, 'known')}</option>
                      <option value="unknown">{labelOf(timeStatusTerms, 'unknown')}</option>
                      <option value="not_applicable">{labelOf(timeStatusTerms, 'not_applicable')}</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="status-obs-at">Seen at (UTC), if known</label>
                    <input id="status-obs-at" name="observedAt" type="datetime-local" defaultValue={inputFromIso(record.observedAt)} />
                  </div>
                </div>
                <label htmlFor="status-note">Note (optional)</label>
                <input id="status-note" name="note" maxLength={2000} />
                <SubmitButton className="secondary">Set stage</SubmitButton>
              </DraftForm>
            </div>
            <div>
              <h3>Replace with a new version</h3>
              <p className="hint">
                Write a new record, starting from this one&apos;s evidence. It is saved for review, and once confirmed it replaces this
                record. Until then this record stays current, unchanged.
              </p>
              <a className="button secondary" href={`/records/${record.id}/supersede`}>Write a replacement…</a>
            </div>
          </div>
        </section>
      ) : (
        <>
          <h2>Actions</h2>
          {!me.ok ? <ProblemNotice problem={me.problem} title="POII could not check what you are allowed to do." /> : null}
        </>
      )}

      {record.reviewState !== 'rejected' ? (
        <details className={`card edit ${s.foldCard}`} id="edit" open={first(sp.edit) === '1'}>
          <summary className="fold">
            <strong>Edit</strong>
            {isConfirmed ? <span className="muted"> (stage and times only)</span> : null}
          </summary>
          {isConfirmed ? (
            <p className="hint">
              A confirmed record keeps its title, text, kind and who said it, so the confirmation still means what was confirmed.
              To change those, replace it with a new version. Its stage and times can still change.
            </p>
          ) : null}
          <DraftForm action={updateRecordAction} className={s.form} aria-label="Edit record" draft={draft('record-edit')}>
            <input type="hidden" name="recordId" value={record.id} />
            {isConfirmed ? (
              <>
                <label htmlFor="edit-status">Stage</label>
                <select id="edit-status" name="lifecycleStatus" defaultValue={record.lifecycleStatus}>
                  {lifecycleStatuses.map(s => (
                    <option key={s} value={s}>{labelOf(lifecycleStatusTerms, s)}</option>
                  ))}
                </select>
                <TimeInputs field="effective" idPrefix="edit" status={record.effectiveAtStatus} value={record.effectiveAt} conflicts={conflicts} sources={timeSources} />
                <TimeInputs field="observed" idPrefix="edit" status={record.observedAtStatus} value={record.observedAt} conflicts={conflicts} sources={timeSources} />
              </>
            ) : (
              <RecordFields idPrefix="edit" actors={actors.ok ? actors.data : []} defaults={{ ...record, timeConflicts: conflicts }} conflictSources={timeSources} />
            )}
            <label htmlFor="edit-note">Change note (optional)</label>
            <input id="edit-note" name="note" maxLength={2000} />
            <SubmitButton>Save changes</SubmitButton>
          </DraftForm>
        </details>
      ) : null}

      {canShare ? (
        <div className="card" data-testid="share-item">
          <h3 className={s.head}>Share by link</h3>
          <p className="hint">Let someone outside POII read this record’s story, read only, without an account.</p>
          <a className="button secondary" href={sharingHref({ kind: 'story', targetId: record.id })}>Share…</a>
        </div>
      ) : null}

      <details className={`card ${s.foldCard}`} data-testid="technical-details">
        <summary className="fold">
          <strong>Technical details</strong> <span className="muted">(ids, codes and versions used by the API, exports and agents)</span>
        </summary>
        <h3 className={s.techTitle}>This record</h3>
        <dl className="pairs mono">
          <dt>id</dt>
          <dd>{record.id}</dd>
          <dt>kind</dt>
          <dd>{record.kind}</dd>
          <dt>reviewState</dt>
          <dd>{record.reviewState}</dd>
          <dt>lifecycleStatus</dt>
          <dd>{record.lifecycleStatus}</dd>
          <dt>statedRole</dt>
          <dd>{record.statedRole}</dd>
          <dt>statementMode</dt>
          <dd>{record.statementMode}</dd>
          <dt>effectiveAtStatus</dt>
          <dd>{record.effectiveAtStatus}</dd>
          <dt>observedAtStatus</dt>
          <dd>{record.observedAtStatus}</dd>
          <dt>aiAllowed</dt>
          <dd>{String(record.aiAllowed)}</dd>
          <dt>supersedesRecordId</dt>
          <dd>{record.supersedes?.id ?? 'null'}</dd>
          <dt>versionNo</dt>
          <dd>{record.versionNo}</dd>
        </dl>

        <h3 className={s.techTitle}>Its quoted passages</h3>
        <ol className={s.techList} data-testid="evidence-technical">
          {record.evidence.map(e => (
            <li key={e.id}>
              <dl className="pairs mono">
                <dt>evidence id</dt>
                <dd>{e.id}</dd>
                <dt>role</dt>
                <dd>{e.role}</dd>
                <dt>anchorResult</dt>
                <dd>{e.anchorResult}</dd>
                <dt>{e.available ? 'sourceId' : 'originalSourceId (source deleted)'}</dt>
                <dd>{e.sourceId ?? e.originalSourceId}</dd>
                <dt>revision</dt>
                <dd>
                  {e.revisionNo ?? 'not known'} ({e.revisionId ?? e.locator.revisionId})
                </dd>
                <dt>startChar–endChar</dt>
                <dd>
                  {e.locator.startChar}–{e.locator.endChar}
                </dd>
              </dl>
            </li>
          ))}
        </ol>

        {/* The story above tells the same history as a list, in words; this is every version with its number and data. */}
        <h3 className={s.techTitle}>Every version</h3>
        <div className="table-wrap">
          <table data-testid="versions">
            <thead>
              <tr>
                <th scope="col">Version</th>
                <th scope="col">Change</th>
                <th scope="col">By</th>
                <th scope="col">At</th>
                <th scope="col">Note</th>
              </tr>
            </thead>
            <tbody>
              {record.versions
                .slice()
                .sort((a, b) => b.versionNo - a.versionNo)
                .map(v => (
                  <tr key={v.versionNo}>
                    <td>{v.versionNo}</td>
                    <td data-code={v.changeKind} title={codeTitle(changeKindTerms, v.changeKind)}>{labelOf(changeKindTerms, v.changeKind)}</td>
                    <td>{actorName(v.changedByDisplayName)}</td>
                    <td className="nowrap">{formatTime(v.changedAt)}</td>
                    <td>
                      {v.note ?? ''}
                      <details>
                        <summary className="hint fold">full data of this version</summary>
                        <pre className="snapshot">{JSON.stringify(v.snapshot, null, 2)}</pre>
                      </details>
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
        <p className="hint">
          What each code means is in the <a href="/glossary">glossary</a>.
        </p>
      </details>

      {canDelete ? (
        <details className={`card danger-zone ${s.foldCard}`}>
          <summary className="fold">
            <strong>Delete this record</strong>
          </summary>
          <p className="hint">
            The record and its links to evidence are removed for good; this cannot be undone. The sources stay. POII refuses
            while a confirmed record names this one as the record it replaced, so the history stays intact.
          </p>
          <ActionForm action={deleteRecordAction} className={s.form} aria-label="Delete record">
            <input type="hidden" name="recordId" value={record.id} />
            <label className="check">
              <input type="checkbox" name="confirmDelete" required /> Yes, delete this record
            </label>
            <SubmitButton className="danger">Delete record</SubmitButton>
          </ActionForm>
        </details>
      ) : null}
    </section>
  );
}

/** A record's time as the page dates things; one that is not known, or that sources disagree on, as TimeValue says it. */
function RecordTime(props: Parameters<typeof TimeValue>[0]) {
  return props.status === 'known' && props.value ? <time dateTime={props.value}>{formatTime(props.value)}</time> : <TimeValue {...props} />;
}

/** Kinds of record the files for coding agents hold (the API's AGENT_INSTRUCTION_KINDS, #19). */
const AGENT_FILE_KINDS: ReadonlySet<string> = new Set(['decision', 'requirement']);

/** One export's state about this record: the word, with its code kept in data-code and the tooltip. */
function KnownState({ state }: { state: RecordKnownBy['packs'][number]['state'] }) {
  return (
    <span className={s.knownState} data-code={state} title={codeTitle(knownByStateTerms, state)} data-testid="known-by-state">
      {labelOf(knownByStateTerms, state)}
    </span>
  );
}

/**
 * Sketch 4, "Do your AI tools know?": what the files for coding agents, the newest packs for AI and the tools reading
 * POII live were given about this record, and whether that still matches it. Making a new export is one step away.
 */
function KnownByBox({ known, kind }: { known: RecordKnownBy; kind: string }) {
  const agentKind = AGENT_FILE_KINDS.has(kind);
  return (
    <section className="card" aria-labelledby="known-by" data-testid="known-by">
      <h2 id="known-by" className={s.head}>Do your AI tools know?</h2>
      <ul className={s.known} role="list">
        <li data-testid="known-by-agent-files">
          <span className={s.knownWhat}>
            Files for coding agents <span className={s.stageHint}>AGENTS.md, CLAUDE.md</span>
          </span>
          {known.agentFiles ? (
            <span className={s.knownHow}>
              <KnownState state={known.agentFiles.state} />
              <span className={s.stageHint}>made {formatDay(known.agentFiles.generatedAt)}</span>
            </span>
          ) : (
            <span className={s.stageHint}>Never made</span>
          )}
        </li>
        {known.packs.length ? (
          known.packs.map(p => (
            <li key={p.exportRunId} data-testid="known-by-pack">
              <span className={s.knownWhat}>
                <a href={`/export?run=${p.exportRunId}`}>Pack for AI{p.title ? ` “${p.title}”` : ''}</a>
              </span>
              <span className={s.knownHow}>
                <KnownState state={p.state} />
                <span className={s.stageHint}>made {formatDay(p.generatedAt)}</span>
              </span>
            </li>
          ))
        ) : (
          <li data-testid="known-by-pack">
            <span className={s.knownWhat}>Packs for AI</span>
            <span className={s.stageHint}>None made yet</span>
          </li>
        )}
        {known.liveReaderCount ? (
          known.liveReaders.length ? (
            known.liveReaders.map((r, i) => (
              <li key={`${r.name}-${i}`} data-testid="known-by-live">
                <span className={s.knownWhat}>{r.name} reads POII live</span>
                <span className={s.stageHint}>
                  sees each change on its next request · {r.lastUsedAt ? `last used ${formatDay(r.lastUsedAt)}` : 'not used yet'}
                </span>
              </li>
            ))
          ) : (
            <li data-testid="known-by-live">
              <span className={s.knownWhat}>
                {known.liveReaderCount === 1 ? 'One tool reads' : `${known.liveReaderCount} tools read`} POII live
              </span>
              <span className={s.stageHint}>they see each change on their next request</span>
            </li>
          )
        ) : null}
      </ul>
      {known.aiAllowed ? (
        <ul className={s.sideLinks}>
          <li>
            <a className="button secondary" href="/export?for=ai#new-pack">Make an updated pack</a>
          </li>
          {agentKind ? (
            <li>
              <a className="button secondary" href="/export/agent-instructions">Make new files for coding agents</a>
            </li>
          ) : null}
        </ul>
      ) : (
        <p className="hint" data-testid="known-by-never-send">
          It quotes a source marked &quot;Never send to AI&quot;, so packs and files for AI tools leave it out.
        </p>
      )}
    </section>
  );
}
