import type { ReactNode } from 'react';
import type { LinkView, RecognitionView, SearchResponse, SourceView } from '@poii/contracts';
import { addLinkAction, decideLinkAction, removeLinkAction } from '@/app/sources/[id]/link-actions';
import { meTry } from '@/lib/me';
import { apiTry, query, type Problem, type Result } from '@/lib/api';
import { formatDay, headlineParts, searchCutAt } from '@/lib/format';
import { codeTitle, labelOf, linkKindTerms, linkMadeByTerms } from '@/lib/labels';
import {
  basisReason, linkChoices, linkedNotice, linkIdParam, linkSentence, linksSummary, readLink, shareShort, sourceLinksHref,
  titleMatches, type LinksPlace,
} from '@/lib/links';
import { first } from '@/lib/notices';
import { ActionForm, SubmitButton } from './ActionForm';
import { ProblemNotice } from './ProblemNotice';
import { SearchCutNotice } from './SearchCutNotice';
import s from './SourceLinks.module.css';

// Typed links between sources (ADR-0015 §6, recognition level 7) on a source's page: its links both ways, each read
// from this source's point of view ("This replaces X", "Y replaces this", "Same as Z"); the suggestions waiting, with
// Confirm and Reject for a person with authority and recognition's reason; the rejected ones; and "Add a link".
//
// Everything works without JavaScript. The state lives in the address: `?linkq=` searches for the other source,
// `?linkTo=` is the one chosen, `?linked=` a fixed notice after acting. Writes are server actions (link-actions.ts).
// A link never merges, changes or deletes a source.

/** How many sources "Add a link" offers for one search. */
const CHOICES = 10;

type Params = Record<string, string | string[] | undefined>;
type Candidate = { id: string; title: string; headline: string | null; archived: boolean };

/** The page's own address state that the links section keeps: the revision shown and the record a passage is for. */
const placeOf = (sp: Params): LinksPlace => ({ revision: linkIdParam(sp.revision), addTo: linkIdParam(sp.addTo) });

/**
 * Sources to link with: titles holding every word (among the 200 newest sources), then sources whose text matches
 * (`/v1/search`, which reads passages, not titles). A failure of one still shows the other. `cutAt`: the search
 * looked only at the first rankLimit passages holding the words (ADR-0015 §8 search at size), else null.
 */
async function findSources(q: string, loaded?: { byTitle: Result<SourceView[]>; byText: Result<SearchResponse> }): Promise<{ list: Candidate[]; problem: Problem | null; cutAt: number | null }> {
  const [byTitle, byText] = loaded ? [loaded.byTitle, loaded.byText] : await Promise.all([
    // By title on the server, every source whatever its age (owner's page budget: not the newest 200 to filter here).
    apiTry<SourceView[]>(`/v1/sources${query({ archived: 'all', title: q, limit: CHOICES })}`),
    apiTry<SearchResponse>(`/v1/search${query({ q, limit: 20 })}`),
  ]);
  const list: Candidate[] = [];
  if (byTitle.ok) {
    for (const src of byTitle.data) {
      if (titleMatches(src.title, q)) list.push({ id: src.id, title: src.title, headline: null, archived: !!src.archivedAt });
    }
  }
  if (byText.ok) {
    for (const hit of byText.data.hits) {
      if (hit.type === 'source' && !list.some(c => c.id === hit.id)) list.push({ id: hit.id, title: hit.title, headline: hit.headline, archived: false });
    }
  }
  const problem = !byTitle.ok && !byText.ok ? byText.problem : null;
  return { list: list.slice(0, CHOICES), problem, cutAt: byText.ok ? searchCutAt(byText.data) : null };
}

function Headline({ text }: { text: string }) {
  return (
    <span className={`hint ${s.headline}`}>
      {headlineParts(text).map((part, i) => (part.hit ? <mark key={i}>{part.text}</mark> : <span key={i}>{part.text}</span>))}
    </span>
  );
}

/** Hidden fields that bring an action back to this page, as it was. */
function Back({ sourceId, place }: { sourceId: string; place: LinksPlace }) {
  return (
    <>
      <input type="hidden" name="sourceId" value={sourceId} />
      {place.revision ? <input type="hidden" name="revision" value={place.revision} /> : null}
    </>
  );
}

