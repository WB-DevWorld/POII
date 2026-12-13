// The theme (ADR-0023 §3): light or dark colours. POII follows the device's setting, and a person can choose
// otherwise. The choice belongs to the device, not to the account: it is kept in a cookie, which the server reads
// (app/layout.tsx), so the page arrives in the right colours at once and the switch works without JavaScript.
// It is not a permission and not a setting of the API; nothing about the person is in it.
//
// - `device`: no cookie. <html> carries no data-theme and the stylesheet's media query follows the device.
// - `light`, `dark`: the cookie holds the word, <html> carries data-theme, and globals.css (section 1) forces the
//   values whatever the device says.

/** The cookie that remembers a chosen theme on this device. Absent means "follow the device". */
export const THEME_COOKIE = 'poii_theme';
export const THEME_COOKIE_MAX_AGE_SECONDS = 365 * 24 * 60 * 60;

/** The three choices, in the order the switch shows them. */
export const themeChoices = ['device', 'light', 'dark'] as const;
export type ThemeChoice = (typeof themeChoices)[number];

/** The choice a cookie or form value stands for. Anything but `light` and `dark` follows the device. */
export function themeChoice(value: unknown): ThemeChoice {
  return value === 'light' || value === 'dark' ? value : 'device';
}

/** What <html data-theme> carries for a choice: nothing for `device`, so the media query decides. */
export function themeAttribute(choice: ThemeChoice): 'light' | 'dark' | undefined {
  return choice === 'device' ? undefined : choice;
}

/**
 * The colour of the browser's own bars around the app (<meta name="theme-color">), following the accent
 * (ADR-0023 §11). Light: the accent itself, which is also the app icon's tile and the manifest's theme_color. Dark:
 * the accent tint of the dark theme: the dark theme's accent is a light green meant for text and small parts, and
 * would glare as a bar on a dark device. test/install.test.ts ties both to the tokens in globals.css.
 */
export const THEME_COLOR = { light: '#0d4a41', dark: '#18362d' } as const;

type ThemeColor = { media?: string; color: string };

/** The theme-color entries for a choice: by the device's setting for `device`, one colour for a chosen theme. */
export function themeColors(choice: ThemeChoice): ThemeColor[] {
  if (choice !== 'device') return [{ color: THEME_COLOR[choice] }];
  return [
    { media: '(prefers-color-scheme: light)', color: THEME_COLOR.light },
    { media: '(prefers-color-scheme: dark)', color: THEME_COLOR.dark },
  ];
}

/** What <meta name="color-scheme"> says, so the browser paints its own canvas right before the stylesheet arrives. */
export function colorSchemeOf(choice: ThemeChoice): 'light dark' | 'light' | 'dark' {
  return choice === 'device' ? 'light dark' : choice;
}
