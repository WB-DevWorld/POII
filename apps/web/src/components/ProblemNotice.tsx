import type { Problem } from '@/lib/api';
import { problemTitle, problemWords } from '@/lib/format';
import { TechnicalDetails } from './TechnicalDetails';
import s from './ProblemNotice.module.css';

/**
 * A failure in plain words (ADR-0014 §3, ADR-0023 §6): what went wrong, then what to do next, by the kind of failure
 * (something entered is missing or wrong; the person is not allowed; POII or a service failed). The API's stable code
 * stays in `data-code`, and with the API's own message and the request id under "Technical details", closed until
 * opened, so support, scripts and agents read exactly what they read before.
 *
 * `title`: which thing failed, in the page's own words ("The records could not be shown."). `focusable`: a form's own
 * problem, which takes focus when the form's button lost it (ActionForm).
 */
export function ProblemNotice({ problem, title, id, focusable }: { problem: Problem; title?: string; id?: string; focusable?: boolean }) {
  const words = problemWords(problem);
  return (
    <div
      className="notice danger"
      role="alert"
      data-testid="problem"
      data-code={problem.code}
      data-kind={words.kind}
      id={id}
      tabIndex={focusable ? -1 : undefined}
    >
      <strong>{title ?? problemTitle(problem)}</strong> <span data-testid="problem-what">{words.what}</span>
      {problem.issues?.length ? (
        <ul className="compact">
          {problem.issues.map((issue, i) => (
            <li key={i}>{issue}</li>
          ))}
        </ul>
      ) : null}
      {words.next ? (
        <p className={s.next} data-testid="problem-next">
          {words.next}
        </p>
      ) : null}
      {problem.link ? (
        <p className={s.next}>
          <a href={problem.link.href}>{problem.link.text}</a>
        </p>
      ) : null}
      <TechnicalDetails
        testId="problem-details"
        rows={[
          ['Code', problem.code],
          // The API's own message, when plain words stand in for it above.
          ['Message', words.explained ? problem.message : null],
          ['Request', problem.requestId],
        ]}
      />
    </div>
  );
}
