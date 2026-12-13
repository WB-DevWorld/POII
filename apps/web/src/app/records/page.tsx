import type { Metadata } from 'next';
import type { MeResponse, RecordListItem } from '@poii/contracts';
import { lifecycleStatuses, recordKinds, reviewStates } from '@poii/contracts';
import { confirmRecordAction, rejectRecordAction } from '@/app/actions';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { AiBadge, Attribution, KindBadge, ReviewBadge, StatusBadge } from '@/components/Badges';
import { CurrentFacts, Staleness } from '@/components/CurrentFacts';
import { PageNotice } from '@/components/PageNotice';
import { ProblemNotice } from '@/components/ProblemNotice';
import { apiTry, query } from '@/lib/api';
import { formatTime } from '@/lib/format';
import { labelOf, lifecycleStatusTerms, recordKindTerms, reviewStateTerms } from '@/lib/labels';
import { addToParam as recordIdParam, first, type SearchParams } from '@/lib/notices';
import s from './records.module.css';

// Records, and with `?reviewState=candidate` the list of what waits for review (the menu's "Waiting for review").
// Whoever may confirm can confirm or reject a suggestion right in the list, and lands back on it; replacing an
// earlier decision, editing and evidence stay on the record's own page.
//
// "Decided now" (`?current=true`, ADR-0023 §5) keeps the records that count now: confirmed, and replaced by no
// confirmed record. With `kind=decision` it is the menu's "Current decisions", the page /decisions folded into; each
// row then also says who confirmed it, the chain it replaced, its main evidence and whether it was seen in practice.

const PAGE = 50;

function pick<T extends string>(value: string | undefined, allowed: readonly T[]): T | undefined {
  return value && (allowed as readonly string[]).includes(value) ? (value as T) : undefined;
}

export async function generateMetadata({ searchParams }: { searchParams: SearchParams }): Promise<Metadata> {
  const sp = await searchParams;
  return { title: listTitle(first(sp.reviewState) === 'candidate', first(sp.current) === 'true' && first(sp.kind) === 'decision') };
}

/** The list's own name: what waits for review, the decisions in force, or every record. */
function listTitle(waitingList: boolean, currentDecisions: boolean): string {
  return waitingList ? 'Waiting for review' : currentDecisions ? 'Current decisions' : 'Records';
}

