import type { Metadata } from 'next';
import type { RecordCountResponse, RecordListItem } from '@poii/contracts';
import { lifecycleStatuses, recordKinds, reviewStates } from '@poii/contracts';
import { confirmRecordAction, rejectRecordAction } from '@/app/actions';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { CurrentFacts, Staleness } from '@/components/CurrentFacts';
import { PageNotice } from '@/components/PageNotice';
import { ProblemNotice } from '@/components/ProblemNotice';
import { RecordList, RecordRow, ReplacementTags } from '@/components/RecordRow';
import { ReopenWhen } from '@/components/ReopenWhen';
import { meTry } from '@/lib/me';
import { apiTry, query } from '@/lib/api';
import { labelOf, lifecycleStatusTerms, recordKindTerms, reviewStateTerms } from '@/lib/labels';
import { waitingCount } from '@/lib/menu';
import { addToParam as recordIdParam, first, type SearchParams } from '@/lib/notices';
import { rowProject, rowQuote } from '@/lib/rows';
import s from './records.module.css';

// Records, and with `?reviewState=candidate` the list of what waits for review (the menu's "Waiting for review").
// Whoever may confirm can confirm or reject a suggestion right in the list, and lands back on it; replacing an
// earlier decision, editing and evidence stay on the record's own page.
//
// "Decided now" (`?current=true`, ADR-0023 §5) keeps the records that count now: confirmed, and replaced by no
// confirmed record. With `kind=decision` it is the menu's "Current decisions", the page /decisions folded into; each
// row then also says who confirmed it, the chain it replaced, its main evidence and whether it was seen in practice.
//
// The New look's Records (ADR-0023 §6 and our extension, choice 12): one row of chips with counts, "Waiting for review
// N · Decided now N · All N", then the kind as chips and the stage (and, under All, the review) as menus. All of them
// are plain links, so the page works without scripts. One main action, "Review what waits", while something waits and
// the list is not the waiting list itself (there, Confirm on each card is the action). Each record is a card that
// leads with its sentence (components/RecordRow.tsx, variant "card"); an empty list is a card that says what to do.
// Every card quotes the passage its record rests on right under its sentence, with the way back to where it was said,
// and names the project its source is filed in (ADR-0023 §6, serious gap 10): `GET /v1/records` gives each row its
// `primaryEvidence` and `filedIn`. The counts come from `GET /v1/records/count`.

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

/** Which list the page shows: what waits for review, what is decided now, or every record. */
type Which = 'waiting' | 'decided' | 'all';

/** A count from the API, or null when it did not answer. */
async function counted(path: string): Promise<number | null> {
  const result = await apiTry<RecordCountResponse>(path);
  return result.ok && Number.isInteger(result.data.total) ? result.data.total : null;
}

