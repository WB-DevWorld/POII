import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { Icon } from '@/components/Icon';
import { TechnicalDetails } from '@/components/TechnicalDetails';
import r from '@/components/SettingsRows.module.css';
import { ThemeSwitch } from '@/components/ThemeSwitch';
import { currentMe } from '@/lib/me';
import { accountNav, settingsNav } from '@/lib/navigation';
import { SESSION_COOKIE } from '@/lib/session';
import { settingsRows } from '@/lib/settings-page';
import s from './settings.module.css';

// Settings (owner decision 18, 15 Dec 2026): one page that gathers AI spending, People, Assistants, Backup, Tokens and
// the theme. Each of those pages keeps its address and its own menu item, with a crumb back here; this page lists the
// ones the person's role can use (the same rule as the menu, lib/settings-page.ts) and carries the theme switch
// (ADR-0023 §3: under the person in the menu and on the settings page). Account stays apart, for the person's own
// sign-in, sign-out and opening screen. Plain links and a plain form: it works without JavaScript. The version of POII
// that is running sits under "Technical details" at the end (owner decision 11: the pages have no footer to show it).

export const metadata: Metadata = { title: settingsNav.label };
export const dynamic = 'force-dynamic';

export default async function SettingsPage() {
  const [me, store] = await Promise.all([currentMe(), cookies()]);
  const rows = settingsRows(me?.allowed ?? []);
  const signedIn = store.has(SESSION_COOKIE);
  return (
    <section>
      <h1>{settingsNav.label}</h1>
      <p className="lede" data-testid="page-purpose">
        What is set for this POII, in one place: what AI may spend, who is in, the assistants and tokens that reach it, its
        backups, and how it looks.
      </p>
      {rows.length ? (
        <div className="card" data-testid="settings-pages">
          <ul className={r.rows} aria-label={settingsNav.label}>
            {rows.map(({ item, line }) => (
              <li key={item.href} data-href={item.href}>
                <a href={item.href} className={s.link} data-testid="settings-page-link">
                  <span className={r.tile}><Icon name={item.icon} /></span>
                  <span className={r.text}>
                    <span className={`${r.title} ${s.label}`}>{item.label}</span>
                    <span className={r.meta}>{line}</span>
                  </span>
                  <span className={s.on}><Icon name="right" /></span>
                </a>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className={`card ${s.theme}`} data-testid="settings-theme-card">
        <ThemeSwitch onPage testId="settings-theme" />
      </div>
      {signedIn ? (
        <p className={`hint ${s.apart}`} data-testid="settings-account">
          Your own sign-in, signing out and the screen POII opens with are under <a href={accountNav.href}>{accountNav.label}</a>.
        </p>
      ) : null}
      <TechnicalDetails testId="settings-version" rows={[['Version', process.env.GIT_SHA?.slice(0, 12) ?? 'dev']]} />
    </section>
  );
}
