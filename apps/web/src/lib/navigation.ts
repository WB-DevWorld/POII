// What the primary navigation lists, in plain words (ADR-0014), and which item is the current page.
// One list for every device (ADR-0015 §7): the stylesheet decides whether it shows as a bottom bar, an icon rail
// or a side menu. The order never changes with use (a stable menu; the Chameleon standard, "stable structure").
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
};

const section = (href: string) => (pathname: string) => pathname === href || pathname.startsWith(`${href}/`);
const waiting = (pathname: string, search: URLSearchParams) => pathname === '/records' && search.get('reviewState') === 'candidate';

/** The ways in, always in view (Files and folders and Ask POII join here when they exist). */
export const primaryNav: NavItem[] = [
  { href: '/', label: 'Start', short: 'Start', icon: 'start', current: pathname => pathname === '/' },
  { href: '/sources', label: 'Sources', short: 'Sources', icon: 'sources', current: section('/sources') },
  { href: '/records?reviewState=candidate', label: 'Waiting for review', short: 'Waiting', icon: 'review', current: waiting },
  // What is decided now, what is open, what waits and what changed (ADR-0015 §3); the page lands with the Start screen.
  { href: '/picture', label: 'The current picture', short: 'Picture', icon: 'picture', current: section('/picture') },
  { href: '/search', label: 'Search', short: 'Search', icon: 'search', current: section('/search'), inPhoneHeader: true },
];

/** Lists and setup pages: under "More" on a phone and the rail, lower in the side menu. */
export const moreNav: NavItem[] = [
  { href: '/decisions', label: 'Current decisions', short: 'Decisions', icon: 'decisions', current: section('/decisions') },
  {
    href: '/records',
    label: 'All records',
    short: 'Records',
    icon: 'records',
    current: (pathname, search) => section('/records')(pathname) && !waiting(pathname, search),
  },
  { href: '/imports', label: 'Import', short: 'Import', icon: 'import', current: section('/imports') },
  { href: '/export', label: 'Export', short: 'Export', icon: 'export', current: section('/export') },
  { href: '/backup', label: 'Backup', short: 'Backup', icon: 'backup', current: section('/backup') },
  { href: '/tokens', label: 'Tokens', short: 'Tokens', icon: 'tokens', current: section('/tokens') },
  { href: '/glossary', label: 'Glossary', short: 'Glossary', icon: 'glossary', current: section('/glossary') },
];

export const accountNav: NavItem = {
  href: '/account',
  label: 'Account',
  short: 'Account',
  icon: 'account',
  current: section('/account'),
};

/** The cookie that remembers a collapsed side menu. It holds a layout choice only, nothing about the person. */
export const MENU_COOKIE = 'poii_menu';
export const MENU_COLLAPSED = 'collapsed';
export const MENU_EXPANDED = 'expanded';
