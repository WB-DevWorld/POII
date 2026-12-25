// The one menu (ADR-0023 §2 and §4). A server component: it reads the session cookie, what the person may do, and the
// menu's own data, and hands them to the client part.
// - The session cookie (local-signin): "Account" and "Sign out" show only when the browser carries one. With
//   local-owner there is no cookie and nothing changes.
// - What the person may do (ADR-0016, `allowed` in GET /v1/me): the menu offers only the pages their role can use.
// - The count of what waits for review, the projects, what the person opened last and what AI cost today (lib/menu):
//   read with the page, so the menu arrives whole and works without JavaScript.
import { cookies } from 'next/headers';
import type { ReactNode } from 'react';
import { signOutAction } from '@/app/signin/actions';
import { greetingName } from '@/lib/greeting';
import { currentMe } from '@/lib/me';
import { menuData } from '@/lib/menu';
import { initials, underPerson } from '@/lib/menu-line';
import { menuButtonName, offered, spendingFigure, spendingTodayNav, waitingFigure, waitingWords } from '@/lib/navigation';
import { SESSION_COOKIE } from '@/lib/session';
import { AppNav } from './AppNav';
import { Icon } from './Icon';
import { ThemeSwitch } from './ThemeSwitch';

/** `status`: whether AI is on, in words, from the layout (which already asked the API), shown at the foot of the menu. */
export async function Nav({ status }: { status?: ReactNode } = {}) {
  const [store, me] = await Promise.all([cookies(), currentMe()]);
  const signedIn = store.has(SESSION_COOKIE);
  const allowed = me?.allowed ?? [];
  const withSpending = offered(spendingTodayNav, allowed);
  const data = await menuData(withSpending);
  const { spentTodayUsd: spent, capTodayUsd: cap } = data;
  // The line has no part that follows the page shown, so it is made here and the browser gets no code for it.
  const spending = withSpending ? (
    <a href={spendingTodayNav.href} className="menu-spending" data-testid="menu-spending">
      <span className="menu-spending-line">
        <span className="nav-label">{spendingTodayNav.label}</span>
        {spent === null ? null : <span className="menu-figure">{spendingFigure(spent, cap)}</span>}
      </span>
      {/* Today's share of the day's limit, for the eye: the figure above says it in words. */}
      {spent !== null && cap ? (
        <meter className="menu-track" min={0} max={cap} value={Math.min(spent, cap)} aria-hidden="true" />
      ) : null}
    </a>
  ) : null;
  const person = greetingName(me?.actor.displayName);
  return (
    <AppNav
      signedIn={signedIn}
      allowed={allowed}
      person={person}
      initials={person ? initials(person) : undefined}
      personHolds={underPerson(allowed)}
      waiting={{ figure: waitingFigure(data.waiting), words: waitingWords(data.waiting), button: menuButtonName(data.waiting) }}
      projects={data.projects}
      recent={data.recent}
      spending={spending}
      foot={<ThemeSwitch />}
      status={status}
      signOut={
        signedIn ? (
          <form action={signOutAction} className="bare">
            <button type="submit" className="nav-item" data-testid="sign-out">
              <Icon name="signout" />
              <span className="nav-label">Sign out</span>
            </button>
          </form>
        ) : null
      }
    />
  );
}
