import type { Metadata } from 'next';
import type { FolderView, JobView, LabelView, SourceView, SuggestionsResponse } from '@poii/contracts';
import { ORGANISE_RUN_JOB_KIND, SuggestionKind } from '@poii/contracts';
import { PageNotice } from '@/components/PageNotice';
import { ProblemNotice } from '@/components/ProblemNotice';
import { SuggestionList } from '@/components/Suggestions';
import { meTry } from '@/lib/me';
import { foldersAndProjects } from '@/lib/folders';
import { apiTry } from '@/lib/api';
import { folderChoices, pathText } from '@/lib/files';
import { plural } from '@/lib/labelling';
import { assignmentStateTerms, codeTitle, labelOf, suggestionKindTerms } from '@/lib/labels';
import { type SearchParams } from '@/lib/notices';
import {
  RUNS_API_PATH, SUGGESTIONS_PAGE, actorNames, parseSuggestionsPlace, runLabel, runsByPreview, suggestionsApiPath, suggestionsHref,
} from '@/lib/suggestions';
import { Count } from '../labels/Count';
import s from './suggestions.module.css';

// All suggestions (ADR-0021 §10): every label, new label and filing an AI or an agent suggested, waiting by default,
// filtered by source, label, project or folder, organising run (`?run=`, the run's job id), kind and state, 50 to a
// page. A person with authority confirms or rejects one, the ticked ones, or every one shown, in one form; the form
// names exactly the suggestions shown. Each says who suggested it and, once decided, who decided it, on separate lines,
// and the run it came from when an organising run made it (one of the newest RUNS_LISTED the person may see), linking
// to that run's suggestions. Rendered on the server from the address, so it works without JavaScript; every link and
// the decision's way back keep the filters.

export const metadata: Metadata = { title: 'All suggestions' };

