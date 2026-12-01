// Primary navigation. A server component: it reads two cookies and hands the rest to the client part.
// - The session cookie (local-signin): "Account" and "Sign out" show only when the browser carries one. With
//   local-owner there is no cookie and nothing changes.
// - The menu cookie: whether the person collapsed the side menu to icons (ADR-0015 §7). Read here, so the page
//   arrives already laid out the way they left it and nothing moves after it loads.
import { cookies } from 'next/headers';
import { signOutAction } from '@/app/signin/actions';
import { MENU_COLLAPSED, MENU_COOKIE } from '@/lib/navigation';
import { SESSION_COOKIE } from '@/lib/session';
import { AppNav } from './AppNav';
import { Icon } from './Icon';

export async function Nav() {
  const store = await cookies();
  const signedIn = store.has(SESSION_COOKIE);
  const collapsed = store.get(MENU_COOKIE)?.value === MENU_COLLAPSED;
  return (
    <AppNav
      signedIn={signedIn}
      initiallyCollapsed={collapsed}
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
