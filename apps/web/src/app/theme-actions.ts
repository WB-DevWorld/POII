'use server';

// The theme switch (ADR-0023 §3, components/ThemeSwitch.tsx): a plain form post. It keeps the choice in a cookie on
// this device and shows the same page again, so it works with JavaScript off. Nothing goes to the API: the theme is
// neither an account setting nor a permission. Like every other change, the post passes the request proxy, which
// refuses one that comes from another site.
import { cookies, headers } from 'next/headers';
import { redirect, RedirectType } from 'next/navigation';
import { isHttpsBaseUrl } from '@/lib/security-headers';
import { PATH_HEADER } from '@/lib/session';
import { THEME_COOKIE, THEME_COOKIE_MAX_AGE_SECONDS, themeChoice, themeReturnPath } from '@/lib/theme';

export async function chooseThemeAction(fd: FormData): Promise<void> {
  const choice = themeChoice(fd.get('theme'));
  const store = await cookies();
  if (choice === 'device') {
    store.delete(THEME_COOKIE);
  } else {
    store.set(THEME_COOKIE, choice, {
      path: '/',
      maxAge: THEME_COOKIE_MAX_AGE_SECONDS,
      sameSite: 'lax',
      httpOnly: true,
      secure: isHttpsBaseUrl(process.env.WEB_BASE_URL),
    });
  }
  // Back to the page the person was on, query included (a form action posts to the page's own address, and the
  // proxy passes that address on; the sign-in page too, with its next). A redirect, so reloading the page never sends
  // the form again; it replaces the history entry, so Back still leaves the page in one step.
  redirect(themeReturnPath((await headers()).get(PATH_HEADER)), RedirectType.replace);
}
