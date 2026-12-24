// The Settings page (owner decision 18, 15 Dec 2026): one place that gathers AI spending, People, Assistants, Backup,
// Tokens and the theme. Each page keeps its address, its label and its own item in the menu; this lists them with a
// line that says what each is for, offered by the same rule as the menu (what the person's role can use). Pure, so it
// is unit tested (test/settings-page.test.ts).
import type { Capability } from '@poii/contracts';
import { connectorNav, moreNav, offered, peopleNav, settingsNav, type NavItem } from './navigation';

export type SettingsRow = { item: NavItem; line: string };

const item = (href: string): NavItem => {
  const found = moreNav.find(i => i.href === href);
  if (!found) throw new Error(`the menu has no item for ${href}`);
  return found;
};

/** Every page the Settings page gathers, in the decided order, each with what it is for. */
export const SETTINGS_ROWS: readonly SettingsRow[] = [
  { item: item('/settings/ai'), line: 'What AI has cost, and the limits that stop it.' },
  { item: peopleNav, line: 'Who is in, and the links that let someone join.' },
  { item: connectorNav, line: 'The assistants, such as claude.ai or ChatGPT, that reach POII through the connector.' },
  { item: item('/backup'), line: 'Everything in this workspace as one file you keep, and bringing such a file back.' },
  { item: item('/tokens'), line: 'Keys that let an AI agent or a script read POII.' },
];

/** The rows someone allowed `allowed` sees: only the pages their role can use, as in the menu. */
export function settingsRows(allowed: readonly Capability[]): SettingsRow[] {
  return SETTINGS_ROWS.filter(row => offered(row.item, allowed));
}

/** The crumb on each gathered page that leads back to Settings. */
export const SETTINGS_CRUMB = { href: settingsNav.href, label: settingsNav.label } as const;
