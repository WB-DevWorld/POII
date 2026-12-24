import type { Metadata } from 'next';
import type { BrowseResponse, FolderView, ProjectView, SearchPageRecord, SearchPageResponse } from '@poii/contracts';
import { ProblemNotice } from '@/components/ProblemNotice';
import { SearchCutNotice } from '@/components/SearchCutNotice';
import { apiTry, query } from '@/lib/api';
import { foldersByProject } from '@/lib/folders';
import { searchCutAt } from '@/lib/format';
import { first, type SearchParams } from '@/lib/notices';
import {
  browseWord, groupHits, jumpRows, nameWords, queryOf, rowPlace, rowQuote, rowSource, SEARCH_LIMIT, summaryLine, QUERY_MAX, type RowPlace, type RowQuote,
  type RowSource,
} from './logic';
import { JumpGroup, PassageRow, RecordRow, TechnicalDetails } from './Results';
import s from './search.module.css';

export const metadata: Metadata = { title: 'Search results' };

// The search results page (ADR-0023 §4 to §6). One page for both ways in: the search field of the menu and "Find
// only, no AI" both load `/search?q=`, a plain GET form, so it works without JavaScript. The field is repeated here
// with what was searched, and what the search covers comes next, above the results. Results come in three groups:
// "Jump to" (projects, folders and files whose names hold the words), "What was said" (passages, each leading with the
// words found) and "Records" (each as its sentence, with the quote it came from and the way back to where it was said).
//
// The page is read in one round of calls that run side by side (project API rules, 14 Dec 2026): the search with
// what its rows show beyond each hit (`GET /v1/search/page`: where a source is filed and when, whether it is never sent
// to AI; a record's quote, who said it and when), and for "Jump to" the lists the rest of the app reads (projects,
// every folder in one call, and sources by title). A row is shown without a part the API did not give, never with a
// guess. "Jump to" is an aid, so a list that fails is left out.

/** Projects, their folders and the sources whose titles may hold the words, for "Jump to". Nothing when there are no words. */
async function names(q: string): Promise<{ projects: ProjectView[]; folders: Map<string, FolderView[]>; items: BrowseResponse['items'] }> {
  const word = browseWord(nameWords(q).words);
  if (!word) return { projects: [], folders: new Map(), items: [] };
  const [projects, folders, browse] = await Promise.all([
    apiTry<ProjectView[]>('/v1/projects?archived=true'),
    foldersByProject(true),
    apiTry<BrowseResponse>(`/v1/browse${query({ q: word, limit: 50 })}`),
  ]);
  return { projects: projects.ok ? projects.data : [], folders: folders.ok ? folders.data : new Map(), items: browse.ok ? browse.data.items : [] };
}

