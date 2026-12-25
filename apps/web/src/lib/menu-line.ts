// What the menu shows on one line, worked out on the server so that no page's JavaScript grows by it: how much of a
// long name (a project, a recent item) stands in the menu, and what stands on the person's row at its foot.
import type { Capability } from '@poii/contracts';
import { moreNav, offered, peopleNav, settingsNav, type MenuLink } from './navigation';

/** The most characters of a project's or a recent item's name the menu shows: about one line of the side menu. */
export const MENU_LINE = 30;

/**
 * The start of a name that is longer than one line of the menu; undefined when all of it fits. Cut after a whole word
 * where one ends in the second half of the line, otherwise inside the word. Counted in characters as a person sees
 * them, so no letter or emoji is split. The rest of the name is still in the link (AppNav's LineName).
 */
export function menuLine(name: string): string | undefined {
  const letters = Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(name), part => part.segment);
  if (letters.length <= MENU_LINE) return undefined;
  const line = letters.slice(0, MENU_LINE);
  // A word that ends exactly at the line's end stays whole.
  const space = letters[MENU_LINE] === ' ' ? MENU_LINE : line.lastIndexOf(' ');
  return line.slice(0, space >= MENU_LINE / 2 ? space : MENU_LINE).join('');
}

/** A link of the menu by its name, with where that is cut when it is longer than a line (`cut`, never sent otherwise). */
export function menuLink(href: string, label: string): MenuLink {
  const cut = menuLine(label)?.length;
  return cut ? { href, label, cut } : { href, label };
}

/** Initials for the person's round badge at the foot of the menu: "Sam Lee" gives "SL". */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = (words.length > 1 ? [words[0], words[words.length - 1]] : words).map(word => (word ? [...word][0] : '') ?? '');
  return letters.join('').toLocaleUpperCase();
}

/** What the person's row holds, said under their name: "Settings, people, backup" for the owner, less for a role with less. */
export function underPerson(allowed: readonly Capability[]): string {
  return [settingsNav, peopleNav, moreNav.find(item => item.href === '/backup')!]
    .filter(item => offered(item, allowed))
    .map((item, index) => (index ? item.label.toLocaleLowerCase('en') : item.label))
    .join(', ');
}