export default async function RecordsPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const kind = pick(first(sp.kind), recordKinds);
  const reviewState = pick(first(sp.reviewState), reviewStates);
  const lifecycleStatus = pick(first(sp.lifecycleStatus), lifecycleStatuses);
  const current = first(sp.current) === 'true' ? 'true' : undefined;
  const offset = Math.max(0, Number(first(sp.offset) ?? 0) || 0);
  const filters = { kind, reviewState, lifecycleStatus, current };
  const [result, me, waiting, decided, everything] = await Promise.all([
    apiTry<RecordListItem[]>(`/v1/records${query({ ...filters, limit: PAGE, offset })}`),
    meTry(),
    // The count the menu shows beside "Waiting for review" (lib/menu.ts), read once per request.
    waitingCount(),
    counted('/v1/records/count?kind=decision&current=true'),
    counted('/v1/records/count'),
  ]);
  const canConfirm = me.ok && me.data.capabilities.canConfirm;
  const askReopen = me.ok && (me.data.recordExtras?.includes('reopen_when') ?? false);
  const canPropose = me.ok && me.data.capabilities.canPropose;
  const waitingList = reviewState === 'candidate';
  const which: Which = waitingList ? 'waiting' : current ? 'decided' : 'all';
  const currentDecisions = !!current && kind === 'decision' && !reviewState && !lifecycleStatus;
  // Whether the list is narrowed beyond what its chip says: an empty one then says so, not "nothing yet".
  const kindNarrows = which === 'decided' ? kind !== 'decision' : Boolean(kind);
  const reviewNarrows = which === 'all' ? Boolean(reviewState) : which === 'decided' && Boolean(reviewState);
  const filtered = kindNarrows || Boolean(lifecycleStatus) || reviewNarrows;
  const narrowed = filtered || Boolean(offset);
  // Where a confirm or reject made here comes back to: this list, with its filters (app/actions.ts).
  const here = `/records${query({ ...filters, offset: offset || undefined })}`;
  // Each chip's list, keeping the kind and the stage chosen (the review is a filter of All alone). "Decided now" is
  // the menu's "Current decisions" unless another kind is chosen.
  const listOf: Record<Which, Record<string, string | undefined>> = {
    waiting: { kind, reviewState: 'candidate', lifecycleStatus },
    decided: { kind: kind ?? 'decision', current: 'true', lifecycleStatus },
    all: { kind, lifecycleStatus },
  };
  // This list with one filter changed: the review stays only under All.
  const base = { kind, reviewState: which === 'decided' ? undefined : reviewState, lifecycleStatus, current };
  const href = (change: Record<string, string | undefined>) => `/records${query({ ...base, ...change })}`;
  const cleared = `/records${query(which === 'waiting' ? { reviewState: 'candidate' } : which === 'decided' ? { kind: 'decision', current: 'true' } : {})}`;
  const chips: { which: Which; label: string; count: number | null }[] = [
    { which: 'waiting', label: 'Waiting for review', count: waiting },
    { which: 'decided', label: 'Decided now', count: decided },
    { which: 'all', label: 'All', count: everything },
  ];

  return (
    <section>
      <div className={s.head}>
        <div className={s.headWords}>
          <h1>{listTitle(waitingList, currentDecisions)}</h1>
          {which === 'decided' ? (
            <p className="lede" data-testid="page-purpose">
              {kind === 'decision' || !kind
                ? 'Every confirmed decision that no confirmed record has replaced.'
                : 'Every confirmed record that no confirmed record has replaced.'}
            </p>
          ) : waitingList ? (
            <p className="lede" data-testid="page-purpose">
              Suggestions that nobody has confirmed or rejected yet: confirm what was really said or decided, and reject the rest with a reason.
            </p>
          ) : (
            <p className="lede" data-testid="page-purpose">
              Everything POII holds as a fact, a requirement, a decision or an open question, each with who said it and when.
            </p>
          )}
        </div>
        {/* The one main action: to what waits, while something waits (on the waiting list, Confirm on each card). */}
        {!waitingList && (waiting || which === 'all') ? (
          <div className={s.headActions}>
            {waiting ? (
              <a className="button" href="/records?reviewState=candidate" data-testid="main-action">
                Review what waits
              </a>
            ) : null}
            {which === 'all' ? (
              <a className="button secondary" href="/files" data-testid="add-record">
                Add a record from a file
              </a>
            ) : null}
          </div>
        ) : null}
      </div>
      {currentDecisions ? (
        <p className={s.note}>
          POII works this list out fresh on every visit from the confirmations and replacements; nothing here is edited by hand.
          Decisions awaiting review are not listed.
        </p>
      ) : null}
      {/* After a plain Confirm while other decisions count (`record=`, lib/notices.ts recordsListReturn): "Choose which". */}
      <PageNotice notice={sp.notice} link={recordIdParam(sp.record) ? `/records/${recordIdParam(sp.record)}?replace=#replace-earlier` : null} />
      <div className={s.filters} data-testid="records-filters">
        <nav className={s.chips} aria-label="Which records" data-testid="records-chips">
          {chips.map(c => (
            <a
              key={c.which}
              className="chip"
              href={`/records${query(listOf[c.which])}`}
              aria-current={which === c.which ? 'page' : undefined}
              data-testid={`records-chip-${c.which}`}
            >
              {c.label}
              {c.count === null ? null : <span className={s.count}>{c.count}</span>}
            </a>
          ))}
        </nav>
        <nav className={s.chips} aria-label="Kind of record" data-testid="records-kinds">
          <span className={s.chipsName}>Kind</span>
          <a className="chip" href={href({ kind: undefined })} aria-current={!kind ? 'true' : undefined}>
            Any
          </a>
          {recordKinds.map(k => (
            <a key={k} className="chip" href={href({ kind: k })} aria-current={kind === k ? 'true' : undefined} data-code={k}>
              {labelOf(recordKindTerms, k)}
            </a>
          ))}
        </nav>
        <div className={s.chips}>
          <FilterMenu
            name="Stage"
            testId="records-stage"
            chosen={lifecycleStatus ? labelOf(lifecycleStatusTerms, lifecycleStatus) : null}
            choices={[
              { label: 'Any', href: href({ lifecycleStatus: undefined }), current: !lifecycleStatus },
              ...lifecycleStatuses.map(k => ({ label: labelOf(lifecycleStatusTerms, k), href: href({ lifecycleStatus: k }), current: lifecycleStatus === k, code: k })),
            ]}
          />
          {which === 'all' ? (
            <FilterMenu
              name="Review"
              testId="records-review"
              chosen={reviewState ? labelOf(reviewStateTerms, reviewState) : null}
              choices={[
                { label: 'Any', href: href({ reviewState: undefined }), current: !reviewState },
                ...reviewStates.map(k => ({ label: labelOf(reviewStateTerms, k), href: href({ reviewState: k }), current: reviewState === k, code: k })),
              ]}
            />
          ) : null}
          {filtered ? (
            <a className={`button secondary ${s.clear}`} href={cleared} data-testid="records-clear">
              Clear the filters
            </a>
          ) : null}
        </div>
      </div>
      {!result.ok ? (
        <ProblemNotice problem={result.problem} title={waitingList ? 'What waits for review could not be shown.' : 'The records could not be shown.'} />
      ) : result.data.length === 0 ? (
        <div className={s.empty} data-testid="records-empty">
          <h2>
            {narrowed
              ? waitingList
                ? 'Nothing that waits for review matches these filters'
                : 'No record matches these filters'
              : waitingList
                ? 'Nothing waits for review'
                : which === 'decided'
                  ? 'No confirmed decisions yet'
                  : 'No records yet'}
          </h2>
          <p>
            {narrowed
              ? 'Clear the filters to see every record under this heading.'
              : waitingList
                ? 'A suggestion appears here when someone selects the words of a passage in a file and saves them for review.'
                : which === 'decided'
                  ? 'Confirm a decision that is awaiting review to see it here.'
                  : 'To add a record, open a file, select the words it rests on and say what they are.'}
          </p>
          {narrowed ? (
            <a className="button secondary" href={cleared}>
              Clear the filters
            </a>
          ) : (
            <a className="button secondary" href="/files">
              Open All files and folders
            </a>
          )}
        </div>
      ) : current ? (
        // "Decided now": each card also carries what counts about it now (components/CurrentFacts.tsx), under its words.
        <RecordList testId="decisions-list" variant="cards">
          {result.data.map(r => (
            <RecordRow
              key={r.id}
              record={r}
              variant="card"
              // The words it rests on, right under the sentence (ADR-0023 §6); the facts of its approval come after.
              quote={rowQuote(r.primaryEvidence ?? r.current?.primaryEvidence)}
              project={rowProject(r.filedIn)}
              testId="decision"
              tags={currentDecisions ? ['stage'] : ['kind', 'stage']}
              moreTags={r.current ? <Staleness label={r.current.staleness.label} last={r.current.staleness.lastObservedAt} /> : null}
            >
              {r.current ? <CurrentFacts facts={r.current} quoted /> : null}
            </RecordRow>
          ))}
        </RecordList>
      ) : (
        <RecordList testId="records-list" variant="cards">
          {result.data.map(r => (
            <RecordRow
              key={r.id}
              record={r}
              variant="card"
              // The words it came from and where it was said, right under the sentence (ADR-0023 §6): a suggestion is
              // reviewed by its words.
              quote={rowQuote(r.primaryEvidence)}
              project={rowProject(r.filedIn)}
              moreTags={<ReplacementTags record={r} />}
            >
              {r.reviewState === 'candidate' ? (
                <Suggestion record={r} here={here} main={waitingList} canConfirm={canConfirm} canPropose={canPropose} askReopen={askReopen} />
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

/**
 * A chip that opens a short menu of links (Stage, Review): a native disclosure, so it opens without scripts, and each
 * choice is a link to the list with that filter.
 */
function FilterMenu({
  name,
  chosen,
  choices,
  testId,
}: {
  name: string;
  chosen: string | null;
  choices: { label: string; href: string; current: boolean; code?: string }[];
  testId: string;
}) {
  return (
    <details className={s.menu} data-testid={testId}>
      <summary className="chip">
        <span className={s.menuName}>{name}</span> {chosen ?? 'Any'}
      </summary>
      <ul className={s.menuList} aria-label={name}>
        {choices.map(c => (
          <li key={c.label}>
            <a href={c.href} aria-current={c.current ? 'true' : undefined} data-code={c.code}>
              {c.label}
            </a>
          </li>
        ))}
      </ul>
    </details>
  );
}

/**
 * What a suggestion's card offers (the New look's review card): Confirm, the main action on the waiting list; "Edit
 * the wording", "Open the record" and "Add another passage" (All files and folders in picking mode); then "Reject…"
 * with a reason. Confirm and Reject need the authority to confirm; editing and adding a passage, the right to propose.
 */
function Suggestion({
  record: r,
  here,
  main,
  canConfirm,
  askReopen,
  canPropose,
}: {
  record: RecordListItem;
  here: string;
  main: boolean;
  canConfirm: boolean;
  /** Ask what would reopen it (`recordExtras` of GET /v1/me, ADR-0027). */
  askReopen: boolean;
  canPropose: boolean;
}) {
  return (
    <div className={s.review} data-testid="row-review">
      <div className={s.acts}>
        {canConfirm ? (
          <ActionForm action={confirmRecordAction} aria-label={`Confirm: ${r.title}`} className={s.confirm} testId="row-confirm">
            <input type="hidden" name="recordId" value={r.id} />
            <input type="hidden" name="listReturn" value={here} />
            <SubmitButton className={main ? undefined : 'secondary'}>Confirm</SubmitButton>
          </ActionForm>
        ) : null}
        {canPropose ? (
          <a className="button secondary" href={`/records/${r.id}?edit=1#edit`} aria-label={`Edit the wording: ${r.title}`} data-testid="row-edit">
            Edit the wording
          </a>
        ) : null}
        <a className="button secondary" href={`/records/${r.id}`} aria-label={`Open the record: ${r.title}`} data-testid="row-open">
          Open the record
        </a>
        {canPropose ? (
          <a className="button secondary" href={`/files?addTo=${r.id}`} aria-label={`Add another passage: ${r.title}`} data-testid="row-add-passage">
            Add another passage
          </a>
        ) : null}
      </div>
      {canConfirm ? (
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
            {askReopen ? <ReopenWhen id={`reopen-${r.id}`} /> : null}
          </ActionForm>
        </details>
      ) : null}
    </div>
  );
}
