// What the one menu lists, in plain words (ADR-0014), and which item is the current page.
// One menu for every device (ADR-0023 §2 and §4): the stylesheet decides whether it shows as a drawer opened from the
// menu button (a phone), an icon rail whose button opens the same drawer (a tablet) or a side menu (a desktop). Its
// order: New chat; "Search or jump to"; Home; Waiting for review, with its count; The current picture; All files and
// folders; Projects; Recent; then AI spending today and the person, with the lists and setup pages under the person.
// The order never changes with use (a stable menu; the Chameleon standard, "stable structure").
import type { Capability } from '@poii/contracts';
import type { IconName } from '@/components/Icon';

export type NavItem = {
  href: string;
  /** The full words; always the item's accessible name. */
  label: string;
  /** What fits under an icon on the rail. The full label stays the accessible name. */
  short: string;
  icon: IconName;
  /** Whether this item is the page being shown. */
  current: (pathname: string, search: URLSearchParams) => boolean;
  /**
   * What the person must be allowed to do for the page to be any use to them (`allowed` in GET /v1/me, ADR-0016 §4).
   * Without it, everyone who can read sees the item. The API refuses what a role may not do whatever the menu shows.
   */
  needs?: Capability;
};

/**
 * The menu's own words that are not the label of a page (ADR-0014): every word the menu shows is in this file, so
 * a change of wording is one edit here (and one in test/tokens.test.ts, which states the decided words).
 */
export const menuWords = {
  /** The heading of the open drawer, and the word under the menu button's icon on the rail. */
  title: 'Menu',
  /** The menu button's name; the count follows in words (menuButtonName). */
  open: 'Open the menu',
  close: 'Close the menu',
  /** The button that sends "Search or jump to". */
  searchGo: 'Search',
  /** After the shortcut's name ("Ctrl K moves here"), under the search field. */
  shortcutHint: 'moves here',
  projects: 'Projects',
  allProjects: 'All projects',
  recent: 'Recent',
  /** Over the lists and setup pages at the foot when POII has no name to show. */
  noName: 'You',
} as const;

/**
 * Where the three device classes begin, in px at the usual 16 px text size (ADR-0023 §2; "Open points" 10, so the
 * owner may still change them): a phone below `tablet`, a tablet from there, a desktop from `desktop`. The
 * stylesheet's media queries cannot read a constant: globals.css carries the same two widths in em (px / 16) in
 * sections 4 and 8, and test/tokens.test.ts fails when the two disagree. A change is this line and those numbers.
 */
export const DEVICE_WIDTHS = { tablet: 700, desktop: 1100 } as const;

const section = (href: string) => (pathname: string) => pathname === href || pathname.startsWith(`${href}/`);
const waiting = (pathname: string, search: URLSearchParams) => pathname === '/records' && search.get('reviewState') === 'candidate';
// Current decisions is a filter of Records since /decisions folded into it (ADR-0023 §5).
const decided = (pathname: string, search: URLSearchParams) =>
  pathname === '/decisions' || (pathname === '/records' && search.get('current') === 'true' && search.get('kind') === 'decision');

/**
 * New chat, the menu's first line (ADR-0023 §4; the owner's wording of 2026-12-06 for what the menu called "Ask POII").
 * It opens /ask, where a chat starts; the page keeps its name. Asking needs `propose`; asking with AI also
 * `ai_execute`, which the page itself decides (ADR-0020 §9).
 */
export const newChatNav: NavItem = { href: '/ask', label: 'New chat', short: 'New chat', icon: 'plus', current: section('/ask'), needs: 'propose' };

/**
 * "Search or jump to" (the owner's wording for what the menu called "Search"): in the menu a plain form that loads the
 * search page, so it works without JavaScript; a link with the same words stands in the top bar of a phone and a
 * tablet, where the field is inside the closed drawer. Ctrl K moves to the field (an addition, components/AppNav.tsx).
 */
export const searchNav: NavItem = { href: '/search', label: 'Search or jump to', short: 'Search', icon: 'search', current: section('/search') };

/**
 * The ways in, shown on the tablet's rail too. Home leads to /home, never to /: "/" is the person's own opening
 * screen, which may be Files and folders (app/page.tsx), and Home must stay one step away whatever that setting is.
 * The brand mark in the header leads to "/", the opening screen. /start, the old address, leads to /home (a
 * temporary redirect) and still marks Home as the current page.
 */
/** Waiting for review: the menu item that carries the count of what waits. */
export const waitingNav: NavItem = { href: '/records?reviewState=candidate', label: 'Waiting for review', short: 'Waiting', icon: 'review', current: waiting };

export const primaryNav: NavItem[] = [
  { href: '/home', label: 'Home', short: 'Home', icon: 'start', current: pathname => pathname === '/' || pathname === '/home' || pathname === '/start' },
  waitingNav,
  // What is decided now, what is open, what waits and what changed (ADR-0015 §3).
  { href: '/picture', label: 'The current picture', short: 'Picture', icon: 'picture', current: section('/picture') },
  { href: '/files', label: 'All files and folders', short: 'Files', icon: 'files', current: pathname => section('/files')(pathname) || section('/sources')(pathname) },
];

