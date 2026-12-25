import type { ProjectActivityDay } from '@poii/contracts';
import { activityChart, chartDay, dayWords } from '@/lib/project-page';
import s from './project.module.css';

// "Five weeks of this project" (the approved drawing of the project page): a bar a day for the chats and files that
// reached POII, and a ring on a day with a decision. The whole chart is one picture with its sentence; every day it
// draws is also in words in the fold under it, so nothing rests on a colour (ADR-0023 §3). The bars' heights are
// attributes, not styles: the Content-Security-Policy allows no style="" (ADR-0015 §8). It works without JavaScript.

export function ProjectActivity({ activity }: { activity: ProjectActivityDay[] }) {
  const chart = activityChart(activity);
  return (
    <section className={`card ${s.card} ${s.activity}`} aria-labelledby="five-weeks" data-testid="project-activity">
      <div className={s.cardHead}>
        <h2 id="five-weeks">Five weeks of this project</h2>
        {chart ? (
          <ul className={s.key} aria-hidden="true">
            <li><i className={s.chatsBar} />Chats</li>
            <li><i className={s.filesBar} />Files</li>
            <li><i className={s.ring} />Decisions</li>
          </ul>
        ) : null}
      </div>
      {chart ? (
        <>
          <div
            role="img"
            aria-label={`Activity by day from ${chartDay(chart.days[0]!.day)} to ${chartDay(chart.days.at(-1)!.day)}. The busiest day is ${chartDay(chart.busiest.day)}, with ${dayWords(chart.busiest)}.`}
          >
            <div className={s.strip}>
              {chart.days.map(d => (
                <span key={d.day} className={s.day} data-day={d.day}>
                  {d.decisions ? <i className={s.ring} /> : null}
                  {d.filesPx ? <svg aria-hidden="true" className={s.filesBar} width="10" height={d.filesPx} /> : null}
                  {d.chatsPx ? <svg aria-hidden="true" className={s.chatsBar} width="10" height={d.chatsPx} /> : null}
                  {d.filesPx || d.chatsPx ? null : <i className={s.noBar} />}
                </span>
              ))}
            </div>
            <div className={s.weeks}>
              {chart.weeks.map(day => <span key={day}>{chartDay(day)}</span>)}
            </div>
          </div>
          <p className={s.activityWords}>
            A bar is what reached POII that day; a ring marks a day with a decision. The busiest day is {chartDay(chart.busiest.day)},
            with {dayWords(chart.busiest)}.
          </p>
          <details data-testid="project-activity-days">
            <summary className="fold">Each day in words</summary>
            <ul className={s.dayList}>
              {chart.filled.map(d => (
                <li key={d.day}><span className={s.dayName}>{chartDay(d.day)}</span> {dayWords(d)}</li>
              ))}
            </ul>
          </details>
        </>
      ) : (
        <p className={s.empty}>Nothing came in and nothing was decided here in the last five weeks.</p>
      )}
    </section>
  );
}
