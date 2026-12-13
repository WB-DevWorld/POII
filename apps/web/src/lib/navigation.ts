// What the primary navigation lists, in plain words (ADR-0014), and which item is the current page.
// One list for every device (ADR-0015 §7): the stylesheet decides whether it shows as a bottom bar, an icon rail
// or a side menu. The order never changes with use (a stable menu; the Chameleon standard, "stable structure").
import type { Capability } from '@poii/contracts';
import type { IconName } from '@/components/Icon';

export type NavItem = {
  href: string;
  /** The full words; always the item's accessible name. */
  label: string;
  /** What fits under an icon on a phone or the rail. The full label stays the accessible name. */
  short: string;
  icon: IconName;
  /** Whether this item is the page being shown. */
  current: (pathname: string, search: URLSearchParams) => boolean;
  /** Shown in the phone's top bar instead of the bottom bar. */
  inPhoneHeader?: boolean;
  /**
   * What the person must be allowed to do for the page to be any use to them (`allowed` in GET /v1/me, ADR-0016 §4).
   * Without it, everyone who can read sees the item. The API refuses what a role may not do whatever the menu shows.
   */
  needs?: Capability;
};

const section = (href: string) => (pathname: string) => pathname === href || pathname.startsWith(`${href}/`);
const waiting = (pathname: string, search: URLSearchParams) => pathname === '/records' && search.get('reviewState') === 'candidate';
// Current decisions is a filter of Records since /decisions folded into it (ADR-0023 §5).
const decided = (pathname: string, search: URLSearchParams) =>
  pathname === '/decisions' || (pathname === '/records' && search.get('current') === 'true' && search.get('kind') === 'decision');

/**
 * The ways in, always in view: Read (Start), Browse (Files and folders), what waits, the picture, Ask POII (ADR-0020 §9,
 * also in the phone's bottom bar; default, owner to confirm) and Search. Start leads to /start, never to /: "/" is the person's own opening screen, which may be
 * Files and folders (app/page.tsx), and Start must stay one step away whatever that setting is. The brand mark in the
 * header leads to "/", the opening screen. Sources, the plain list of everything, moved under More when Files and
 * folders arrived, as the sketches draw it: browsing them is now Files and folders.
 */
export const primaryNav: NavItem[] = [
  { href: '/start', label: 'Start', short: 'Start', icon: 'start', current: pathname => pathname === '/' || pathname === '/start' },
  { href: '/files', label: 'Files and folders', short: 'Files', icon: 'files', current: section('/files') },
  { href: '/records?reviewState=candidate', label: 'Waiting for review', short: 'Waiting', icon: 'review', current: waiting },
  // What is decided now, what is open, what waits and what changed (ADR-0015 §3); the page lands with the Start screen.
  { href: '/picture', label: 'The current picture', short: 'Picture', icon: 'picture', current: section('/picture') },
  // Ask POII (ADR-0020 §9): asking needs `propose`; asking with AI also `ai_execute`, which the page itself decides.
  { href: '/ask', label: 'Ask POII', short: 'Ask', icon: 'chat', current: section('/ask'), needs: 'propose' },
  { href: '/search', label: 'Search', short: 'Search', icon: 'search', current: section('/search'), inPhoneHeader: true },
];

/** Lists and setup pages: under "More" on a phone and the rail, lower in the side menu. */
export const moreNav: NavItem[] = [
  // The flat list folded into All files and folders (ADR-0023 §5); the item leads to its active sources there until
  // the menu of step 2 gives it its new place.
  { href: '/files?archived=active', label: 'Sources', short: 'Sources', icon: 'sources', current: section('/sources') },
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
 * viewer gets no Import, and only the owner gets Backup, Tokens, People, Shared links and Assistants. When POII could not say what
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

/** The cookie that remembers a collapsed side menu. It holds a layout choice only, nothing about the person. */
export const MENU_COOKIE = 'poii_menu';
export const MENU_COLLAPSED = 'collapsed';
export const MENU_EXPANDED = 'expanded';