/**
 * The menu's own line for what AI cost today (ADR-0023 §4), with the figure beside it. It leads to the AI spending
 * page, which keeps its name and its own item under the person. Only for whoever may spend (`ai_execute`, ADR-0022).
 * It is never marked as the page shown: that mark is on "AI spending" below, so one page has one current item.
 */
export const spendingTodayNav: NavItem = { href: '/settings/ai', label: 'AI spending today', short: 'Spending', icon: 'spending', current: () => false, needs: 'ai_execute' };

/**
 * Lists and setup pages: under the person at the foot of the menu, with the labels they always had (ADR-0023 "Open
 * points" 2). Sources and Current decisions stay here until their pages fold (ADR-0023 §5).
 */
export const moreNav: NavItem[] = [
  // The flat list folded into All files and folders (ADR-0023 §5); the item leads to its active sources there. It is
  // never marked as the page shown: a file being read is part of All files and folders, which carries that mark, so
  // reading one does not fold this list open.
  { href: '/files?archived=active', label: 'Sources', short: 'Sources', icon: 'sources', current: () => false },
  { href: '/records?kind=decision&current=true', label: 'Current decisions', short: 'Decisions', icon: 'decisions', current: decided },
  {
    href: '/records',
    label: 'All records',
    short: 'Records',
    icon: 'records',
    current: (pathname, search) => section('/records')(pathname) && !waiting(pathname, search) && !decided(pathname, search),
  },
  // Labels and rules (ADR-0015 §6): topics, tags and mentions, and the rules that file and label new sources.
  { href: '/labels', label: 'Topics and tags', short: 'Topics', icon: 'labels', current: section('/labels') },
  { href: '/rules', label: 'Rules', short: 'Rules', icon: 'rules', current: section('/rules') },
  // Importing adds sources: an approver may, a viewer may not.
  { href: '/imports', label: 'Import', short: 'Import', icon: 'import', current: section('/imports'), needs: 'propose' },
  { href: '/export', label: 'Export', short: 'Export', icon: 'export', current: section('/export') },
  // The owner's alone: making and restoring backups, and the tokens AI tools use.
  { href: '/backup', label: 'Backup', short: 'Backup', icon: 'backup', current: section('/backup'), needs: 'backup' },
  { href: '/tokens', label: 'Tokens', short: 'Tokens', icon: 'tokens', current: section('/tokens'), needs: 'manage_tokens' },
  // AI spending (ADR-0015 §11): the limits and what was spent. Offered to whoever may spend (`ai_execute`, ADR-0022): the
  // owner, and an approver the owner allows AI, who finds their own daily limits there. Anyone who can read may still
  // open the page and read the figures.
  { href: '/settings/ai', label: 'AI spending', short: 'Spending', icon: 'spending', current: section('/settings/ai'), needs: 'ai_execute' },
  { href: '/glossary', label: 'Glossary', short: 'Glossary', icon: 'glossary', current: section('/glossary') },
];

/**
 * Settings (owner decision 18, 15 Dec 2026): one page that gathers AI spending, People, Assistants, Backup, Tokens and
 * the theme, first under the person as the prototype draws it. Everyone gets it (the theme is everyone's); the page
 * lists only the pages the person's role can use. Each of those pages keeps its address and its own item, with a
 * crumb back here; Account stays apart, for the person's own sign-in.
 */
export const settingsNav: NavItem = { href: '/settings', label: 'Settings', short: 'Settings', icon: 'settings', current: pathname => pathname === '/settings' };

/** People (ADR-0016): shown only to someone who may invite and remove people (`manage_people`, the owner). */
export const peopleNav: NavItem = {
  href: '/settings/people',
  label: 'People',
  short: 'People',
  icon: 'people',
  current: section('/settings/people'),
  needs: 'manage_people',
};

/** Shared links (ADR-0016 slice 2): what is shared by link, and turning links off. Only who may share (the owner). */
export const sharingNav: NavItem = {
  href: '/sharing',
  label: 'Shared links',
  short: 'Shared',
  icon: 'share',
  current: section('/sharing'),
  needs: 'share',
};

/**
 * Assistants (ADR-0015 §13): registering the assistants that reach POII through the connector, and their connections.
 * Only who may manage them (`manage_connectors`, the owner), which /v1/me offers only while the connector is on: while it
 * is off the menu leaves the page out, and the page itself says the connector is off.
 */
export const connectorNav: NavItem = {
  href: '/settings/connector',
  label: 'Assistants',
  short: 'Assistants',
  icon: 'connector',
  current: section('/settings/connector'),
  needs: 'manage_connectors',
};