export default async function SuggestionsPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const place = parseSuggestionsPlace(sp);
  const offset = place.offset ?? 0;

  const [listResult, meResult, places, sourceResult, labelResult, runsResult] = await Promise.all([
    // With the names of who made, asked for and decided each (`include=actors`, owner's page budget).
    apiTry<SuggestionsResponse>(suggestionsApiPath({ ...place, limit: SUGGESTIONS_PAGE, include: 'actors' })),
    meTry(),
    // Every folder of the projects in use and the projects, in one call (project API rules: no call per project).
    foldersAndProjects(),
    place.source ? apiTry<SourceView>(`/v1/sources/${place.source}`) : null,
    place.label ? apiTry<LabelView>(`/v1/labels/${place.label}`) : null,
    apiTry<JobView[]>(RUNS_API_PATH),
  ]);
  // The newest organising runs, and the one filtered by when it is older than those.
  const runs = runsResult.ok ? runsResult.data : [];
  const olderResult = place.run && !runs.some(r => r.id === place.run) ? await apiTry<JobView>(`/v1/jobs/${place.run}`) : null;
  const older = olderResult?.ok && olderResult.data.kind === ORGANISE_RUN_JOB_KIND ? olderResult.data : null;
  const filteredRun = runs.find(r => r.id === place.run) ?? older;
  const runChoices = older ? [...runs, older] : runs;
  const byPreview = runsByPreview(runChoices);
  const projectsResult = places.projects;
  const foldersResult = places.folders;
  const projects = projectsResult.ok ? projectsResult.data : [];
  const foldersOf = foldersResult.ok ? foldersResult.data : new Map<string, FolderView[]>();
  const canConfirm = meResult.ok ? meResult.data.capabilities.canConfirm : true;
  const names = actorNames(listResult.ok ? listResult.data.actors ?? [] : []);
  const list = listResult.ok ? listResult.data : null;
  const items = list?.items ?? [];
  const total = list?.total ?? 0;
  const state = place.state ?? 'suggested';
  const here = suggestionsHref(place);
  const whereValue = place.where ? `${place.where.kind}:${place.where.id}` : '';

  return (
    <section className={s.page}>
      <header className={s.head}>
        <h1>All suggestions</h1>
        {/* One sentence saying what the page is for (ADR-0023 §6). Its one main action is "Confirm all N shown". */}
        <p className="lede" data-testid="page-purpose">
          Labels, new labels and filings that an AI or an agent suggested, each only a suggestion until a person with authority confirms it.
        </p>
        <p className={s.hint}>Who suggested it stays recorded, apart from who decided it.</p>
      </header>
      <PageNotice notice={sp.notice} />

      <form method="get" action="/suggestions" className={s.filter} role="search" aria-label="Filter suggestions" data-testid="suggestions-filter">
        {place.source ? <input type="hidden" name="source" value={place.source} /> : null}
        {place.label ? <input type="hidden" name="label" value={place.label} /> : null}
        <div className={`${s.field} ${s.stateField}`}>
          <label htmlFor="suggestions-state">Show</label>
          <select id="suggestions-state" name="state" defaultValue={place.state ?? ''}>
            <option value="">{labelOf(assignmentStateTerms, 'suggested')}: waiting for a decision</option>
            <option value="confirmed">{labelOf(assignmentStateTerms, 'confirmed')}</option>
            <option value="rejected">{labelOf(assignmentStateTerms, 'rejected')}</option>
          </select>
        </div>
        <div className={s.field}>
          <label htmlFor="suggestions-kind">Kind</label>
          <select id="suggestions-kind" name="kind" defaultValue={place.kind ?? ''}>
            <option value="">Every kind</option>
            {SuggestionKind.options.map(k => (
              <option key={k} value={k}>
                {labelOf(suggestionKindTerms, k)}
              </option>
            ))}
          </select>
        </div>
        <div className={s.field}>
          <label htmlFor="suggestions-where">Where</label>
          <select id="suggestions-where" name="where" defaultValue={whereValue}>
            <option value="">Everywhere</option>
            {projects.map(p => {
              const folders = foldersOf.get(p.id) ?? [];
              return (
                <optgroup key={p.id} label={p.name}>
                  <option value={`project:${p.id}`}>{p.name}</option>
                  {folderChoices(folders).map(c => (
                    <option key={c.folder.id} value={`folder:${c.folder.id}`}>
                      {pathText([p.name, ...c.path])}
                    </option>
                  ))}
                </optgroup>
              );
            })}
          </select>
        </div>
        {runChoices.length || place.run ? (
          <div className={`${s.field} ${s.runField}`}>
            <label htmlFor="suggestions-run">Organising run</label>
            <select id="suggestions-run" name="run" defaultValue={place.run ?? ''} data-testid="suggestions-run">
              <option value="">Every run, and asked one by one</option>
              {runChoices.map(r => (
                <option key={r.id} value={r.id}>
                  {runLabel(r)}
                </option>
              ))}
              {/* A run this person cannot see (another person's) or that is gone: kept, so Show keeps the filter. */}
              {place.run && !filteredRun ? <option value={place.run}>A run that could not be loaded</option> : null}
            </select>
          </div>
        ) : null}
        <button type="submit" className="secondary">
          Show
        </button>
      </form>

      {place.source || place.label || place.run ? (
        <ul className={s.chips} aria-label="Also filtered by" data-testid="suggestions-chips">
          {place.source ? (
            <li className={s.chip}>
              Source:{' '}
              {sourceResult?.ok ? <a href={`/sources/${place.source}/read`}>{sourceResult.data.title || 'Untitled source'}</a> : 'a source that could not be loaded'}{' '}
              <a className={s.clear} href={suggestionsHref({ ...place, source: undefined, offset: undefined })}>
                Show every source
              </a>
            </li>
          ) : null}
          {place.run ? (
            <li className={s.chip} data-testid="suggestions-chip-run">
              Run:{' '}
              {filteredRun ? runLabel(filteredRun) : 'a run that could not be loaded'}{' '}
              <a className={s.clear} href={suggestionsHref({ ...place, run: undefined, offset: undefined })}>
                Show every run
              </a>
            </li>
          ) : null}
          {place.label ? (
            <li className={s.chip}>
              Label:{' '}
              {labelResult?.ok ? <a href={`/labels/${place.label}`}>{labelResult.data.name}</a> : 'a label that could not be loaded'}{' '}
              <a className={s.clear} href={suggestionsHref({ ...place, label: undefined, offset: undefined })}>
                Show every label
              </a>
            </li>
          ) : null}
        </ul>
      ) : null}

      {!listResult.ok ? <ProblemNotice problem={listResult.problem} title="The suggestions could not be loaded." /> : null}

      <section id="list" className={s.listPanel} aria-labelledby="list-title" data-testid="suggestions-list">
        <h2 id="list-title" className={s.listTitle} title={codeTitle(assignmentStateTerms, state)}>
          {labelOf(assignmentStateTerms, state)}<Count n={total} />
        </h2>
        {items.length ? (
          <>
            <p className={s.hint}>
              {state !== 'suggested'
                ? 'Decided suggestions stay as history, so the same suggestion does not come back.'
                : canConfirm
                  ? 'Confirm or reject each one, tick some, or decide every one shown. A decision covers only what this page shows.'
                  : 'Only a person with authority confirms or rejects a suggestion.'}
            </p>
            <SuggestionList
              groups={[{ key: 'all', items }]}
              names={names}
              canConfirm={canConfirm}
              back={here}
              hash="list"
              label="Suggestions shown"
              select
              allWords={n => ({ confirm: `Confirm all ${n} shown`, reject: `Reject all ${n} shown` })}
              runs={byPreview}
              confirmAllIsMain
              testId="all-suggestions"
            />
          </>
        ) : listResult.ok ? (
          // An empty page says what to do first (ADR-0023 §6): with nothing waiting, the way to the sources to organise.
          <div className={`card ${s.empty}`} data-testid="suggestions-empty">
            <h3 className={s.emptyTitle}>
              {state === 'suggested'
                ? offset
                  ? 'Nothing more waits on this page.'
                  : 'Nothing waits for a decision here.'
                : `Nothing ${labelOf(assignmentStateTerms, state).toLowerCase()} here.`}
            </h3>
            {state === 'suggested' && !offset ? (
              <>
                <p className={s.emptyText}>
                  An AI suggests labels and folders only when a person asks it to organise a source; an agent with a token can suggest labels.
                </p>
                <p className={s.emptyText}>
                  <a className="button secondary" href="/files" data-testid="suggestions-empty-files">
                    Open All files and folders
                  </a>
                </p>
              </>
            ) : null}
          </div>
        ) : null}

        {offset || offset + items.length < total ? (
          <nav className={s.pages} aria-label="Pages of suggestions" data-testid="suggestions-pages">
            {offset ? (
              <a href={suggestionsHref({ ...place, offset: Math.max(0, offset - SUGGESTIONS_PAGE) || undefined }, undefined, 'list')} rel="prev">
                Newer
              </a>
            ) : null}
            <span className={s.pageText}>
              {items.length ? `${offset + 1} to ${offset + items.length} of ${total}` : plural(total, 'suggestion', 'suggestions')}
            </span>
            {offset + items.length < total ? (
              <a href={suggestionsHref({ ...place, offset: offset + SUGGESTIONS_PAGE }, undefined, 'list')} rel="next">
                Older
              </a>
            ) : null}
          </nav>
        ) : null}
      </section>
    </section>
  );
}
