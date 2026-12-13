'use client';

// The one navigation for every device class (ADR-0015 §7). The markup is the same everywhere; globals.css lays it out:
// - phone (under 600 px): a bottom bar with five ways in and "More", which opens a bottom sheet;
// - 600 to 899 px: an icon rail, "More" opens a side sheet next to it;
// - 900 px and wider: a side menu with every item listed, which the person may collapse to the rail.
// "More" is a native popover: it opens and closes without script, closes on Escape or a tap outside, and the
// stylesheet shows its content as a plain list in the side menu. Nothing here needs hover.
import type { Capability } from '@poii/contracts';
import { usePathname, useSearchParams } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import {
  accountNav, connectorNav, MENU_COLLAPSED, MENU_COOKIE, MENU_EXPANDED, moreNav, offered, peopleNav, primaryNav, sharingNav, showsMenu, type NavItem,
} from '@/lib/navigation';
import { Icon } from './Icon';

const YEAR_SECONDS = 365 * 24 * 60 * 60;
const NAV_TEST_IDS = new Map<NavItem, string>([
  [accountNav, 'nav-account'], [peopleNav, 'nav-people'], [sharingNav, 'nav-sharing'], [connectorNav, 'nav-connector'],
]);

function NavLink({ item, current, testId }: { item: NavItem; current: boolean; testId?: string }) {
  return (
    <a href={item.href} className="nav-item" aria-current={current ? 'page' : undefined} data-testid={testId}>
      <Icon name={item.icon} />
      <span className="nav-label">{item.label}</span>
      <span className="nav-short" aria-hidden="true">{item.short}</span>
    </a>
  );
}

export function AppNav({
  signedIn,
  allowed,
  initiallyCollapsed,
  signOut,
  foot,
}: {
  signedIn: boolean;
  /** What this person may do (GET /v1/me): the menu offers only the pages their role can use. */
  allowed: readonly Capability[];
  initiallyCollapsed: boolean;
  signOut: ReactNode;
  /** What sits at the foot of the menu, after its last item: the theme switch (ADR-0023 §3). */
  foot?: ReactNode;
}) {
  const pathname = usePathname() ?? '/';
  const search = useSearchParams() ?? new URLSearchParams();
  const [collapsed, setCollapsed] = useState(initiallyCollapsed);
  const isCurrent = (item: NavItem) => item.current(pathname, new URLSearchParams(search.toString()));
  const primary = primaryNav.filter(item => offered(item, allowed));
  const more = [...moreNav, peopleNav, sharingNav, connectorNav].filter(item => offered(item, allowed)).concat(signedIn ? [accountNav] : []);
  const currentInMore = more.some(isCurrent);

  function toggle() {
    const next = !collapsed;
    setCollapsed(next);
    const secure = window.location.protocol === 'https:' ? '; secure' : '';
    document.cookie = `${MENU_COOKIE}=${next ? MENU_COLLAPSED : MENU_EXPANDED}; path=/; max-age=${YEAR_SECONDS}; samesite=lax${secure}`;
  }

  if (!showsMenu(pathname)) return null;

  return (
    <nav aria-label="Primary" className="app-nav" data-collapsed={collapsed ? '' : undefined} data-testid="primary-nav">
      <div className="nav-scroll">
        <button type="button" className="nav-item nav-toggle" aria-expanded={!collapsed} aria-controls="nav-lists" onClick={toggle}>
          <Icon name={collapsed ? 'expand' : 'collapse'} />
          <span className="nav-label">{collapsed ? 'Expand menu' : 'Collapse menu'}</span>
        </button>
        <div id="nav-lists" className="nav-lists">
          <ul className="nav-list nav-primary">
            {primary.map(item => (
              <li key={item.href} className={item.inPhoneHeader ? 'nav-not-phone' : undefined}>
                <NavLink item={item} current={isCurrent(item)} />
              </li>
            ))}
            <li className="nav-more-slot">
              <button type="button" className="nav-item" popoverTarget="nav-more" data-current={currentInMore ? '' : undefined} data-testid="nav-more">
                <Icon name="more" />
                <span className="nav-label">More</span>
                <span className="nav-short" aria-hidden="true">More</span>
              </button>
            </li>
          </ul>
          <div id="nav-more" popover="auto" className="nav-more">
            <div className="nav-more-head">
              <p id="nav-more-title" className="nav-group-title">More</p>
              <button type="button" className="nav-sheet-close" popoverTarget="nav-more" popoverTargetAction="hide">
                <Icon name="close" />
                <span className="visually-hidden">Close</span>
              </button>
            </div>
            <ul className="nav-list nav-secondary" aria-labelledby="nav-more-title">
              {more.map(item => (
                <li key={item.href}>
                  <NavLink item={item} current={isCurrent(item)} testId={NAV_TEST_IDS.get(item)} />
                </li>
              ))}
              {signOut ? <li>{signOut}</li> : null}
            </ul>
            {foot}
          </div>
        </div>
      </div>
    </nav>
  );
}