function LinkItem({ link, sourceId, testId, children }: { link: LinkView; sourceId: string; testId: string; children?: ReactNode }) {
  const r = readLink(link, sourceId);
  const reason = link.madeBy === 'recognition' ? basisReason(link.basis) : null;
  const when =
    link.state === 'suggested' || !link.decidedAt
      ? formatDay(link.createdAt)
      : link.madeBy === 'person'
        ? formatDay(link.decidedAt)
        : `${link.state === 'confirmed' ? 'confirmed' : 'rejected'} ${formatDay(link.decidedAt)}`;
  return (
    <li className={s.item} data-testid={testId} data-kind={link.kind} data-state={link.state} data-direction={r.outgoing ? 'from' : 'to'}>
      <p className={s.phrase} data-testid="link-phrase" data-code={link.kind} title={codeTitle(linkKindTerms, link.kind)}>
        {r.before}
        <a href={`/sources/${encodeURIComponent(r.other.id)}/read`}>{r.other.title || 'Untitled source'}</a>
        {r.after}
      </p>
      <p className={`hint ${s.meta}`}>
        <span data-code={link.madeBy} title={codeTitle(linkMadeByTerms, link.madeBy)} data-testid="link-made-by">
          {labelOf(linkMadeByTerms, link.madeBy)}
        </span>
        {when ? ` · ${when}` : ''}
      </p>
      {reason ? (
        <p className={`hint ${s.meta}`} data-testid="link-reason">
          Why: {reason}
        </p>
      ) : null}
      {link.note ? <p className={`hint ${s.meta} ${s.note}`}>Note: {link.note}</p> : null}
      {children}
    </li>
  );
}

/** `folded`: inside a fold of the Reader's details, whose summary names it; the heading is then for assistive tech only. */
/**
 * `links`: this source's links, and `linking`: the sources found for `linkq` or the one chosen (`linkTo`), when the page
 * has already read them (the Reader's context); else read here.
 */
