import type { ReactNode } from 'react';
import s from './TechnicalDetails.module.css';

export type TechnicalRow = [name: string, value: ReactNode];

/**
 * "Technical details" (ADR-0014 §1, ADR-0023 §6): the ids, hashes and codes of what is shown. They never sit in a row's
 * or a page's reading flow, and are always one step away: a native disclosure, so it opens without JavaScript.
 * `rows` are a name and its value; a row without a value is left out, and with nothing to show nothing is rendered.
 * `children` come after the rows, for a table of several items.
 */
export function TechnicalDetails({ rows = [], children, testId = 'technical-details' }: { rows?: TechnicalRow[]; children?: ReactNode; testId?: string }) {
  const shown = rows.filter(([, value]) => value !== null && value !== undefined && value !== '' && value !== false);
  if (!shown.length && !children) return null;
  return (
    <details className={s.technical} data-testid={testId}>
      <summary className={`fold ${s.summary}`}>Technical details</summary>
      {shown.length ? (
        <dl className={s.pairs}>
          {shown.map(([name, value]) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {children}
    </details>
  );
}
