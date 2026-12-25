import type { ReactNode } from 'react';
import s from './FilePick.module.css';

/**
 * The place to choose or drop a file (ADR-0023 §3): a dashed box that is the browser's own file field. The field is the
 * box itself, so a file dropped anywhere on it is taken by the browser itself: no script, no name of its own, and the
 * field's label, keys and focus ring are the ones it always had. `words`: what can be dropped, for a mouse only (a
 * phone has nothing to drop).
 */
export function FilePick({ words, children }: { words: string; children: ReactNode }) {
  return (
    <div className={s.zone}>
      {children}
      <p className={s.words}>{words}</p>
    </div>
  );
}