export async function SourceLinks({
  sourceId, searchParams, folded = false, links: loadedLinks, linking,
}: {
  sourceId: string;
  searchParams: Params;
  folded?: boolean;
  links?: LinkView[];
  linking?: { find: { byTitle: SourceView[]; byText: Result<SearchResponse> } | null; chosen: SourceView | null };
}) {
  const place = placeOf(searchParams);
  const q = (first(searchParams.linkq) ?? '').trim().slice(0, 200);
  const linkTo = linkIdParam(searchParams.linkTo);
  const [links, me, found, chosen] = await Promise.all([
    loadedLinks ? ({ ok: true, data: loadedLinks } as const) : apiTry<LinkView[]>(`/v1/sources/${encodeURIComponent(sourceId)}/links`),
    meTry(),
    q && !linkTo ? findSources(q, linking?.find ? { byTitle: { ok: true, data: linking.find.byTitle }, byText: linking.find.byText } : undefined) : null,
    linkTo
      ? linking
        ? (linking.chosen ? { ok: true as const, data: linking.chosen } : { ok: false as const, problem: { code: 'not_found', message: 'Source not found', status: 404 } })
        : apiTry<SourceView>(`/v1/sources/${linkTo}`)
      : null,
  ]);
  const canConfirm = me.ok && me.data.capabilities.canConfirm;
  const canPropose = me.ok && me.data.capabilities.canPropose;
  const all = links.ok ? links.data : [];
  const waiting = all.filter(l => l.state === 'suggested');
  const confirmed = all.filter(l => l.state === 'confirmed');
  const rejected = all.filter(l => l.state === 'rejected');
  const notice = linkedNotice(searchParams.linked);
  const href = (extra: LinksPlace, anchor?: string) => sourceLinksHref(sourceId, { ...place, ...extra }, anchor);
  const sentence = (l: LinkView) => {
    const r = readLink(l, sourceId);
    return linkSentence(l.kind, r.outgoing, r.other.title);
  };

  return (
    <section id="links" className={s.section} aria-labelledby="links-heading" data-testid="source-links">
      <h2 id="links-heading" className={folded ? 'visually-hidden' : undefined}>Links to other sources</h2>
      {notice ? (
        <p className="notice ok" role="status" data-testid="links-notice" data-notice={String(searchParams.linked)}>
          {notice}
        </p>
      ) : null}
      {!links.ok ? <ProblemNotice problem={links.problem} title="The links of this source could not be loaded." /> : null}

      {waiting.length ? (
        <div className="card" data-testid="link-suggestions">
          <h3>Suggestions waiting · {waiting.length}</h3>
          <p className="hint">
            {canConfirm
              ? 'Confirm a suggestion to make it count, or reject it: a rejected suggestion does not come back.'
              : 'A person with authority confirms or rejects each suggestion.'}
          </p>
          <ul className={s.list}>
            {waiting.map(l => (
              <LinkItem key={l.id} link={l} sourceId={sourceId} testId="link-suggestion">
                {canConfirm ? (
                  <ActionForm action={decideLinkAction} aria-label={`Decide: ${sentence(l)}`}>
                    <Back sourceId={sourceId} place={place} />
                    <input type="hidden" name="linkId" value={l.id} />
                    <div className={s.actions}>
                      <SubmitButton name="state" value="confirmed">
                        Confirm
                      </SubmitButton>
                      <SubmitButton className="secondary" name="state" value="rejected">
                        Reject
                      </SubmitButton>
                    </div>
                  </ActionForm>
                ) : null}
              </LinkItem>
            ))}
          </ul>
        </div>
      ) : null}

      {links.ok && confirmed.length === 0 ? (
        <p className="muted" data-testid="no-links">
          No links yet. A link says how this source relates to another: the same source, a newer version, support, a
          contradiction, a mention, or where it came from. It never changes either source.
        </p>
      ) : null}
      {confirmed.length ? (
        <div className={`card ${s.linked}`} data-testid="link-list">
          <h3>Linked · {confirmed.length}</h3>
          <ul className={s.list}>
            {confirmed.map(l => (
              <LinkItem key={l.id} link={l} sourceId={sourceId} testId="link">
                {canConfirm ? (
                  <ActionForm action={removeLinkAction} aria-label={`Remove: ${sentence(l)}`}>
                    <Back sourceId={sourceId} place={place} />
                    <input type="hidden" name="linkId" value={l.id} />
                    <div className={s.actions}>
                      <SubmitButton className="secondary">Remove link</SubmitButton>
                    </div>
                  </ActionForm>
                ) : null}
              </LinkItem>
            ))}
          </ul>
        </div>
      ) : null}

      {rejected.length ? (
        <details className={s.rejected} data-testid="links-rejected">
          <summary>Rejected suggestions · {rejected.length}</summary>
          <p className="hint">POII does not suggest these again. Removing one lets it be suggested again.</p>
          <ul className={s.list}>
            {rejected.map(l => (
              <LinkItem key={l.id} link={l} sourceId={sourceId} testId="link-rejected">
                {canConfirm ? (
                  <ActionForm action={removeLinkAction} aria-label={`Remove the rejection: ${sentence(l)}`}>
                    <Back sourceId={sourceId} place={place} />
                    <input type="hidden" name="linkId" value={l.id} />
                    <div className={s.actions}>
                      <SubmitButton className="secondary">Remove the rejection</SubmitButton>
                    </div>
                  </ActionForm>
                ) : null}
              </LinkItem>
            ))}
          </ul>
        </details>
      ) : null}

      {canPropose ? (
        <div className={`card ${s.add}`} id="add-link" data-testid="add-link">
          <h3>Add a link</h3>
          {chosen?.ok ? (
            <>
              <p className={s.chosen} data-testid="link-chosen">
                Linking this source with <a href={`/sources/${encodeURIComponent(chosen.data.id)}/read`}>{chosen.data.title}</a>.{' '}
                <a href={href({ linkq: q || undefined }, 'add-link')}>Choose another source</a>
              </p>
              <ActionForm action={addLinkAction} aria-label="Add a link" testId="add-link-form">
                <Back sourceId={sourceId} place={place} />
                <input type="hidden" name="otherId" value={chosen.data.id} />
                <label htmlFor="link-how">How are they linked?</label>
                <select id="link-how" name="how" required defaultValue="">
                  <option value="">Choose how they are linked</option>
                  {linkChoices(chosen.data.title).map(c => (
                    <option key={c.value} value={c.value}>
                      {c.text}
                    </option>
                  ))}
                </select>
                <label htmlFor="link-note">Note (optional)</label>
                <input id="link-note" name="note" maxLength={2000} />
                <p className="hint">
                  {canConfirm
                    ? 'The link counts at once. It never changes either source, and you can remove it later.'
                    : 'It is saved as a suggestion until a person with authority confirms it. It never changes either source.'}
                </p>
                <div className={s.actions}>
                  <SubmitButton>{canConfirm ? 'Add link' : 'Suggest link'}</SubmitButton>
                  <a className="button secondary" href={href({})}>
                    Cancel
                  </a>
                </div>
              </ActionForm>
            </>
          ) : (
            <>
              {chosen && !chosen.ok ? (
                chosen.problem.status === 404 ? (
                  <p className="notice warn" role="status">
                    That source is not available. It may have been deleted. Find another one.
                  </p>
                ) : (
                  <ProblemNotice problem={chosen.problem} title="The source to link with could not be loaded." />
                )
              ) : null}
              <form method="get" action={`/sources/${encodeURIComponent(sourceId)}/read#add-link`} role="search" aria-label="Find the other source" data-testid="link-search">
                <input type="hidden" name="panel" value="details" />
                {place.revision ? <input type="hidden" name="revision" value={place.revision} /> : null}
                {place.addTo ? <input type="hidden" name="addTo" value={place.addTo} /> : null}
                <label htmlFor="link-q">Find the other source by words from its title or its text</label>
                <div className={`search-form ${s.search}`}>
                  <input id="link-q" name="linkq" type="search" defaultValue={q} maxLength={200} required />
                  <button type="submit" className="secondary">
                    Find
                  </button>
                </div>
              </form>
              {found?.problem ? <ProblemNotice problem={found.problem} title="Sources could not be searched." /> : null}
              {found?.cutAt ? <SearchCutNotice cutAt={found.cutAt} found={found.list.length > 0} /> : null}
              {found && !found.problem && found.list.length === 0 ? (
                <p className="muted" data-testid="link-no-candidates">
                  No source matches “{q}”. Try other words from its title or its text.
                </p>
              ) : null}
              {found?.list.length ? (
                <ul className={s.choices} data-testid="link-candidates" aria-label="Sources found">
                  {found.list.map(c => (
                    <li key={c.id} className={s.choice} data-testid="link-candidate" data-source={c.id}>
                      <span className={s.choiceText}>
                        <span className={s.choiceTitle}>{c.title || 'Untitled source'}</span>
                        {c.archived ? <span className="tag">archived</span> : null}
                        {c.headline ? <Headline text={c.headline} /> : null}
                      </span>
                      {c.id === sourceId ? (
                        <span className="hint">This source</span>
                      ) : (
                        <a className="button secondary" href={href({ linkq: q, linkTo: c.id }, 'add-link')}>
                          Choose<span className="visually-hidden"> {c.title}</span>
                        </a>
                      )}
                    </li>
                  ))}
                </ul>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </section>
  );
}

/**
 * The reading view's short line about this source's links and what POII already holds of the revision being read,
 * such as " · 3 links · 82% already in POII", leading to the links (`hrefOf`: in the Reader, its panel's Details;
 * else the source page). Nothing when there is neither.
 */
export async function LinksSummary({
  sourceId, revisionId, hrefOf, loaded,
}: {
  sourceId: string;
  revisionId?: string;
  hrefOf?: (anchor: 'links' | 'recognition') => string;
  /** The links and "already in POII", when the page has already read them (the Reader's context); else read here. */
  loaded?: { links: Result<LinkView[]>; recognition: Result<RecognitionView> };
}) {
  const [links, recognition] = loaded
    ? [loaded.links, loaded.recognition]
    : await Promise.all([
        apiTry<LinkView[]>(`/v1/sources/${encodeURIComponent(sourceId)}/links`),
        apiTry<RecognitionView>(`/v1/sources/${encodeURIComponent(sourceId)}/recognition${revisionId ? `?revisionId=${encodeURIComponent(revisionId)}` : ''}`),
      ]);
  const all = links.ok ? links.data : [];
  const confirmed = all.filter(l => l.state === 'confirmed').length;
  const waiting = all.filter(l => l.state === 'suggested').length;
  const share = recognition.ok && recognition.data.indexed ? shareShort(recognition.data.overlap) : null;
  const text = linksSummary(confirmed, waiting, share);
  if (!text) return null;
  const anchor = confirmed || waiting ? 'links' : 'recognition';
  return (
    <>
      {' · '}
      <a href={hrefOf ? hrefOf(anchor) : sourceLinksHref(sourceId, { revision: revisionId }, anchor)} data-testid="reader-links">
        {text}
      </a>
    </>
  );
}
