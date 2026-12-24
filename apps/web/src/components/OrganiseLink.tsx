import type { OrganiseRunFrom } from '@poii/contracts';
import { fromParam, organiseHref } from '@/app/ai/organise/logic';
import s from './OrganiseLink.module.css';

// "Suggest labels and folders" (ADR-0021 §2, §10), dashed like "Find decisions with AI": dashed as every AI suggestion
// is, since all it can lead to is suggestions, and said in words. It is a plain link to the organising page and never
// sends anything: that page shows what would be sent and what it may cost, and nothing goes until a person approves
// it there. Every suggestion then waits for a person to confirm or reject it. A server component; no script.
//
// One source opens the page for that source (asking every time when `askEveryTime`, as each item of the review walk
// does); a list (a folder, a project, "Not in a folder yet", an import batch) opens it for one run over that list.
// The page that shows it decides who sees it: the one-source link for those who may propose (as "Find decisions with
// AI"), a list for those who may spend on AI (`ai_execute`), who alone start a run; both only while AI is on.

export type OrganiseTo = { source: string; askEveryTime?: boolean } | { from: OrganiseRunFrom };

type Props = {
  /** One source, or a list the organising page asks the API to fix when the run starts. */
  to: OrganiseTo;
  /** The words: "Suggest labels and folders", or "… for these N sources" for a list. */
  children: string;
  /** The hint after the link; off where the place has no room for it. */
  hint?: boolean;
  /** On its own line across a wrapping row of buttons (the review bar). */
  across?: boolean;
  testId?: string;
};

/** Where the link leads: the organising page with its scope. */
export function organiseLinkHref(to: OrganiseTo): string {
  if ('from' in to) return organiseHref({ from: fromParam(to.from) });
  return organiseHref({ source: to.source, mode: to.askEveryTime ? 'every_request' : undefined });
}

export function OrganiseLink({ to, children, hint = true, across = false, testId }: Props) {
  return (
    <p className={across ? `${s.organise} ${s.across}` : s.organise}>
      <a href={organiseLinkHref(to)} data-testid={testId} data-scope={'from' in to ? fromParam(to.from) : `source:${to.source}`}>
        {children}
      </a>
      {hint ? <span className={s.hint}> Shows what would be sent and its cost first; every suggestion waits for a person to confirm it.</span> : null}
    </p>
  );
}

/** "Suggest labels and folders for these 12 sources" (N always said): a folder, a project, "Not in a folder yet". */
export const forTheseSources = (n: number): string => `Suggest labels and folders for ${n === 1 ? 'this 1 source' : `these ${n} sources`}`;
