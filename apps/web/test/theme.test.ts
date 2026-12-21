// Unit tests of the theme choice (ADR-0023 §3, lib/theme.ts): what a cookie or form value stands for, what <html>
// carries, the words the switch shows, and that the switch is a plain form post in a routine place. The colours
// themselves: tokens.test.ts and install.test.ts. In the browser: theme.spec.ts and no-script.spec.ts.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { themeChoiceTerms, themeTitle } from '../src/lib/labels';
import { colorSchemeOf, THEME_COOKIE, THEME_COOKIE_MAX_AGE_SECONDS, themeAttribute, themeChoice, themeChoices, themeReturnPath } from '../src/lib/theme';

const webDir = join(__dirname, '..');
const read = (...path: string[]) => readFileSync(join(webDir, ...path), 'utf8');

test('only "light" and "dark" are choices of their own; everything else follows the device', () => {
  assert.deepEqual([...themeChoices], ['device', 'light', 'dark']);
  assert.equal(themeChoice('light'), 'light');
  assert.equal(themeChoice('dark'), 'dark');
  for (const value of [undefined, null, '', 'device', 'Dark', 'LIGHT', ' dark', 'dark ', 'sepia', 'dark"><script>', 0, 1, true, {}, ['dark']]) {
    assert.equal(themeChoice(value), 'device', `${JSON.stringify(value)} follows the device`);
  }
});

test('<html> carries data-theme only for a chosen theme, and the browser is told the scheme to match', () => {
  assert.equal(themeAttribute('device'), undefined);
  assert.equal(themeAttribute('light'), 'light');
  assert.equal(themeAttribute('dark'), 'dark');
  assert.equal(colorSchemeOf('device'), 'light dark');
  assert.equal(colorSchemeOf('light'), 'light');
  assert.equal(colorSchemeOf('dark'), 'dark');
});

test('each choice has one label and a meaning, and docs/glossary.md lists them with their codes', () => {
  assert.equal(themeTitle, 'Theme');
  assert.deepEqual(Object.keys(themeChoiceTerms), [...themeChoices]);
  assert.deepEqual(Object.values(themeChoiceTerms).map(term => term.label), ['As the device', 'Light', 'Dark']);
  const doc = readFileSync(join(webDir, '..', '..', 'docs', 'glossary.md'), 'utf8');
  assert.match(doc, /^### Theme$/m);
  for (const [code, term] of Object.entries(themeChoiceTerms)) {
    assert.ok(term.meaning.trim(), `${code} has a meaning`);
    assert.ok(doc.includes(`| ${term.label} | \`${code}\` | ${term.meaning} |`), `docs/glossary.md is missing the row for ${code}`);
  }
  assert.ok(doc.includes(`\`${THEME_COOKIE}\``), 'the glossary names the cookie');
});

test('the choice is a cookie of this device, read by the server: the layout writes it into <html>, the switch posts a plain form', () => {
  assert.equal(THEME_COOKIE, 'poii_theme');
  assert.equal(THEME_COOKIE_MAX_AGE_SECONDS, 365 * 24 * 60 * 60);
  const layout = read('src', 'app', 'layout.tsx');
  assert.match(layout, /<html lang="en" data-theme=\{theme\}>/);
  assert.match(layout, /themeChoice\(jar\.get\(THEME_COOKIE\)\?\.value\)/);
  // The offline pages have a frame of their own that follows the device; the bars around them do too.
  assert.match(layout, /if \(isOfflinePage\(incoming\.get\(PATH_HEADER\)\)\) return 'device';/);
  // The switch: a server component (no script of its own), a form with a server action and three submit buttons.
  const component = read('src', 'components', 'ThemeSwitch.tsx');
  assert.doesNotMatch(component, /['"]use client['"]/);
  assert.match(component, /<form action=\{chooseThemeAction\}/);
  assert.match(component, /type="submit"\s+name="theme"/);
  assert.match(component, /aria-pressed=\{choice === current\}/);
  assert.match(component, /data-code=\{choice\}/);
  // The action keeps nothing but the one word, where scripts cannot read it, and asks the API nothing.
  const action = read('src', 'app', 'theme-actions.ts');
  assert.match(action, /^'use server';/);
  assert.match(action, /httpOnly: true/);
  assert.match(action, /sameSite: 'lax'/);
  assert.match(action, /store\.delete\(THEME_COOKIE\)/);
  assert.doesNotMatch(action, /@\/lib\/api|fetch\(/, 'the theme is not an account setting: nothing goes to the API');
  // The request proxy is not part of it (a change there is gated): the cookie is read in the layout only.
  assert.doesNotMatch(read('src', 'proxy.ts'), /theme/i);
});

test('a choice goes back to the page it was made on, the sign-in page with its next and notice included', () => {
  // Any page: the same checks as a sign-in's next (lib/session safeNextPath).
  assert.equal(themeReturnPath('/records?kind=decision'), '/records?kind=decision');
  assert.equal(themeReturnPath('/s/poii_shr_abc'), '/s/poii_shr_abc');
  for (const odd of [null, undefined, '', 'https://elsewhere.example/', '//elsewhere.example', '/\\elsewhere.example', '/a b']) {
    assert.equal(themeReturnPath(odd), '/', String(odd));
  }
  // The sign-in page ends with a switch of its own: back to it, query kept (safeNextPath would send it to /).
  assert.equal(themeReturnPath('/signin'), '/signin');
  assert.equal(themeReturnPath('/signin?next=%2Fglossary'), '/signin?next=%2Fglossary');
  assert.equal(themeReturnPath('/signin?signedOut=1'), '/signin?signedOut=1');
  assert.equal(themeReturnPath('/signin/accesslobby'), '/signin/accesslobby');
  // Odd ones on the way there stay on POII's own sign-in page.
  for (const odd of ['/signin?next=a\tb', '/signin/\u007f', '/signin/../../elsewhere']) assert.equal(themeReturnPath(odd), '/signin', odd);
});

test('the switch has no inline style and its class names hold no "key" (the CSP and the image scan)', () => {
  const component = read('src', 'components', 'ThemeSwitch.tsx');
  assert.doesNotMatch(component, /style=/);
  const css = read('src', 'components', 'ThemeSwitch.module.css').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const [, name] of css.matchAll(/\.([a-z][a-z0-9-]*)/gi)) assert.doesNotMatch(name!, /key/i, `.${name}`);
  // Every colour of the switch is a token, so it changes with the theme like everything else.
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|rgb\(|hsl\(/i);
  assert.match(css, /min-height:\s*var\(--target\)/, 'controls are 44 px tall');
});
