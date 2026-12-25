'use client';

// The one menu for every device class (ADR-0023 §2 and §4). The markup is the same everywhere; globals.css lays it out:
// - phone (under 700 px): a menu button in the top bar opens the menu as a drawer, headed by the mark;
// - tablet (700 to 1099 px): an icon rail under the mark, with New chat, search and the ways in, whose button opens
//   the same drawer;
// - desktop (1100 px and wider): a side menu headed by the mark, with every item listed.
// At its foot, AI spending today, the person (one row with their initials and name that folds open the lists and
// setup pages and Sign out: a <details>, open on a page it holds), and the theme switch, always in sight.
// The menu is one native popover: the button opens it and "Close the menu", Escape or a tap beside it close it, all
// without script, and the stylesheet shows the same element as the rail or the side menu. While it is open as a drawer
// the page behind takes no focus and no clicks (the stylesheet's `interactivity: inert`). Nothing here needs hover or
// a swipe. Script only adds: the button's state for assistive technology (aria-expanded), the same "page behind is
// inert" in a browser that lacks the style, and Ctrl K, which moves to "Search or jump to".
import type { Capability } from '@poii/contracts';
import { usePathname, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  accountNav, connectorNav, MENU_ID, MENU_SEARCH_ID, menuButtonName, menuLine, menuWords, moreNav, newChatNav, offered, peopleNav, primaryNav, searchNav, settingsNav,
  sharingNav, showsMenu, spendingTodayNav, underPerson, waitingFigure, waitingNav, waitingWords, type MenuLink, type NavItem,
} from '@/lib/navigation';
import { BrandMark, Icon, type IconName } from './Icon';

const NAV_TEST_IDS = new Map<NavItem, string>([
  [settingsNav, 'nav-settings'], [accountNav, 'nav-account'], [peopleNav, 'nav-people'], [sharingNav, 'nav-sharing'], [connectorNav, 'nav-connector'],
]);
/** Every project: the tree of projects at the top of Files and folders (its id there). */
const ALL_PROJECTS: MenuLink = { href: '/files#projects', label: menuWords.allProjects };
const WAITING_COUNT_ID = 'menu-waiting-count';
const SEARCH_HINT_ID = 'menu-search-hint';
const PERSON_ID = 'menu-person';

/** The switch that turns the reading view's keys off (components/ReaderKeys.tsx): Ctrl K follows it (ADR-0023 §4). */
const SHORTCUTS_SETTING = 'poii-reader-keys';

function shortcutsOn(): boolean {
  try {
    return window.localStorage.getItem(SHORTCUTS_SETTING) !== 'off';
  } catch {
    return true;
  }
}

function NavLink({ item, current, testId, short = false, describedBy, icon }: { item: NavItem; current: boolean; testId?: string; short?: boolean; describedBy?: string; icon?: IconName }) {
  return (
    <a href={item.href} className="nav-item" aria-current={current ? 'page' : undefined} aria-describedby={describedBy} data-testid={testId}>
      <Icon name={icon ?? item.icon} />
      <span className="nav-label">{item.label}</span>
      {short ? <span className="nav-short" aria-hidden="true">{item.short}</span> : null}
    </a>
  );
}

/**
 * The name of a project or a recent item, kept to about one line of the menu as the New look draws it. A longer one
 * ends at a word with "…": the rest is still in the link's text, so its name is whole for assistive technology, and
 * the title shows it. The cut is by characters, never by the width of the box, so a name in view stays whole when the
 * reader spaces the text out (WCAG 1.4.12): it wraps.
 */
function LineName({ name }: { name: string }) {
  const [shown, rest] = menuLine(name);
  if (!rest) return <span className="nav-label">{name}</span>;
  return (
    <span className="nav-label nav-cut" title={name}>
      {shown}
      <span className="visually-hidden">{rest}</span>
    </span>
  );
}

/**
 * A list of plain links: the projects (each after a small square in one of four colours, as the New look draws them,
 * only to tell them apart at a glance; the name says which project it is) and what the person opened last.
 */
function PlainLinks({ links, labelledBy, testId, last, dots = false }: { links: MenuLink[]; labelledBy: string; testId: string; last?: MenuLink; dots?: boolean }) {
  return (
    <ul className={`nav-list nav-sub${dots ? ' nav-dotted' : ''}`} aria-labelledby={labelledBy} data-testid={testId}>
      {links.map((link, index) => (
        <li key={link.href}>
          <a href={link.href} className="nav-item">
            {dots ? <span className={`nav-dot nav-dot-${index % 4}`} aria-hidden="true" /> : null}
            <LineName name={link.label} />
          </a>
        </li>
      ))}
      {last ? (
        <li key={last.href}>
          <a href={last.href} className="nav-item nav-all">
            <Icon name="right" />
            <span className="nav-label">{last.label}</span>
          </a>
        </li>
      ) : null}
    </ul>
  );
}

