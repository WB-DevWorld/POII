import type { Metadata } from 'next';
import type {
  ActorView, AssignmentView, BrowseResponse, LabelView, MeResponse, RecordDetail, RevisionView, SourceDetail, SuggestionsResponse,
} from '@poii/contracts';
import { CodeTag } from '@/components/Badges';
import { PageNotice } from '@/components/PageNotice';
import { ProblemNotice } from '@/components/ProblemNotice';
import { RecordRow } from '@/components/RecordRow';
import { SuggestionList } from '@/components/Suggestions';
import { apiTry, query, type Problem, type Result } from '@/lib/api';
import { idOrUndefined } from '@/lib/files';
import { formatDay } from '@/lib/format';
import { LABEL_LIMIT, broaderLine, byTarget, excerpt, labelsHref, passageHref, plural } from '@/lib/labelling';
import {
  assignmentMadeByTerms, assignmentStateTerms, codeTitle, labelKindTerms, labelOf, mentionTypeTerms, sourceKindTerms,
} from '@/lib/labels';
import { first, type SearchParams } from '@/lib/notices';
import { rowQuote } from '@/lib/rows';
import { SOURCE_SUGGESTIONS, actorNames, suggestionsApiPath, suggestionsHref } from '@/lib/suggestions';
import s from '../labels.module.css';
import { Crumbs } from '@/components/Crumbs';

// One label (ADR-0015 §6): what it is and where it sits, what it is on (sources, passages as a short excerpt that
// opens the reading view at the passage, records), the suggestions waiting for a decision, and the sources that carry
// it. A merged label says where it went. Rendered on the server; works without JavaScript. The suggestions are an AI's
// and an agent's (ADR-0021 §10), dashed, each with Confirm and Reject, and with two or more, ticked ones or all shown.
//
// By the rules of ADR-0023 §6: every row leads with words (a source's title, a passage's own words, a record's sentence
// with the quote it came from, components/RecordRow.tsx); what kind of thing it is and who put the label on come after,
// as tags; no version number in a row. One sentence says what the page is for, and "Change this label" is its action.

export const metadata: Metadata = { title: 'Label' };

type Params = Promise<{ id: string }>;

/** How many sources, revisions and records the page looks up for titles and excerpts. */
const LOOKUPS = 40;
const SOURCES_PAGE = 50;

