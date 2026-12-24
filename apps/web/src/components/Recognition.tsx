import { Fragment } from 'react';
import type { RecognitionMatch, RecognitionView } from '@poii/contracts';
import { apiTry, type Result } from '@/lib/api';
import { codeTitle, identifierKindTerms, labelOf } from '@/lib/labels';
import { identifierText, identifierWord, shareSentence, shareStep } from '@/lib/links';
import { ProblemNotice } from './ProblemNotice';
import s from './Recognition.module.css';

// What POII already holds of one revision (ADR-0015 §6, recognition levels 1, 2, 4 and 5), on the source page:
// - "Already in POII": the share of its paragraphs and messages other sources hold, as a sentence and a bar, and
//   those sources;
// - the same text elsewhere: exactly the same bytes (level 1), or the same text saved differently (level 2);
// - the same source elsewhere (level 5): the same link, DOI, ISBN, or title and author, with what matched;
// - what identifies this revision.
// Read only: recognition links; it never merges, changes or deletes anything. Rendered on the server, whole.

const sourceHref = (m: { sourceId: string; revisionId?: string; isCurrentRevision?: boolean }) =>
  `/sources/${encodeURIComponent(m.sourceId)}/read${m.revisionId && m.isCurrentRevision === false ? `?revision=${encodeURIComponent(m.revisionId)}` : ''}`;

function Matches({ matches, testId }: { matches: RecognitionMatch[]; testId: string }) {
  return (
    <ul className={s.list} data-testid={testId}>
      {matches.map(m => (
        <li key={m.sourceId}>
          <a href={sourceHref(m)}>{m.title || 'Untitled source'}</a>
          {m.isCurrentRevision ? null : <span className="hint"> · in its version {m.revisionNo}, not its current one</span>}
        </li>
      ))}
    </ul>
  );
}

/** The word for an identifier kind, with its code kept in `data-code` and the tooltip (ADR-0014). */
function IdentifierWord({ kind, inSentence = false }: { kind: string; inSentence?: boolean }) {
  return (
    <span data-code={kind} title={codeTitle(identifierKindTerms, kind)}>
      {inSentence ? identifierWord(kind) : labelOf(identifierKindTerms, kind)}
    </span>
  );
}

/** `folded`: inside a fold of the Reader's details, whose summary names it; the heading is then for assistive tech only. */
/** `loaded`: "already in POII" when the page has already read it (the Reader's context); else read here. */
export async function Recognition({
  sourceId, revisionId, folded = false, loaded,
}: { sourceId: string; revisionId?: string; folded?: boolean; loaded?: Result<RecognitionView> }) {
  const result = loaded ?? await apiTry<RecognitionView>(
    `/v1/sources/${encodeURIComponent(sourceId)}/recognition${revisionId ? `?revisionId=${encodeURIComponent(revisionId)}` : ''}`,
  );
  return (
    <section id="recognition" className={s.section} aria-labelledby="recognition-heading" data-testid="recognition">
      <h2 id="recognition-heading" className={folded ? 'visually-hidden' : undefined}>Already in POII</h2>
      {result.ok ? (
        <Found view={result.data} />
      ) : (
        <ProblemNotice problem={result.problem} title="What POII already holds of this text could not be loaded." />
      )}
    </section>
  );
}

function Found({ view }: { view: RecognitionView }) {
  const { overlap } = view;
  const more = overlap.sourceCount - overlap.sources.length;
  return (
    <div className="card" data-indexed={view.indexed ? 'true' : 'false'}>
      {view.isCurrentRevision ? null : <p className="hint">About version {view.revisionNo} of this source, the one shown above.</p>}
      {view.indexed ? (
        <div data-testid="overlap" data-share={overlap.share}>
          <p className={s.sentence} data-testid="overlap-share">
            {shareSentence(overlap)}
          </p>
          {overlap.comparedPassageCount ? (
            <div className={s.bar} aria-hidden="true">
              <span className={`${s.fill} ${s[`w${shareStep(overlap)}`] ?? ''}`} />
            </div>
          ) : null}
          {overlap.sources.length ? (
            <>
              <p className={s.lead}>The same paragraphs are in:</p>
              <ul className={s.list} data-testid="overlap-sources">
                {overlap.sources.map(o => (
                  <li key={o.sourceId}>
                    <a href={sourceHref(o)}>{o.title || 'Untitled source'}</a>
                    <span className="hint">
                      {' '}
                      · {o.sharedPassageCount} {o.sharedPassageCount === 1 ? 'paragraph or message' : 'paragraphs and messages'}
                    </span>
                  </li>
                ))}
              </ul>
              {more > 0 ? <p className="hint">And {more} more {more === 1 ? 'source' : 'sources'}.</p> : null}
            </>
          ) : null}
          <p className="hint">
            POII compares paragraphs and messages of at least {overlap.minPassageChars} characters. Headings, short replies and
            an importer&rsquo;s own lines are left out.
          </p>
        </div>
      ) : (
        <p className="notice" role="status" data-testid="recognition-indexing">
          POII is still indexing this text. Until it is done, it cannot say how much of the text other sources hold, or find
          the same text saved differently or the same source by its link, DOI or ISBN. Look again in a little while.
        </p>
      )}

      <h3 className={s.heading}>The same text elsewhere</h3>
      {view.sameBytes.length || view.sameText.length ? (
        <>
          {view.sameBytes.length ? (
            <>
              <p className={s.lead}>Exactly the same bytes:</p>
              <Matches matches={view.sameBytes} testId="same-bytes" />
            </>
          ) : null}
          {view.sameText.length ? (
            <>
              <p className={s.lead}>The same text, saved differently (only line endings, spaces and the like differ):</p>
              <Matches matches={view.sameText} testId="same-text" />
            </>
          ) : null}
        </>
      ) : (
        <p className="muted">{view.indexed ? 'No other source holds this same text.' : 'No other source holds exactly these bytes.'}</p>
      )}

      {view.indexed ? (
        <>
          <h3 className={s.heading}>The same source elsewhere</h3>
          {!view.identifiers.length ? (
            <p className="muted">
              POII found no link, DOI, ISBN, or title and author for this text, so it cannot recognise the same source by them.
            </p>
          ) : view.sameSource.length ? (
            <ul className={s.list} data-testid="same-source">
              {view.sameSource.map(m => (
                <li key={m.sourceId}>
                  <a href={sourceHref(m)}>{m.title || 'Untitled source'}</a>
                  <span className="hint">
                    {' '}
                    · the same{' '}
                    {m.identifiers.map((i, n) => (
                      <span key={`${i.kind}:${i.value}`}>
                        {n ? ', ' : null}
                        <IdentifierWord kind={i.kind} inSentence /> <span className="mono break">{identifierText(i)}</span>
                      </span>
                    ))}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">No other source has the same link, DOI, ISBN, or title and author.</p>
          )}
          {view.identifiers.length ? (
            <>
              <h3 className={s.heading}>What identifies this text</h3>
              <dl className="pairs" data-testid="identifiers">
                {view.identifiers.map(i => (
                  <Fragment key={`${i.kind}:${i.value}`}>
                    <dt>
                      <IdentifierWord kind={i.kind} />
                    </dt>
                    <dd className="mono break">{identifierText(i)}</dd>
                  </Fragment>
                ))}
              </dl>
            </>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
