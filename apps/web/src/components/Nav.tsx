// Primary navigation. A server component: it reads two cookies and hands the rest to the client part.
// - The session cookie (local-signin): "Account" and "Sign out" show only when the browser carries one. With
//   local-owner there is no cookie and nothing changes.
// - The menu cookie: whether the person collapsed the side menu to icons (ADR-0015 §7). Read here, so the page
//   arrives already laid out the way they left it and nothing moves after it loads.
// - What the person may do (ADR-0016, `allowed` in GET /v1/me): the menu offers only the pages their role can use.
import { cookies } from 'next/headers';
import { signOutAction } from '@/app/signin/actions';
import { currentMe } from '@/lib/me';
import { MENU_COLLAPSED, MENU_COOKIE } from '@/lib/navigation';
import { SESSION_COOKIE } from '@/lib/session';
import { AppNav } from './AppNav';
import { Icon } from './Icon';
import { ThemeSwitch } from './ThemeSwitch';

export async function Nav() {
  const [store, me] = await Promise.all([cookies(), currentMe()]);
  const signedIn = store.has(SESSION_COOKIE);
  const collapsed = store.get(MENU_COOKIE)?.value === MENU_COLLAPSED;
  return (
    <AppNav
      signedIn={signedIn}
      allowed={me?.allowed ?? []}
      initiallyCollapsed={collapsed}
      foot={<ThemeSwitch />}
      signOut={
        signedIn ? (
          <form action={signOutAction} className="bare">
            <button type="submit" className="nav-item" data-testid="sign-out">
              <Icon name="signout" />
              <span className="nav-label">Sign out</span>
              <span className="nav-short" aria-hidden="true">Sign out</span>
            </button>
          </form>
        ) : null
      }
    />
  );
}
