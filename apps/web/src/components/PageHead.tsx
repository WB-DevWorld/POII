import type { ReactNode } from 'react';
import s from './PageHead.module.css';

/**
 * A page's head (ADR-0023 §3 and §6), after the prototype's project page: the title, one sentence saying what the page
 * is for, then its actions, the main one last. The actions sit at the right, level with the foot of the sentence, while
 * they fit beside it; otherwise they go under it, so nothing ever stands between the title and its sentence. No
 * container query, transform or filter here: a sheet inside a page is fixed to the screen.
 */
export function PageHead({ title, children, actions }: { title: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <header className={s.head}>
      <div className={s.words}>
        <h1>{title}</h1>
        <p className="lede" data-testid="page-purpose">
          {children}
        </p>
      </div>
      {actions ? <div className={s.actions}>{actions}</div> : null}
    </header>
  );
}
