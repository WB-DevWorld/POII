import type { ReactNode } from 'react';
import s from './MoreWords.module.css';

/** An explanation a page keeps but does not open with (ADR-0023 §6): a native disclosure, so it opens without JavaScript. */
export function MoreWords({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className={s.more}>
      <summary className={`fold ${s.summary}`}>{title}</summary>
      <div className={s.body}>{children}</div>
    </details>
  );
}
