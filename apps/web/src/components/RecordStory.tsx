import type { RecordDetail, RecordSummary } from '@poii/contracts';
import { actorName, formatTime } from '@/lib/format';
import { changeKindTerms, labelOf, lifecycleStatusTerms, markStateTerms, recordKindTerms, statedRoleTerms } from '@/lib/labels';
import { markStateOf } from '@/lib/reading';
import { formatDay } from '@/lib/format';
import { READ_WHERE_SAID, readWhereSaidHref } from '@/lib/rows';
import s from './RecordStory.module.css';

// A record told as a short story (ADR-0015 §3, the decision page): where it came from (the quote, with a link
// back to that exact place), what happened to it over time, what it replaced, what replaced it, and the records
// said around it. Plain words; the codes stay in the technical sections further down the page.

/** "25 Dec 2026, 02:34 UTC": a moment as the record's page dates it; an empty string for null. */
export function fullTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${formatDay(iso)}, ${formatTime(iso).slice(11)}`;
}

type Version = RecordDetail['versions'][number];

/** One line of the story for one version of the record. */
function storyLine(v: Version): string {
  const who = actorName(v.changedByDisplayName);
  switch (v.changeKind) {
    case 'create':
      return `Saved by ${who}`;
    case 'confirm':
      return `Confirmed by ${who}`;
    case 'reject':
      return `Rejected by ${who}`;
    case 'status': {
      const stage = typeof v.snapshot.lifecycleStatus === 'string' ? labelOf(lifecycleStatusTerms, v.snapshot.lifecycleStatus) : null;
      return stage ? `Stage set to “${stage}” by ${who}` : `Stage changed by ${who}`;
    }
    case 'edit':
      return `Wording or details changed by ${who}`;
    case 'evidence':
      return `Quoted passages changed by ${who}`;
    default:
      return `${labelOf(changeKindTerms, v.changeKind)} by ${who}`;
  }
}

export function RecordStory({ record, related }: { record: RecordDetail; related: RecordSummary[] }) {
  const state = markStateOf(record);
  const quotes = record.evidence.filter(e => e.role === 'primary').concat(record.evidence.filter(e => e.role !== 'primary')).slice(0, 3);
  const versions = [...record.versions].sort((a, b) => a.versionNo - b.versionNo);
  const confirmedSuccessors = record.supersededBy.filter(r => r.reviewState === 'confirmed');
  const current = confirmedSuccessors[confirmedSuccessors.length - 1];
  const others = related.filter(r => r.id !== record.id).slice(0, 5);
  // A current decision's stages still ahead of it, drawn as hollow steps after its history.
  const ahead: string[] = [];
  if (record.kind === 'decision' && state === 'confirmed') {
    if (record.lifecycleStatus !== 'implemented' && record.lifecycleStatus !== 'observed') ahead.push('Built and released');
    if (record.lifecycleStatus !== 'observed') ahead.push('Seen working in practice');
  }

  return (
    <section className={s.story} aria-labelledby="story-title" data-testid="record-story">
      <h2 id="story-title" className={s.heading}>
        The story of this {labelOf(recordKindTerms, record.kind).toLowerCase()}
      </h2>
      <p className={s.now} data-testid="story-now">
        Now: <strong data-code={state}>{labelOf(markStateTerms, state)}</strong>
        {record.reviewState !== 'rejected' ? ` · ${labelOf(lifecycleStatusTerms, record.lifecycleStatus)}` : ''}
        {current ? (
          <>
            {' · '}the current {labelOf(recordKindTerms, record.kind).toLowerCase()} on this is{' '}
            <a href={`/records/${current.id}`} data-testid="story-current">{current.title}</a>
          </>
        ) : null}
      </p>

      <h3 className={s.sub}>Where it came from</h3>
      {quotes.length ? (
        <ul className={s.quotes}>
          {quotes.map(e => {
            const read = readWhereSaidHref(e);
            return (
            <li key={e.id}>
              <blockquote className={s.quote}><mark>{e.locator.excerpt}</mark></blockquote>
              <p className={s.meta}>
                Said by {record.statedByDisplayName ? actorName(record.statedByDisplayName) : labelOf(statedRoleTerms, record.statedRole)}
                {e.sourceTitle ? ` in “${e.sourceTitle}”` : ''}
                {read ? (
                  <>
                    {' · '}
                    <a href={read} data-testid="story-read">
                      {READ_WHERE_SAID}
                    </a>
                  </>
                ) : (
                  ' · the source is no longer available'
                )}
                {e.anchorResult === 'lost' ? ' · not found in the newest version of the source' : ''}
              </p>
            </li>
            );
          })}
        </ul>
      ) : (
        <p className={s.meta}>It quotes no passage that is still available.</p>
      )}

      <h3 className={s.sub}>What happened to it</h3>
      <ol className={s.timeline} data-testid="story-timeline">
        {versions.map(v => (
          <li key={v.versionNo} data-step={v.changeKind}>
            <span className={s.when}>{fullTime(v.changedAt)}</span>
            <span className={s.dot} aria-hidden="true" />
            <span className={s.what}>
              {storyLine(v)}
              {v.note ? <span className={s.note}> · “{v.note}”</span> : null}
            </span>
          </li>
        ))}
      </ol>
      {ahead.length ? (
        <ol className={`${s.timeline} ${s.ahead}`} aria-label="Still to come" data-testid="story-ahead">
          {ahead.map(step => (
            <li key={step}>
              <span className={s.when}>not yet</span>
              <span className={s.dot} aria-hidden="true" />
              <span className={s.what}>{step}</span>
            </li>
          ))}
        </ol>
      ) : null}

      {record.supersedes || record.supersededBy.length ? (
        <>
          <h3 className={s.sub}>Replacements</h3>
          <ul className={s.plain}>
            {record.supersedes ? (
              <li>
                It replaces <a href={`/records/${record.supersedes.id}`}>{record.supersedes.title}</a>
                {record.reviewState === 'candidate' ? ' (once it is confirmed)' : ''}.
              </li>
            ) : null}
            {record.supersededBy.map(r => (
              <li key={r.id}>
                {r.reviewState === 'confirmed' ? 'Replaced by ' : 'A replacement waits for review: '}
                <a href={`/records/${r.id}`}>{r.title}</a>.
              </li>
            ))}
          </ul>
        </>
      ) : null}

      {others.length ? (
        <>
          <h3 className={s.sub}>Said around it</h3>
          <ul className={s.related} data-testid="story-related">
            {others.map(r => (
              <li key={r.id}>
                <a href={`/records/${r.id}`}>{r.title}</a>{' '}
                <span className={s.about}>
                  {labelOf(recordKindTerms, r.kind)} · {labelOf(markStateTerms, markStateOf(r))}
                </span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}