export default async function RecordsPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const kind = pick(first(sp.kind), recordKinds);
  const reviewState = pick(first(sp.reviewState), reviewStates);
  const lifecycleStatus = pick(first(sp.lifecycleStatus), lifecycleStatuses);
  const current = first(sp.current) === 'true' ? 'true' : undefined;
  const offset = Math.max(0, Number(first(sp.offset) ?? 0) || 0);
  const filters = { kind, reviewState, lifecycleStatus, current };
  const [result, me] = await Promise.all([
    apiTry<RecordListItem[]>(`/v1/records${query({ ...filters, limit: PAGE, offset })}`),
    apiTry<MeResponse>('/v1/me'),
  ]);
  const canConfirm = me.ok && me.data.capabilities.canConfirm;
  const waitingList = reviewState === 'candidate';
  const currentDecisions = !!current && kind === 'decision' && !reviewState && !lifecycleStatus;
  // Where a confirm or reject made here comes back to: this list, with its filters (app/actions.ts).
  const here = `/records${query({ ...filters, offset: offset || undefined })}`;

  return (
    <section>
      <h1>{listTitle(waitingList, currentDecisions)}</h1>
      {currentDecisions ? (
        <p className="lede">
          Every confirmed decision that no confirmed record has replaced. POII works this list out fresh on every visit from
          the confirmations and replacements; nothing here is edited by hand. Decisions awaiting review are not listed.
        </p>
      ) : waitingList ? (
        <p className="lede">
          Suggestions nobody has confirmed or rejected yet, newest first. Confirm what was really decided or said; reject
          the rest with a reason. Either way the record is kept with its history. To replace an earlier decision, open the
          record.
        </p>
      ) : (
        <p className="lede">
          Facts, requirements, decisions and open questions, each quoting its evidence. Who said something and who
          confirmed it are shown separately. To add a record, open a <a href="/files">source</a> and select the passage it
          rests on. The words used are explained in the <a href="/glossary">glossary</a>.
        </p>
      )}
      {/* After a plain Confirm while other decisions count (`record=`, lib/notices.ts recordsListReturn): "Choose which". */}
      <PageNotice notice={sp.notice} link={recordIdParam(sp.record) ? `/records/${recordIdParam(sp.record)}?replace=#replace-earlier` : null} />
      <form method="get" className="filters" aria-label="Filter records">
        <div>
          <label htmlFor="f-kind">Kind of record</label>
          <select id="f-kind" name="kind" defaultValue={kind ?? ''}>
            <option value="">Any</option>
            {recordKinds.map(k => (
              <option key={k} value={k}>{labelOf(recordKindTerms, k)}</option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="f-review">Review</label>
          <select id="f-review" name="reviewState" defaultValue={reviewState ?? ''}>
            <option value="">Any</option>
            {reviewStates.map(k => (
              <option key={k} value={k}>{labelOf(reviewStateTerms, k)}</option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="f-status">Stage</label>
          <select id="f-status" name="lifecycleStatus" defaultValue={lifecycleStatus ?? ''}>
            <option value="">Any</option>
            {lifecycleStatuses.map(k => (
              <option key={k} value={k}>{labelOf(lifecycleStatusTerms, k)}</option>
            ))}
          </select>
        </div>
        <label className="check">
          <input type="checkbox" name="current" value="true" defaultChecked={!!current} />
          Decided now: confirmed and not replaced
        </label>
        <div className="filter-actions">
          <button type="submit" className="secondary">Apply</button>
          <a href="/records">Clear</a>
        </div>
      </form>
      {!result.ok ? (
        <ProblemNotice problem={result.problem} title="Records could not be loaded." />
      ) : result.data.length === 0 ? (
        <p className="muted">
          {waitingList
            ? 'Nothing waits for review.'
            : currentDecisions
              ? 'No confirmed decisions yet. Confirm a decision that is awaiting review to see it here.'
              : 'No records match.'}
        </p>
      ) : current ? (
        <ul className="decisions" data-testid="decisions-list">
          {result.data.map(r => (
            <li key={r.id} className="card" data-testid="decision" data-record-id={r.id}>
              <h2 className="decision-title">
                <a href={`/records/${r.id}`}>{r.title}</a>
              </h2>
              <p className="row tags">
                {currentDecisions ? null : <KindBadge kind={r.kind} />}
                <StatusBadge status={r.lifecycleStatus} />
                {r.current ? <Staleness label={r.current.staleness.label} last={r.current.staleness.lastObservedAt} /> : null}
                {!r.aiAllowed ? <AiBadge allowed={false} /> : null}
              </p>
              {r.current ? <CurrentFacts facts={r.current} /> : null}
            </li>
          ))}
        </ul>
      ) : (
        <ul className="record-list" data-testid="records-list">
          {result.data.map(r => (
            <li key={r.id} data-record-id={r.id}>
              <a href={`/records/${r.id}`} className="record-title">{r.title}</a>
              <div className="row tags">
                <KindBadge kind={r.kind} />
                <ReviewBadge state={r.reviewState} />
                <StatusBadge status={r.lifecycleStatus} />
                {r.supersededByReviewState === 'confirmed' ? <span className="tag warn" data-code="superseded" title="A confirmed record replaced this one (supersededByRecordId)">replaced</span> : null}
                {r.supersededByReviewState === 'candidate' ? <span className="tag" data-code="replacement_pending" title="A replacement is awaiting review; this record stays current until it is confirmed">replacement awaiting review</span> : null}
                {r.supersedesRecordId ? <span className="tag" data-code="supersedes" title="This record replaces an earlier one (supersedesRecordId)">replaces an earlier record</span> : null}
                {!r.aiAllowed ? <AiBadge allowed={false} /> : null}
              </div>
              <div className="row tags">
                <Attribution by={r.statedByDisplayName} role={r.statedRole} mode={r.statementMode} />
                <span className="hint">saved {formatTime(r.recordedAt)} · version {r.versionNo}</span>
              </div>
              {r.reviewState === 'candidate' && canConfirm ? (
                <div className={s.review} data-testid="row-review">
                  <ActionForm action={confirmRecordAction} aria-label={`Confirm: ${r.title}`} className={s.confirm} testId="row-confirm">
                    <input type="hidden" name="recordId" value={r.id} />
                    <input type="hidden" name="listReturn" value={here} />
                    <SubmitButton>Confirm</SubmitButton>
                  </ActionForm>
                  <details className={s.reject}>
                    <summary className="fold">Reject…</summary>
                    <ActionForm action={rejectRecordAction} aria-label={`Reject: ${r.title}`} testId="row-reject">
                      <input type="hidden" name="recordId" value={r.id} />
                      <input type="hidden" name="listReturn" value={here} />
                      <label htmlFor={`reject-${r.id}`}>Why it is rejected</label>
                      <div className={s.rejectRow}>
                        <input id={`reject-${r.id}`} name="reason" required maxLength={2000} />
                        <SubmitButton className="secondary">Reject</SubmitButton>
                      </div>
                    </ActionForm>
                  </details>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {result.ok ? (
        <nav className="row pager" aria-label="Pages">
          {offset > 0 ? <a href={`/records${query({ ...filters, offset: Math.max(0, offset - PAGE) })}`}>Previous</a> : null}
          {result.data.length === PAGE ? <a href={`/records${query({ ...filters, offset: offset + PAGE })}`}>Next</a> : null}
        </nav>
      ) : null}
    </section>
  );
}