/**
 * Whether the menu offers `item` to someone allowed `allowed`. A role sees only pages it can use (ADR-0016 §4): a
 * viewer gets no New chat and no Import, and only the owner gets Backup, Tokens, People, Shared links and Assistants. When POII could not say what
 * the person may do (the API did not answer), `allowed` is empty and only the reading pages are offered: they fail
 * closed, as the API does.
 */
export function offered(item: NavItem, allowed: readonly Capability[]): boolean {
  return !item.needs || allowed.includes(item.needs);
}

export const accountNav: NavItem = {
  href: '/account',
  label: 'Account',
  short: 'Account',
  icon: 'account',
  current: section('/account'),
};

/**
 * Whether a page shows the app's menu. The sign-in pages do not: before signing in, every way in would lead straight
 * back to signing in (staging walk-through, 1 Dec 2026). Nor does an invitation (ADR-0016): the person opening it is
 * not a member yet. Nor does a shared page (ADR-0016 slice 2): its reader is a guest. The header with the POII mark
 * stays.
 */
export function showsMenu(pathname: string): boolean {
  if (pathname === '/offline') return false; // ADR-0015 §10: the device keeps a copy of it, so it names no one.
  return !(pathname === '/signin' || pathname.startsWith('/signin/') || pathname.startsWith('/invitations/') || pathname.startsWith('/s/'));
}

/**
 * Where "/" leads for a person's opening screen (ADR-0015 §5): Files and folders and Ask POII (ADR-0020 §9) are
 * redirects; Start is shown in place; anything unknown opens on Start too.
 */
export function openingRedirect(openingScreen: string | undefined): string | null {
  return openingScreen === 'files' ? '/files' : openingScreen === 'ask' ? '/ask' : null;
}

/** The id of the menu itself: the drawer the menu button opens, the rail and the side menu are this one element. */
export const MENU_ID = 'menu';
/** The id of the "Search or jump to" field, which Ctrl K moves to. */
export const MENU_SEARCH_ID = 'menu-search';

/** A line of the menu that leads somewhere and has no icon: a project, or a recent item. */
export type MenuLink = { href: string; label: string };

/** The most characters of a project's or a recent item's name the menu shows: about one line of the side menu. */
export const MENU_LINE = 30;

/**
 * A name for one line of the menu: what is shown, and the rest, null when all of it is. Cut after a whole word where
 * one ends in the second half of the line, otherwise inside the word. Counted in characters as a person sees them, so
 * no letter or emoji is split. The two parts together are always the whole name.
 */
export function menuLine(name: string): [shown: string, rest: string | null] {
  const letters = Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(name), part => part.segment);
  if (letters.length <= MENU_LINE) return [name, null];
  const line = letters.slice(0, MENU_LINE);
  // A word that ends exactly at the line's end stays whole.
  const space = letters[MENU_LINE] === ' ' ? MENU_LINE : line.lastIndexOf(' ');
  const shown = line.slice(0, space >= MENU_LINE / 2 ? space : MENU_LINE).join('');
  return [shown, name.slice(shown.length)];
}

/** What the person's row holds, said under their name: "Settings, people, backup" for the owner, less for a role with less. */
export function underPerson(items: readonly NavItem[]): string {
  const named = [settingsNav, peopleNav, moreNav.find(item => item.href === '/backup')].filter(item => item && items.includes(item));
  return named.map((item, index) => (index ? item!.label.toLocaleLowerCase('en') : item!.label)).join(', ');
}

/** How many projects and how many recent items the menu lists before "All projects" and "All files and folders". */
export const MENU_PROJECTS = 5;
export const MENU_RECENT = 5;

/**
 * The count as the menu shows it: "12". The API counts the review queue exactly, whatever the number (lib/menu), so
 * the figure is never rounded or capped. Nothing waiting, or not known: no figure at all.
 */
export function waitingFigure(count: number | null): string | null {
  if (!count || count < 0) return null;
  return String(count);
}

/**
 * The menu button's name, with the count in words (ADR-0023 §2: "Open the menu, 12 waiting for review", never a
 * number alone). Not known (the API did not answer): the button says only what it does.
 */
export function menuButtonName(count: number | null): string {
  if (count === null || count < 0) return menuWords.open;
  if (count === 0) return `${menuWords.open}, nothing waiting for review`;
  return `${menuWords.open}, ${count} waiting for review`;
}

/** What is said after the menu item "Waiting for review": "12 waiting". */
export function waitingWords(count: number | null): string | null {
  if (!count || count < 0) return null;
  return `${count} waiting`;
}

/**
 * Today's AI spending as the menu's foot shows it (ADR-0023 §4): "USD 0.03 of 2.00", what was spent today over every
 * provider against the day's limits added up, in whole cents; "USD 0.03" when there is no limit to name.
 */
export function spendingFigure(spentUsd: number, capUsd: number | null): string {
  const usd = (value: number) => value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (!Number.isFinite(spentUsd)) return '';
  return capUsd && capUsd > 0 && Number.isFinite(capUsd) ? `USD ${usd(spentUsd)} of ${usd(capUsd)}` : `USD ${usd(spentUsd)}`;
}