export default async function SearchPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const q = queryOf(first(sp.q));
  const [page, named] = q
    ? await Promise.all([apiTry<SearchPageResponse>(`/v1/search/page${query({ q, limit: SEARCH_LIMIT, meaning: '1' })}`), names(q)])
    : [null, null];
  const result = page ? (page.ok ? { ok: true as const, data: page.data.search } : page) : null;
  const hits = result?.ok ? result.data.hits : [];
  // After a failed search nothing is listed, names included: the notice says what to do.
  const jump = result?.ok && named ? jumpRows(q, named.projects, named.folders, named.items) : [];
  // ADR-0015 §8 search at size: the API looked only at the first rankLimit passages holding the words.
  const cutAt = result?.ok ? searchCutAt(result.data) : null;
  const { said, records } = groupHits(hits);
  // ADR-0028: what is close in meaning and was not found by its words. Absent while search by meaning is off.
  const meaning = result?.ok ? result.data.byMeaning : undefined;
  const near = meaning?.hits ?? [];

  // Each record with its quote, each passage's source, and where each source (a passage's own, or the one a record
  // quotes) is filed: all in the same answer as the search.
  const details = new Map<string, SearchPageRecord>();
  const quotes = new Map<string, RowQuote | null>();
  const places = new Map<string, RowPlace | null>();
  const sources = new Map<string, RowSource>();
  if (page?.ok) {
    for (const r of page.data.records) {
      details.set(r.id, r);
      quotes.set(r.id, rowQuote(r.primaryEvidence ? [r.primaryEvidence] : []));
    }
    for (const f of page.data.filings) places.set(f.sourceId, rowPlace(f));
    for (const src of page.data.sources) sources.set(src.id, rowSource(src));
  }
  /** Where a record is filed: where the source it quotes is. Left out when that is not known or it is filed nowhere, as in every list of records. */
  const recordPlace = (id: string) => {
    const sourceId = quotes.get(id)?.sourceId;
    return (sourceId ? places.get(sourceId) : undefined) ?? undefined;
  };

  return (
    <section className={s.page}>
      <h1>Search results</h1>
      <p className="lede" data-testid="page-purpose">
        Find the words you remember in what was said and in your records, and open each result where it was said.
      </p>
      <form method="get" action="/search" role="search" className={`search-form ${s.form}`} aria-label="Search sources and records">
        <label htmlFor="q" className="visually-hidden">Search</label>
        <input id="q" name="q" type="search" defaultValue={q} placeholder='Words or "a phrase"' maxLength={QUERY_MAX} aria-describedby="q-help" />
        <button type="submit" data-testid="main-action">Search</button>
      </form>
      <p className={`hint ${s.help}`} id="q-help">
        Put a phrase in quotation marks to find its words side by side, and a minus sign before a word to leave out what holds it.
      </p>

      <section className={s.scope} aria-label="What this search covers" data-testid="search-scope">
        <p>
          <span className="tag" data-code="without_ai">
            {meaning ? 'Find only, no AI provider' : 'Find only, no AI'}
          </span>{' '}
          This search runs inside POII: nothing is sent to an AI provider, and it costs nothing.
          {meaning ? ' A small model on this server also looks for what is close in meaning.' : null}
        </p>
        <p data-testid="search-scope-in">
          <strong>{result?.ok ? 'Searched:' : 'Search looks in:'}</strong> the newest version of every source, and every record. Records awaiting review and
          rejected records are included, and so are archived sources and sources marked “never send to AI”.
        </p>
        <p data-testid="search-scope-out">
          <strong>{result?.ok ? 'Left out:' : 'It leaves out:'}</strong> deleted sources, and earlier versions of a source.
          {meaning ? ' What is marked “never send to AI” is found by its words only.' : null}
        </p>
        <p className={s.ask}>
          <a href="/ask" data-testid="search-ask">
            Ask this in a chat instead
          </a>
        </p>
      </section>

      {result && !result.ok ? (
        <div data-testid="search-failed">
          <ProblemNotice problem={result.problem} title="Search failed." />
          <p className={s.next} data-testid="search-failed-next">
            Search only reads, so nothing was changed. Choose Search again in a moment; if it keeps failing, give the code above to whoever looks after this POII.
          </p>
        </div>
      ) : null}

      {/* After a failed search there is nothing to list: the notice above says what to do. */}
      {result && !result.ok ? null : (
        <div className={s.results}>
          {!q ? (
            <div className={`card ${s.empty}`} data-testid="search-empty">
              <h2>Nothing searched yet</h2>
              <p>Type a word or two you remember from what was said, then choose Search.</p>
              <p>
                To look around instead, open <a href="/files">Files and folders</a> or <a href="/records">All records</a>.
              </p>
            </div>
          ) : null}

          {result?.ok && hits.length === 0 && jump.length === 0 && near.length === 0 ? (
            <div className={`card ${s.empty}`} data-testid="search-none">
              <h2>Nothing found for “{q}”.</h2>
              <p>
                {meaning?.state === 'ready' || meaning?.state === 'reading'
                  ? 'Nothing holds these words, and nothing POII may compare is close in meaning. Try saying it another way.'
                  : 'POII looks for the words as they were written, and for close forms such as a plural, not for what they mean. Try fewer words or another spelling, or take the quotation marks or a minus sign away.'}
              </p>
              <p>
                To look around instead, open <a href="/files">Files and folders</a> or <a href="/records">All records</a>.
              </p>
            </div>
          ) : null}

          {hits.length || jump.length ? (
            <p className={s.total} data-testid="search-summary">
              {summaryLine(q, said.length, records.length)}
            </p>
          ) : null}
          {cutAt ? <SearchCutNotice cutAt={cutAt} found={hits.length > 0} /> : null}

          {jump.length ? <JumpGroup rows={jump} words={nameWords(q).words} /> : null}

          {said.length ? (
            <section className={s.group} aria-labelledby="said-title">
              <h2 id="said-title">What was said ({said.length})</h2>
              <ul className={s.list} data-testid="source-hits">
                {said.map(hit => (
                  <PassageRow key={hit.id} hit={hit} place={places.get(hit.id)} source={sources.get(hit.id)} />
                ))}
              </ul>
            </section>
          ) : null}

          {records.length ? (
            <section className={s.group} aria-labelledby="records-title">
              <h2 id="records-title">Records ({records.length})</h2>
              <ul className={s.list} data-testid="record-hits">
                {records.map(hit => (
                  <RecordRow key={hit.id} hit={hit} detail={details.get(hit.id) ?? null} quote={quotes.get(hit.id) ?? null} place={recordPlace(hit.id)} />
                ))}
              </ul>
            </section>
          ) : null}

          {near.length ? (
            <section className={s.group} aria-labelledby="meaning-title" data-testid="meaning-group">
              <h2 id="meaning-title">Close in meaning ({near.length})</h2>
              <p className={s.where}>These do not hold all your words, but say something similar.</p>
              <ul className={s.list} data-testid="meaning-hits">
                {near.map(hit =>
                  hit.type === 'source' ? (
                    <PassageRow key={hit.id} hit={hit} place={places.get(hit.id)} source={sources.get(hit.id)} />
                  ) : (
                    <RecordRow key={hit.id} hit={hit} detail={details.get(hit.id) ?? null} quote={quotes.get(hit.id) ?? null} place={recordPlace(hit.id)} />
                  ),
                )}
              </ul>
            </section>
          ) : null}
          {meaning && meaning.state !== 'ready' ? (
            <p className="hint" data-testid="meaning-state" data-code={meaning.state}>
              {meaning.state === 'reading'
                ? 'POII is still reading some of your sources for their meaning. Search again later and it may find more.'
                : 'Only words were searched this time: the part that looks for meaning did not answer. Search again in a moment.'}
            </p>
          ) : null}
        </div>
      )}

      {result?.ok ? (
        <TechnicalDetails q={result.data.query} limit={SEARCH_LIMIT} rankLimit={result.data.rankLimit} truncated={result.data.truncated} hits={[...hits, ...near]} />
      ) : null}
    </section>
  );
}
