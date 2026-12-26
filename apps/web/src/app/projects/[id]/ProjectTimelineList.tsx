import type { ReactNode } from 'react';
import type { ProjectTimeline, SourceView } from '@poii/contracts';
import { Icon } from '@/components/Icon';
import { weekdayDay } from '@/lib/format';
import { browseViewTerms, codeTitle, labelOf, markStateTerms } from '@/lib/labels';
import { PROJECT_LIST, projectHref, timelineDays } from '@/lib/project-page';
import s from './project.module.css';

// A project's Timeline (ADR-0023 §4; the owner's decision of 2026-12-25): every chat, file and decision of the project
// in date order, newest first, a day at a time. A chat or file is on the day it was added, a decision on the day it was
// confirmed; one replaced since stays in its place and says so. What waits for review is not decided, so it is not here.
// It comes with the page's one call, a page of PROJECT_LIST entries at a time, and works without JavaScript.

function DecisionEntry({ decision }: { decision: { id: string; title: string; current: boolean } }) {
  const [terms, code] = decision.current ? [browseViewTerms, 'decided_now'] as const : [markStateTerms, 'replaced'] as const;
  return (
    <li data-testid="timeline-decision" data-record-id={decision.id}>
      <a className={s.row} href={`/records/${decision.id}`}>
        <span className={s.tile}>
          <Icon name="review" />
        </span>
        <span className={s.rowText}>
          <span className={s.rowTitle}>{decision.title}</span>
          <span className={s.rowMeta}>Decision confirmed</span>
        </span>
        <span className={s.rowTags}>
          <span className={decision.current ? 'tag ok' : 'tag'} data-code={code} title={codeTitle(terms, code)}>{labelOf(terms, code)}</span>
        </span>
      </a>
    </li>
  );
}

/** `sourceRow`: the row of a chat or file, the same one as in the page's other sections. */
export function ProjectTimelineList({ projectId, timeline, offset, sourceRow }: {
  projectId: string; timeline: ProjectTimeline; offset: number; sourceRow: (source: SourceView) => ReactNode;
}) {
  const { items, total } = timeline;
  return (
    <section aria-labelledby="timeline-title" data-testid="project-timeline">
      <h2 id="timeline-title" className="visually-hidden">Timeline</h2>
      <p className={s.hint}>
        Every chat, file and decision of this project in date order, newest first: a chat or file on the day it was added, a
        decision on the day it was confirmed.
      </p>
      <div className={`card ${s.card}`}>
        {items.length ? (
          timelineDays(items).map(({ day, items: entries }) => (
            <section key={day} className={s.dayRows} aria-labelledby={`day-${day}`} data-testid="timeline-day" data-day={day}>
              <h3 id={`day-${day}`}>{weekdayDay(day)}</h3>
              <ul className={s.rows}>
                {entries.map(entry => (entry.kind === 'source' ? sourceRow(entry.source) : <DecisionEntry key={entry.decision.id} decision={entry.decision} />))}
              </ul>
            </section>
          ))
        ) : (
          <p className={s.empty}>{total ? 'There is nothing this far back.' : 'Nothing here yet. What is filed and decided in this project shows here by date.'}</p>
        )}
      </div>
      {total ? (
        <nav className={s.pager} aria-label="Pages of the timeline">
          {items.length ? <span>{items.length === total ? `Showing all ${total}` : `Showing ${offset + 1}–${offset + items.length} of ${total}`}</span> : null}
          {offset > 0 ? <a href={projectHref(projectId, 'timeline', items.length ? Math.max(0, offset - PROJECT_LIST) : 0)}>{items.length ? 'Newer' : 'Newest'}</a> : null}
          {items.length && offset + items.length < total ? <a href={projectHref(projectId, 'timeline', offset + items.length)}>Older</a> : null}
        </nav>
      ) : null}
    </section>
  );
}
