import type { Metadata } from 'next';
import type { MeResponse, RecordListItem } from '@poii/contracts';
import { lifecycleStatuses, recordKinds, reviewStates } from '@poii/contracts';
import { confirmRecordAction, rejectRecordAction } from '@/app/actions';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { CurrentFacts, Staleness } from '@/components/CurrentFacts';
import { PageNotice } from '@/components/PageNotice';
import { ProblemNotice } from '@/components/ProblemNotice';
import { RecordList, RecordRow, ReplacementTags } from '@/components/RecordRow';
import { apiTry, query } from '@/lib/api';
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
//
// By the rules of ADR-0023 §6: one sentence says what the page is for; one main action (adding a record from a source;
// on the waiting list, Confirm on each row); every row leads with the record's sentence (components/RecordRow.tsx);
// an empty list says what to do first. `GET /v1/records` answers with `RecordSummary`, which carries neither the
// passage a record quotes nor the project its source is filed in, so these rows show no quote and no project yet.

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
  // Whether the list is narrowed beyond what its title says: an empty one then says so, not "nothing yet".
  const narrowed = Boolean((kind && !currentDecisions) || lifecycleStatus || offset || (reviewState && !waitingList) || (current && !currentDecisions));
  // Where a confirm or reject made here comes back to: this list, with its filters (app/actions.ts).
  const here = `/records${query({ ...filters, offset: offset || undefined })}`;

  return (
    <section>
      <h1>{listTitle(waitingList, currentDecisions)}</h1>
      {currentDecisions ? (
        <>
          <p className="lede" data-testid="page-purpose">
            Every confirmed decision that no confirmed record has replaced.
          </p>
          <p>
            POII works this list out fresh on every visit from the confirmations and replacements; nothing here is edited by hand.
            Decisions awaiting review are not listed.
          </p>
        </>
      ) : waitingList ? (
        <p className="lede" data-testid="page-purpose">
          Suggestions that nobody has confirmed or rejected yet: confirm what was really said or decided, and reject the rest with a reason.
        </p>
      ) : (
        <>
          <p className="lede" data-testid="page-purpose">
            Everything POII holds as a fact, a requirement, a decision or an open question, each with who said it and when.
          </p>
          <p>
            <a className="button" href="/sources" data-testid="main-action">
              Add a record from a source
            </a>
          </p>
        </>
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
        <ProblemNotice problem={result.problem} title={waitingList ? 'What waits for review could not be shown.' : 'The records could not be shown.'} />
      ) : result.data.length === 0 ? (
        <p className="notice" data-testid="records-empty">
          {currentDecisions ? (
            'No confirmed decisions yet. Confirm a decision that is awaiting review to see it here.'
          ) : narrowed ? (
            <>
              {waitingList ? 'Nothing that waits for review matches these filters.' : 'No record matches these filters.'} Choose “Any” in a
              filter, or <a href={waitingList ? '/records?reviewState=candidate' : '/records'}>clear the filters</a>.
            </>
          ) : waitingList ? (
            <>
              Nothing waits for review. A suggestion appears here when someone marks a passage in a source and saves it. To make one,{' '}
              <a href="/sources">open a source</a>, select the words that say it, and choose “Save for review”.
            </>
          ) : (
            <>
              There are no records yet. First <a href="/sources">open a source</a> (or <a href="/sources/new">add one</a>), select the words
              that state a fact, a requirement, a decision or an open question, and choose “Save for review”.
            </>
          )}
        </p>
      ) : current ? (
        // "Decided now": each row also carries what counts about it now (components/CurrentFacts.tsx), under its words.
        <RecordList testId="decisions-list">
          {result.data.map(r => (
            <RecordRow
              key={r.id}
              record={r}
              testId="decision"
              tags={currentDecisions ? ['stage'] : ['kind', 'stage']}
              moreTags={r.current ? <Staleness label={r.current.staleness.label} last={r.current.staleness.lastObservedAt} /> : null}
            >
              {r.current ? <CurrentFacts facts={r.current} /> : null}
            </RecordRow>
          ))}
        </RecordList>
      ) : (
        <RecordList testId="records-list">
          {result.data.map(r => (
            <RecordRow key={r.id} record={r} moreTags={<ReplacementTags record={r} />}>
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
            </RecordRow>
          ))}
        </RecordList>
      )}
      {result.ok ? (
        <nav className="row pager" aria-label="Pages">
          {offset > 0 ? <a href={`/records${query({ ...filters, offset: Math.max(0, offset - PAGE) })}`}>Previous</a> : null}
          {result.data.length === PAGE ? <a href={`/records${query({ ...filters, offset: offset + PAGE })}`}>Next</a> : null}
        </nav>
      ) : null}
      <p className="hint">
        {waitingList
          ? 'Confirmed or rejected, a record is kept with its history. To replace an earlier decision, open the record first.'
          : 'Who said something and who confirmed it are shown separately on each record.'}{' '}
        The words used are explained in the <a href="/glossary">glossary</a>.
      </p>
    </section>
  );
}