export default async function LabelPage({ params, searchParams }: { params: Params; searchParams: SearchParams }) {
  const { id: raw } = await params;
  const sp = await searchParams;
  const id = idOrUndefined(raw);
  const result = id ? await apiTry<LabelView>(`/v1/labels/${id}`) : null;

  if (!id || !result?.ok) {
    const gone = !id || result?.ok === false && result.problem.status === 404;
    return (
      <section className={s.page}>
        <Crumbs trail={[{ href: '/labels', label: 'Topics and tags' }]} />
        <h1>Label</h1>
        {gone ? (
          <p className="notice warn" role="status" data-testid="label-gone">
            There is no such label. It may have been removed.
          </p>
        ) : result && !result.ok ? (
          <ProblemNotice problem={result.problem} title="The label could not be shown." />
        ) : null}
      </section>
    );
  }

  const label = result.data;
  if (label.mergedIntoLabelId) return <MergedLabel label={label} notice={sp.notice} />;

  const offset = Math.max(0, Math.floor(Number(first(sp.offset)) || 0));
  const [allResult, meResult, assignmentsResult, browseResult, suggestionsResult, actorsResult] = await Promise.all([
    apiTry<LabelView[]>(`/v1/labels${query({ kind: 'topic', limit: LABEL_LIMIT, archived: 'true' })}`),
    apiTry<MeResponse>('/v1/me'),
    apiTry<AssignmentView[]>(`/v1/assignments${query({ labelId: label.id, limit: 500 })}`),
    apiTry<BrowseResponse>(`/v1/browse${query({ labelId: label.id, limit: SOURCES_PAGE, offset: offset || undefined })}`),
    apiTry<SuggestionsResponse>(suggestionsApiPath({ label: label.id, kind: 'label', limit: SOURCE_SUGGESTIONS })),
    apiTry<ActorView[]>('/v1/actors'),
  ]);
  const topics = allResult.ok ? allResult.data : [];
  const canConfirm = meResult.ok ? meResult.data.capabilities.canConfirm : true;
  const assignments = assignmentsResult.ok ? assignmentsResult.data : [];
  const browse = browseResult.ok ? browseResult.data : null;

  // Titles and excerpts: sources from the browse list where it has them, the rest looked up (a bounded number).
  const titles = new Map<string, string>((browse?.items ?? []).map(i => [i.source.id, i.source.title]));
  const sourceIds = [...new Set(assignments.map(a => a.sourceId).filter((v): v is string => !!v))].filter(sid => !titles.has(sid)).slice(0, LOOKUPS);
  const revisionKeys = [...new Set(assignments.filter(a => a.target === 'passage' && a.sourceId && a.revisionId).map(a => `${a.sourceId}/${a.revisionId}`))].slice(0, LOOKUPS);
  const recordIds = [...new Set(assignments.map(a => a.recordId).filter((v): v is string => !!v))].slice(0, LOOKUPS);
  const [sourceResults, revisionResults, recordResults] = await Promise.all([
    Promise.all(sourceIds.map(sid => apiTry<SourceDetail>(`/v1/sources/${sid}`))),
    Promise.all(revisionKeys.map(key => {
      const [sid, rid] = key.split('/');
      return apiTry<RevisionView>(`/v1/sources/${sid}/revisions/${rid}`);
    })),
    Promise.all(recordIds.map(rid => apiTry<RecordDetail>(`/v1/records/${rid}`))),
  ]);
  for (const r of sourceResults) if (r.ok) titles.set(r.data.id, r.data.title);
  const revisions = new Map<string, RevisionView>();
  revisionResults.forEach((r, i) => {
    if (r.ok) revisions.set(revisionKeys[i]!, r.data);
  });
  const records = new Map<string, RecordDetail>();
  for (const r of recordResults) if (r.ok) records.set(r.data.id, r.data);

  const confirmed = byTarget(assignments.filter(a => a.state === 'confirmed'));
  const suggestions = suggestionsResult.ok ? suggestionsResult.data : null;
  const waiting = suggestions?.items ?? [];
  const names = actorNames(actorsResult.ok ? actorsResult.data : []);
  const recordTitles = new Map([...records.values()].map(r => [r.id, r.title]));
  const rejected = assignments.filter(a => a.state === 'rejected');
  const line = label.kind === 'topic' ? broaderLine(topics, label.id) : [];
  const narrower = label.kind === 'topic' ? topics.filter(t => t.parentLabelId === label.id && !t.archivedAt) : [];
  const back = `/labels/${label.id}`;

  /** What an assignment is on, in a line: a source's title, a passage's excerpt, a record's title. */
  const Target = ({ a }: { a: AssignmentView }) => {
    if (a.target === 'record' && a.recordId) {
      const record = records.get(a.recordId);
      // The record's sentence, the quote it came from and the way back to where it was said; its kind and state after.
      if (record) {
        return (
          <div className={s.target}>
            <RecordRow as="div" record={record} quote={rowQuote(record.evidence)} tags={['kind', 'review']} testId="on-record" />
          </div>
        );
      }
      // Past the number of records this page looks up: the link still leads to it.
      return (
        <span className={s.target}>
          <a href={`/records/${a.recordId}`} className={s.targetTitle}>
            A record
          </a>
        </span>
      );
    }
    const title = (a.sourceId && titles.get(a.sourceId)) || 'A source';
    if (a.target === 'passage' && a.sourceId && a.revisionId && a.startChar !== null && a.endChar !== null) {
      const revision = revisions.get(`${a.sourceId}/${a.revisionId}`);
      return (
        <span className={s.target}>
          <a href={passageHref(a.sourceId, a.revisionId, a.startChar, a.endChar)} className={s.quote} data-testid="passage-link">
            {revision ? `“${excerpt(revision.contentText, a.startChar, a.endChar)}”` : 'A passage'}
          </a>
          <span className={s.meta}>
            In <a href={`/sources/${a.sourceId}`}>{title}</a>
          </span>
        </span>
      );
    }
    return (
      <span className={s.target}>
        <a href={`/sources/${a.sourceId}`} className={s.targetTitle}>
          {title}
        </a>
      </span>
    );
  };

  const By = ({ a }: { a: AssignmentView }) =>
    a.madeBy === 'person' ? null : <CodeTag terms={assignmentMadeByTerms} code={a.madeBy} tone={a.madeBy === 'rule' ? undefined : 'warn'} />;

  const OnList = ({ items, testId, empty }: { items: AssignmentView[]; testId: string; empty: string }) =>
    items.length ? (
      <ul className={s.onList} data-testid={testId}>
        {items.map(a => (
          <li key={a.id} className={s.onItem} data-testid="on-item">
            <Target a={a} />
            <span className="row tags">
              <By a={a} />
              <span className={s.meta}>{formatDay(a.decidedAt ?? a.createdAt)}</span>
            </span>
          </li>
        ))}
      </ul>
    ) : (
      <p className={s.empty}>{empty}</p>
    );

  return (
    <section className={s.page}>
      <nav aria-label="Where this label sits" className={s.crumbs} data-testid="label-crumbs">
        <a href="/labels">Topics and tags</a>
        {line.map(t => (
          <span key={t.id}>
            {' '}
            <span aria-hidden="true">›</span> <a href={`/labels/${t.id}`}>{t.name}</a>
          </span>
        ))}
      </nav>
      <h1 className={s.labelTitle}>{label.name}</h1>
      <p className="row tags">
        <CodeTag terms={labelKindTerms} code={label.kind} testId="label-kind" />
        {label.mentionType ? <CodeTag terms={mentionTypeTerms} code={label.mentionType} /> : null}
        {label.archivedAt ? <span className="tag warn">Archived {formatDay(label.archivedAt)}</span> : null}
      </p>
      <p className={s.lede} data-testid="page-purpose">
        Everything “{label.name}” is on (sources, passages and records) and the suggestions that wait for a decision.
      </p>
      <PageNotice notice={sp.notice} />
      {label.archivedAt ? (
        <p className="notice warn" role="status">
          This label is archived: it is hidden from the lists and cannot be added to anything new. Where it already is, it stays.
        </p>
      ) : null}

      <dl className={s.facts} data-testid="label-facts">
        {label.description ? (
          <>
            <dt>Description</dt>
            <dd>{label.description}</dd>
          </>
        ) : null}
        <dt>Synonyms</dt>
        <dd data-testid="label-synonyms">{label.synonyms.length ? label.synonyms.join(', ') : 'None'}</dd>
        {label.kind === 'topic' ? (
          <>
            <dt>Under</dt>
            <dd data-testid="label-broader">
              {line.length ? <a href={`/labels/${line[line.length - 1]!.id}`}>{line.map(t => t.name).join(' › ')}</a> : 'Nothing: it is at the top of the tree'}
            </dd>
            <dt>Narrower topics</dt>
            <dd data-testid="label-narrower">
              {narrower.length
                ? narrower.map((t, i) => (
                    <span key={t.id}>
                      {i ? ', ' : ''}
                      <a href={`/labels/${t.id}`}>{t.name}</a>
                    </span>
                  ))
                : 'None'}
            </dd>
          </>
        ) : null}
        {label.url ? (
          <>
            <dt>Web address</dt>
            <dd>
              <a href={label.url} rel="noopener noreferrer nofollow">
                {label.url}
              </a>
            </dd>
          </>
        ) : null}
        <dt>On</dt>
        <dd>
          {plural(label.assignmentCount, 'thing', 'things')}
          {label.suggestionCount ? `, ${label.suggestionCount} suggested` : ''}
        </dd>
      </dl>
      <p className={s.headActions}>
        <a className="button" href={labelsHref({ change: label.id }, undefined, 'change')} data-testid="label-change-link">
          Change this label
        </a>
      </p>
      {!assignmentsResult.ok ? <ProblemNotice problem={assignmentsResult.problem} title="What it is on could not be shown." /> : null}

      <section className={s.panel} aria-labelledby="waiting-title" id="waiting" data-testid="label-waiting">
        <h2 id="waiting-title" className={s.panelTitle}>
          Suggestions waiting · {suggestions?.total ?? 0}
        </h2>
        {!suggestionsResult.ok ? <ProblemNotice problem={suggestionsResult.problem} title="The suggestions could not be loaded." /> : null}
        {waiting.length ? (
          <>
            <p className={s.hint}>
              {canConfirm
                ? 'Suggested by AI or by an agent. Nothing counts until you confirm it; a rejected suggestion does not come back.'
                : 'Only a person with authority confirms or rejects a suggestion.'}
            </p>
            {suggestions && suggestions.total > waiting.length ? (
              <p className={s.hint}>
                The newest {waiting.length} of {suggestions.total} are shown here.{' '}
                <a href={suggestionsHref({ label: label.id })}>All suggestions of this label</a>
              </p>
            ) : null}
            <SuggestionList
              groups={[{ key: 'waiting', items: waiting }]}
              names={names}
              canConfirm={canConfirm}
              back={back}
              hash="waiting"
              label={`Suggestions of ${label.name}`}
              recordTitles={recordTitles}
              select
              allWords={n => ({ confirm: `Confirm all ${n} shown`, reject: `Reject all ${n} shown` })}
            />
          </>
        ) : suggestionsResult.ok ? (
          <p className={s.empty}>
            Nothing waits. An AI, when a person asks it to organise a source, and an agent with a token suggest labels; a person with authority
            confirms or rejects them.
          </p>
        ) : null}
      </section>

      <section className={s.panel} aria-labelledby="on-title" data-testid="label-on">
        <h2 id="on-title" className={s.panelTitle}>
          What it is on
        </h2>
        <h3 className={s.groupTitle}>Sources · {confirmed.sources.length}</h3>
        <OnList items={confirmed.sources} testId="on-sources" empty="No source carries it as a whole. To put it on one, open the source and use “Add a label”." />
        <h3 className={s.groupTitle}>Passages · {confirmed.passages.length}</h3>
        <OnList
          items={confirmed.passages}
          testId="on-passages"
          empty="It is on no passage. To put it on one, select the passage while reading a source and choose to label it."
        />
        <h3 className={s.groupTitle}>Records · {confirmed.records.length}</h3>
        <OnList
          items={confirmed.records}
          testId="on-records"
          empty="It is on no record. An agent with a token can suggest it for a record; the suggestion then waits above for a decision."
        />
        {rejected.length ? (
          <details className={s.rejected} data-testid="label-rejected">
            <summary className="fold">Rejected here · {rejected.length}</summary>
            <p className={s.hint}>{assignmentStateTerms.rejected.meaning}</p>
            <ul className={s.onList}>
              {rejected.map(a => (
                <li key={a.id} className={s.onItem}>
                  <Target a={a} />
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </section>

      <SourcesCarrying label={label} browse={browse} problem={browseResult.ok ? null : browseResult.problem} offset={offset} />
    </section>
  );
}

/** The sources with this label confirmed on them or on one of their passages (`GET /v1/browse?labelId=`). */
function SourcesCarrying({ label, browse, problem, offset }: { label: LabelView; browse: BrowseResponse | null; problem: Problem | null; offset: number }) {
  const items = browse?.items ?? [];
  const to = offset + items.length;
  const page = (at: number) => `/labels/${label.id}${at ? `?offset=${at}` : ''}#carrying-title`;
  return (
    <section className={s.panel} aria-labelledby="carrying-title" data-testid="label-sources">
      <h2 id="carrying-title" className={s.panelTitle}>
        Sources that carry it · {browse?.total ?? 0}
      </h2>
      <p className={s.hint}>On the source itself or on one of its passages, confirmed.</p>
      {problem ? <ProblemNotice problem={problem} title="The sources could not be shown." /> : null}
      {items.length ? (
        <ul className={s.onList}>
          {items.map(({ source }) => (
            <li key={source.id} className={s.onItem} data-testid="carrying-source">
              <span className={s.target}>
                <a href={`/sources/${source.id}/read`} className={s.targetTitle}>
                  {source.title}
                </a>
                <span className={s.meta}>
                  <span data-code={source.kind} title={codeTitle(sourceKindTerms, source.kind)}>
                    {labelOf(sourceKindTerms, source.kind)}
                  </span>{' '}
                  · {formatDay(source.createdAt)} · <a href={`/sources/${source.id}#labels`}>Its labels</a>
                </span>
              </span>
            </li>
          ))}
        </ul>
      ) : browse ? (
        <p className={s.empty}>No source carries it yet. Open a source and use “Add a label” to put it on.</p>
      ) : null}
      {browse && browse.total > items.length ? (
        <nav className={s.pager} aria-label="Pages of sources">
          <span>
            Showing {offset + 1}–{to} of {browse.total}
          </span>
          {offset ? <a href={page(Math.max(0, offset - SOURCES_PAGE))}>Previous</a> : null}
          {to < browse.total ? <a href={page(to)}>Next</a> : null}
        </nav>
      ) : null}
    </section>
  );
}

/** A merged label: a notice and the way to the label it went into (followed through later merges too). */
async function MergedLabel({ label, notice }: { label: LabelView; notice: string | string[] | undefined }) {
  let target: LabelView | null = null;
  let problem: Problem | null = null;
  let next: string | null = label.mergedIntoLabelId;
  for (let hops = 0; next && hops < 10; hops++) {
    const r: Result<LabelView> = await apiTry<LabelView>(`/v1/labels/${next}`);
    if (!r.ok) {
      problem = r.problem;
      break;
    }
    target = r.data;
    next = r.data.mergedIntoLabelId;
  }
  return (
    <section className={s.page}>
      <Crumbs trail={[{ href: '/labels', label: 'Topics and tags' }]} />
      <h1 className={s.labelTitle}>{label.name}</h1>
      <p className="row tags">
        <CodeTag terms={labelKindTerms} code={label.kind} />
      </p>
      <PageNotice notice={notice} />
      <div className="notice warn" role="status" data-testid="label-merged">
        <p className={s.noticeText}>
          “{label.name}” was merged into {target ? `“${target.name}”` : 'another label'}. Everything it was on moved there, and its name is a
          synonym there now.
        </p>
        {target ? (
          <p className={s.noticeText}>
            <a className="button secondary" href={`/labels/${target.id}`} data-testid="merged-into">
              Go to “{target.name}”
            </a>
          </p>
        ) : null}
      </div>
      {problem ? <ProblemNotice problem={problem} title="The label it went into could not be shown." /> : null}
    </section>
  );
}