/** Initials for the person's round badge at the foot of the menu: "Sam Lee" gives "SL". */
function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = (words.length > 1 ? [words[0], words[words.length - 1]] : words).map(word => (word ? [...word][0] : '') ?? '');
  return letters.join('').toLocaleUpperCase();
}

export function AppNav({
  signedIn,
  allowed,
  person,
  waiting,
  projects,
  recent,
  spentToday,
  signOut,
  foot,
  status,
}: {
  signedIn: boolean;
  /** What this person may do (GET /v1/me): the menu offers only the pages their role can use. */
  allowed: readonly Capability[];
  /** The person's name, over the lists and setup pages at the foot; null when POII has none to show. */
  person: string | null;
  /** Records awaiting review, up to the most the API counts; null when not known. */
  waiting: number | null;
  projects: MenuLink[];
  recent: MenuLink[];
  /** What AI cost today, as words ("USD 0.03 of 2.00") with the figures for its track; null when not offered or not known. */
  spentToday: { figure: string; spent: number; cap: number | null } | null;
  signOut: ReactNode;
  /**
   * What sits at the very foot, after the person's fold: the theme switch (ADR-0023 §3). Outside the fold, so it is in
   * sight whether the fold is open or not, and stays so after a choice, which loads the page again without script.
   */
  foot?: ReactNode;
  /** Whether AI is on, said in words beside what AI cost today (the honest status, ADR-0023 "Chameleon"). */
  status?: ReactNode;
}) {
  const pathname = usePathname() ?? '/';
  const search = useSearchParams() ?? new URLSearchParams();
  const menu = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  /** The words for the shortcut once it works here ("Ctrl K"); null without script or with the shortcuts switched off. */
  const [shortcut, setShortcut] = useState<string | null>(null);
  const shown = showsMenu(pathname);

  useEffect(() => {
    const drawer = menu.current;
    const button = opener.current;
    if (!shown || !drawer || !button) return;
    // Said only where a keyboard is likely (a fine pointer that can hover): on a touch phone or tablet it means nothing.
    const keyboard = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
    setShortcut(shortcutsOn() && keyboard ? (/Mac|iPhone|iPad/.test(navigator.platform) ? 'Cmd K' : 'Ctrl K') : null);
    // Where the stylesheet cannot make the page behind the drawer inert, the attribute does: before the drawer shows,
    // and off again before it hides, so focus can go back to the button.
    const styled = typeof CSS !== 'undefined' && CSS.supports('interactivity', 'inert');
    const onBeforeToggle = (event: Event) => {
      const open = (event as ToggleEvent).newState === 'open';
      button.setAttribute('aria-expanded', String(open));
      if (styled) return;
      for (const el of document.querySelectorAll<HTMLElement>('.skip-link, .app-shell > :not(.app-nav), .menu-open')) el.inert = open;
    };
    const onShortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey) return;
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'k' || !shortcutsOn()) return;
      const field = document.getElementById(MENU_SEARCH_ID);
      if (!field) return;
      event.preventDefault();
      // On a phone and a tablet the field is in the closed drawer: open it first.
      if (!field.checkVisibility()) drawer.showPopover();
      field.focus();
    };
    button.setAttribute('aria-expanded', String(drawer.matches(':popover-open')));
    drawer.addEventListener('beforetoggle', onBeforeToggle);
    document.addEventListener('keydown', onShortcut);
    return () => {
      drawer.removeEventListener('beforetoggle', onBeforeToggle);
      document.removeEventListener('keydown', onShortcut);
    };
  }, [shown]);

  if (!shown) return null;

  const isCurrent = (item: NavItem) => item.current(pathname, new URLSearchParams(search.toString()));
  const more = [settingsNav, ...moreNav, peopleNav, sharingNav, connectorNav].filter(item => offered(item, allowed)).concat(signedIn ? [accountNav] : []);
  const figure = waitingFigure(waiting);

  return (
    <nav aria-label="Primary" className="app-nav" data-testid="primary-nav">
      <div className="nav-scroll">
        <div ref={menu} id={MENU_ID} popover="auto" className="menu" data-testid="menu">
          <div className="menu-head">
            <a href="/" className="menu-brand" data-testid="menu-brand" aria-label="POII home">
              <BrandMark />
              <span className="menu-wordmark">POII</span>
            </a>
            <p className="menu-title visually-hidden">{menuWords.title}</p>
            <button type="button" className="menu-close" popoverTarget={MENU_ID} popoverTargetAction="hide" autoFocus data-testid="menu-close">
              <Icon name="close" />
              <span className="visually-hidden">{menuWords.close}</span>
            </button>
          </div>
          {offered(newChatNav, allowed) ? (
            <div className="menu-new">
              <NavLink item={newChatNav} current={isCurrent(newChatNav)} short icon="plus" />
            </div>
          ) : null}
          <form method="get" action={searchNav.href} role="search" aria-label={searchNav.label} className="menu-search" data-testid="menu-search">
            <button type="submit" className="menu-search-go">
              <Icon name="search" />
              <span className="visually-hidden">{menuWords.searchGo}</span>
              {/* Shown on the rail only: the magnifier alone in its square, with this word under it (no item is an icon alone).
                  In the side menu and the drawer, Enter in the field sends the form. */}
              <span className="nav-short" aria-hidden="true">{menuWords.searchGo}</span>
            </button>
            <label htmlFor={MENU_SEARCH_ID} className="visually-hidden">{searchNav.label}</label>
            <input
              id={MENU_SEARCH_ID} name="q" type="search" placeholder={searchNav.label} maxLength={500} autoComplete="off" enterKeyHint="search"
              aria-describedby={shortcut ? SEARCH_HINT_ID : undefined}
            />
            {/* The shortcut as a key inside the field's own padding, which keeps room for it from the start: it appears once
                script runs and moves nothing. */}
            {shortcut ? (
              <p id={SEARCH_HINT_ID} className="menu-hint" data-testid="menu-search-hint">
                <kbd>{shortcut}</kbd>
                <span className="visually-hidden"> {menuWords.shortcutHint}</span>
              </p>
            ) : null}
          </form>
          <ul className="nav-list nav-primary">
            {primaryNav.map(item => {
              const counted = item === waitingNav && figure;
              return (
                <li key={item.href} className={counted ? 'nav-counted' : undefined}>
                  <NavLink item={item} current={isCurrent(item)} short describedBy={counted ? WAITING_COUNT_ID : undefined} />
                  {counted ? (
                    <span id={WAITING_COUNT_ID} className="menu-count" data-testid="menu-waiting-count">
                      <span aria-hidden="true">{figure}</span>
                      <span className="visually-hidden">{waitingWords(waiting)}</span>
                    </span>
                  ) : null}
                </li>
              );
            })}
          </ul>
          <div className="menu-group">
            <p id="menu-projects" className="nav-group-title">{menuWords.projects}</p>
            <PlainLinks links={projects} labelledBy="menu-projects" testId="menu-projects" last={ALL_PROJECTS} dots />
          </div>
          {recent.length ? (
            <div className="menu-group">
              <p id="menu-recent" className="nav-group-title">{menuWords.recent}</p>
              <PlainLinks links={recent} labelledBy="menu-recent" testId="menu-recent" />
            </div>
          ) : null}
          <div className="menu-foot">
            {offered(spendingTodayNav, allowed) ? (
              <a href={spendingTodayNav.href} className="menu-spending" data-testid="menu-spending">
                <span className="menu-spending-line">
                  <span className="nav-label">{spendingTodayNav.label}</span>
                  {spentToday ? <span className="menu-figure">{spentToday.figure}</span> : null}
                </span>
                {/* Today's share of the day's limit, for the eye: the figure above says it in words. */}
                {spentToday?.cap ? (
                  <meter className="menu-track" min={0} max={spentToday.cap} value={Math.min(spentToday.spent, spentToday.cap)} aria-hidden="true" />
                ) : null}
              </a>
            ) : null}
            {status}
            {/* The person: one row with their initials and name that folds open their lists and setup pages and Sign out
                (a <details>, so it works without script; open on a page it holds). The round badge with the initials is
                drawn by the stylesheet from data-initials, so the name reads once. */}
            <details className="menu-person-fold" open={more.some(isCurrent)} data-testid="menu-person">
              <summary className="nav-item menu-person" data-initials={person ? initials(person) : undefined}>
                <span className="nav-label menu-person-words">
                  <span id={PERSON_ID}>{person ?? menuWords.noName}</span>
                  {/* What the row holds, as the New look says it; only the parts this person has. */}
                  <span className="menu-person-hint">{underPerson(more)}</span>
                </span>
              </summary>
              <ul className="nav-list nav-secondary" aria-labelledby={PERSON_ID}>
                {more.map(item => (
                  <li key={item.href}>
                    <NavLink item={item} current={isCurrent(item)} testId={NAV_TEST_IDS.get(item)} />
                  </li>
                ))}
              </ul>
              {signOut}
            </details>
            {foot}
          </div>
        </div>
        {/* After the menu, so that on the rail it comes after the ways in, where the stylesheet draws it, in the same order
            for the eye and for Tab (WCAG 2.4.3). On a phone it is the top bar's only part of the menu. */}
        <button ref={opener} type="button" className="nav-item menu-open" popoverTarget={MENU_ID} data-testid="menu-open" data-initials={person ? initials(person) : undefined}>
          <Icon name="menu" />
          <span className="nav-label">{menuButtonName(waiting)}</span>
          <span className="nav-short" aria-hidden="true">{menuWords.title}</span>
          {figure ? <span className="menu-count" aria-hidden="true">{figure}</span> : null}
        </button>
      </div>
    </nav>
  );
}
