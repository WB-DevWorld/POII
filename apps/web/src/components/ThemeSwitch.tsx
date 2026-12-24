// The theme switch (ADR-0023 §3): "As the device", Light or Dark. A plain form with three buttons, so it works without
// JavaScript and by keyboard; the one in use is pressed (aria-pressed) and carries a tick, never colour alone.
// Drawn as the shared segmented control (.seg in globals.css): the choice in use is raised, with an edge.
// A server component: it reads the device's cookie itself, so it can be put anywhere a server component can
// (the foot of the menu, after the person's fold, so it stays in sight; and the Settings page: ADR-0023 §3, owner
// decision 18). `onPage`: drawn in a card on a page, without the menu foot's room above it; `testId` tells the two
// apart when both are on one page.
import { cookies } from 'next/headers';
import { chooseThemeAction } from '@/app/theme-actions';
import { codeTitle, themeChoiceTerms, themeTitle } from '@/lib/labels';
import { THEME_COOKIE, themeChoice, themeChoices } from '@/lib/theme';
import styles from './ThemeSwitch.module.css';

export async function ThemeSwitch({ onPage = false, testId = 'theme-switch' }: { onPage?: boolean; testId?: string } = {}) {
  const current = themeChoice((await cookies()).get(THEME_COOKIE)?.value);
  return (
    <form action={chooseThemeAction} className={onPage ? `${styles.form} ${styles.onPage}` : styles.form} data-testid={testId}>
      <fieldset className={styles.group}>
        <legend className={styles.title}>{themeTitle}</legend>
        <div className="seg">
          {themeChoices.map(choice => (
            <button
              key={choice}
              type="submit"
              name="theme"
              value={choice}
              className={styles.choice}
              aria-pressed={choice === current}
              data-code={choice}
              title={codeTitle(themeChoiceTerms, choice)}
            >
              <span className={styles.tick} aria-hidden="true" />
              {themeChoiceTerms[choice].label}
            </button>
          ))}
        </div>
      </fieldset>
    </form>
  );
}
