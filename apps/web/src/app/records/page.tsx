import type { Metadata } from 'next';
import type { MeResponse, RecordListItem } from '@poii/contracts';
import { lifecycleStatuses, recordKinds, reviewStates } from '@poii/contracts';
import { confirmRecordAction, rejectRecordAction } from '@/app/actions';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { AiBadge, Attribution, KindBadge, ReviewBadge, StatusBadge } from '@/components/Badges';
import { PageNotice } from '@/components/PageNotice';
import { ProblemNotice } from '@/components/ProblemNotice';
import { apiTry, query } from '@/lib/api';
import { CURRENT } from '@/lib/decided-now';
import { formatTime } from '@/lib/format';
import { codeTitle, labelOf, lifecycleStatusTerms, recordCurrentTerms, recordKindPlurals, recordKindTerms, reviewStateTerms } from '@/lib/labels';
import { addToParam as recordIdParam, first, type SearchParams } from '@/lib/notices';
import { CurrentFacts } from './CurrentFacts';
import s from './records.module.css';

// Records, and with `?reviewState=candidate` the list of what waits for review (the menu's "Waiting for review").
// Whoever may confirm can confirm or reject a suggestion right in the list, and lands back on it; replacing an
// earlier decision, editing and evidence stay on the record's own page. With `?current=true`, "Decided now" (ADR-0023
// §5): only what counts now, each row with who confirmed it, what it replaced, its passage and whether it was seen in
// practice lately (CurrentFacts); with `kind=decision` too, the old Current decisions page, where /decisions leads.

const PAGE = 50;

function pick<T extends string>(value: string | undefined, allowed: readonly T[]): T | undefined {
  return value && (allowed as readonly string[]).includes(value) ? (value as T) : undefined;
}

export async function generateMetadata({ searchParams }: { searchParams: SearchParams }): Promise<Metadata> {
  const sp = await searchParams;
  const title = first(sp.current) === CURRENT ? labelOf(recordCurrentTerms, CURRENT) : first(sp.reviewState) === 'candidate' ? 'Waiting for review' : 'Records';
  return { title };
}

export default async function RecordsPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const kind = pick(first(sp.kind), recordKinds);
  const reviewState = pick(first(sp.reviewState), reviewStates);
  const lifecycleStatus = pick(first(sp.lifecycleStatus), lifecycleStatuses);
  const current = first(sp.current) === CURRENT ? CURRENT : undefined;
  const offset = Math.max(0, Number(first(sp.offset) ?? 0) || 0);
  const filters = { kind, reviewState, lifecycleStatus, current };
  const [result, me] = await Promise.all([
    apiTry<RecordListItem[]>(`/v1/records${query({ ...filters, limit: PAGE, offset })}`),
    apiTry<MeResponse>('/v1/me'),
  ]);
  const canConfirm = me.ok && me.data.capabilities.canConfirm;
  // "Decided now" names the list whatever else is chosen: with "Awaiting review" as well, it is rightly empty.
  const decidedNow = Boolean(current);
  const waitingList = reviewState === 'candidate' && !decidedNow;
  // Where a confirm or reject made here comes back to: this list, with its filters (app/actions.ts).
  const here = `/records${query({ ...filters, offset: offset || undefined })}`;

  return (
    <section>
      <h1>{decidedNow ? labelOf(recordCurrentTerms, CURRENT) : waitingList ? 'Waiting for review' : 'Records'}</h1>
      {waitingList ? (
        <p className="lede">
          Suggestions nobody has confirmed or rejected yet, newest first. Confirm what was really decided or said; reject
          the rest with a reason. Either way the record is kept with its history. To replace an earlier decision, open the
          record.
        </p>
      ) : decidedNow ? (
        <p className="lede">
          What counts now: every record a person with authority confirmed that no confirmed record has replaced, newest
          first. POII works this list out fresh on every visit from the confirmations and replacements; nothing here is
          edited by hand. Records awaiting review are not listed.
        </p>
      ) : (
        <p className="lede">
          Facts, requirements, decisions and open questions, each quoting its evidence. Who said something and who
          confirmed it are shown separately. To add a record, open a <a href="/sources">source</a> and select the passage it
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
        <div className={s.current}>
          <label htmlFor="f-current" className="check" data-code={CURRENT} title={codeTitle(recordCurrentTerms, CURRENT)}>
            <input id="f-current" type="checkbox" name="current" value={CURRENT} defaultChecked={Boolean(current)} />
            {labelOf(recordCurrentTerms, CURRENT)}
          </label>
        </div>
        <div className="filter-actions">
          <button type="submit" className="secondary">Apply</button>
          <a href="/records">Clear</a>
        </div>
      </form>
      {!result.ok ? (
        <ProblemNotice problem={result.problem} title={decidedNow ? 'What is decided now could not be loaded.' : 'Records could not be loaded.'} />
      ) : result.data.length === 0 ? (
        decidedNow && !lifecycleStatus && !reviewState && !offset ? (
          // As the old Current decisions page said it, for any kind: what to do first.
          <p className="muted" data-testid="decided-now-empty">
            {kind ? `No confirmed ${recordKindPlurals[kind].toLowerCase()} yet.` : 'Nothing is confirmed yet.'} Confirm{' '}
            {kind ? 'one' : 'a record'} that is{' '}
            <a href="/records?reviewState=candidate">awaiting review</a> to see it here.
          </p>
        ) : (
          <p className="muted">{waitingList ? 'Nothing waits for review.' : 'No records match.'}</p>
        )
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
              {r.current ? <CurrentFacts facts={r.current} /> : null}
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
