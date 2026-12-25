import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  accountNav, connectorNav, menuButtonName, moreNav, newChatNav, offered, openingRedirect, peopleNav, primaryNav, searchNav, settingsNav, sharingNav, showsMenu, spendingTodayNav,
  waitingFigure, waitingNav, waitingWords,
  DEVICE_WIDTHS, menuWords,
} from '../src/lib/navigation';
import { initials, MENU_LINE, menuLine, underPerson } from '../src/lib/menu-line';

/** Every CSS module of the app, as text. */
function moduleCss(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith('.module.css')) out.push(readFileSync(path, 'utf8'));
    }
  };
  walk(join(__dirname, '..', 'src'));
  return out;
}

// The design tokens in globals.css (ADR-0015 §7, ADR-0023 §3, WCAG 2.2 AA): every text colour reaches 4.5:1 on the
// surfaces it is used on, every line that carries meaning (record kinds and states, form-control borders, the focus
// ring) reaches 3:1, in the light theme and in the dark theme. The dark theme is reached in two ways, and both are
// checked: the device's setting (a media query) and the person's own choice (data-theme="dark" on <html>, from the
// theme switch). The two hold the same values, and a chosen light theme holds on a dark device. And the page frame
// stays free of anything that would trap a fixed sheet inside it.
const css = readFileSync(join(__dirname, '..', 'src', 'app', 'globals.css'), 'utf8');
const plainCss = css.replace(/\/\*[\s\S]*?\*\//g, '');

function block(source: string, start: number): string {
  const open = source.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++;
    if (source[i] === '}' && --depth === 0) return source.slice(open + 1, i);
  }
  throw new Error('unbalanced braces');
}

function tokens(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/(--[a-z0-9-]+)\s*:\s*(#[0-9a-f]{6})\s*;/gi)) out[m[1]!] = m[2]!.toLowerCase();
  return out;
}

/** Every declaration of a rule body, custom properties and plain ones, with its value as written (spaces evened out). */
function declarations(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/(?:^|[;{\s])([a-z-][a-z0-9-]*)\s*:\s*([^;{}]+);/gi)) out[m[1]!] = m[2]!.trim().replace(/\s+/g, ' ').toLowerCase();
  return out;
}

/** The bodies of the top-level rules (outside any @media) whose selector is exactly `selector`. */
function topLevelRules(selector: string): string[] {
  const bodies: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < plainCss.length; i++) {
    const c = plainCss[i];
    if (c === '{') {
      if (depth === 0 && plainCss.slice(from, i).trim() === selector) bodies.push(block(plainCss, i));
      depth++;
    } else if (c === '}') {
      depth--;
      if (depth === 0) from = i + 1;
    } else if (c === ';' && depth === 0) from = i + 1;
  }
  return bodies;
}

const rootBody = block(plainCss, plainCss.indexOf(':root {'));
const light = tokens(rootBody);
// Dark by the device's setting: the one rule inside the media query.
const darkMediaAt = plainCss.indexOf('@media (prefers-color-scheme: dark)');
const darkMediaBody = block(plainCss, darkMediaAt);
const darkMediaSelector = darkMediaBody.slice(0, darkMediaBody.indexOf('{')).trim();
const darkDeviceBody = block(darkMediaBody, 0);
// Dark by the person's choice: the rule for <html data-theme="dark">.
const darkChosenBodies = topLevelRules(':root[data-theme="dark"]');
const darkChosenBody = darkChosenBodies.join('\n');
const lightChosenBodies = topLevelRules(':root[data-theme="light"]');
const darkDevice = { ...light, ...tokens(darkDeviceBody) };
const darkChosen = { ...light, ...tokens(darkChosenBody) };

function luminance(hex: string): number {
  const channel = (i: number) => {
    const c = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const KINDS = ['decision', 'requirement', 'fact', 'question'];
const STATES = ['suggested', 'confirmed', 'replaced', 'rejected'];
const TAGS = ['open', 'waiting', 'confirmed', 'source'];
// What a page or a card is drawn on, and the menu's own surface (ADR-0023 §3 "Menu").
const SURFACES = ['--bg', '--surface'];
const TEXT_SURFACES = [...SURFACES, '--surface-2', '--menu'];

const THEMES = [
  ['light', light],
  ['dark (the device setting)', darkDevice],
  ['dark (chosen with the theme switch)', darkChosen],
] as const;

for (const [theme, t] of THEMES) {
  const check = (fg: string, bg: string, min: number) => {
    assert.ok(t[fg] && t[bg], `${theme}: ${fg} and ${bg} are defined as hex colours`);
    const ratio = contrast(t[fg]!, t[bg]!);
    assert.ok(ratio >= min, `${theme}: ${fg} ${t[fg]} on ${bg} ${t[bg]} is ${ratio.toFixed(2)}:1, needs ${min}:1`);
  };

  test(`${theme} theme: text colours reach 4.5:1 on every surface, the menu included`, () => {
    for (const fg of ['--fg', '--fg-2', '--muted', '--accent', '--warn', '--ok', '--danger']) {
      for (const bg of TEXT_SURFACES) check(fg, bg, 4.5);
    }
    check('--on-action', '--action', 4.5);
    check('--on-danger', '--danger', 4.5);
    check('--on-brand', '--brand', 4.5);
    check('--accent-contrast', '--accent', 4.5);
    check('--warn', '--warn-bg', 4.5);
    check('--ok', '--ok-bg', 4.5);
    check('--danger', '--danger-bg', 4.5);
    // The accent tint holds text and the accent itself (the pressed choice of the theme switch, a chosen row).
    for (const fg of ['--fg', '--fg-2', '--muted', '--accent']) check(fg, '--accent-bg', 4.5);
  });

  test(`${theme} theme: the marker reads at 4.5:1 with its own text and with the page's text`, () => {
    check('--on-mark', '--mark', 4.5);
    check('--fg', '--mark', 4.5);
  });

  test(`${theme} theme: the four state tags read at 4.5:1, text on fill`, () => {
    for (const tag of TAGS) check(`--tag-${tag}-fg`, `--tag-${tag}-bg`, 4.5);
  });

  test(`${theme} theme: record kinds and states read at 4.5:1 and their lines show at 3:1`, () => {
    for (const [group, names] of [['kind', KINDS], ['state', STATES]] as const) {
      for (const name of names) {
        const p = `--${group}-${name}`;
        check(`${p}-fg`, `${p}-bg`, 4.5);
        for (const bg of SURFACES) check(`${p}-fg`, bg, 4.5);
        check('--fg', `${p}-bg`, 4.5); // the quoted text inside a mark
        check(`${p}-line`, `${p}-bg`, 3);
        for (const bg of SURFACES) check(`${p}-line`, bg, 3);
      }
    }
  });

  test(`${theme} theme: focus ring and form-control borders reach 3:1, on the menu too`, () => {
    for (const bg of [...TEXT_SURFACES, '--accent-bg']) check('--focus', bg, 3);
    for (const bg of [...SURFACES, '--menu']) check('--line-strong', bg, 3);
  });
}

test('the dark values are written twice (device setting, chosen theme) and the two copies hold identical values', () => {
  const device = declarations(darkDeviceBody);
  const chosen = declarations(darkChosenBody);
  // The chosen theme also tells the browser which scheme its own parts (fields, scrollbars) take.
  assert.equal(chosen['color-scheme'], 'dark');
  delete chosen['color-scheme'];
  assert.ok(Object.keys(device).length >= 60, `the device block was read (${Object.keys(device).length} values)`);
  assert.deepEqual(Object.keys(chosen).sort(), Object.keys(device).sort(), 'both copies set the same tokens');
  for (const [name, value] of Object.entries(device)) {
    assert.equal(chosen[name], value, `${name}: data-theme="dark" has ${chosen[name]}, the media query has ${value}`);
  }
  // Only tokens, and only tokens the light theme defines: a dark value never appears from nowhere.
  const rootNames = new Set(Object.keys(declarations(rootBody)));
  for (const name of Object.keys(device)) {
    assert.match(name, /^--/, `${name}: the dark blocks set tokens only`);
    assert.ok(rootNames.has(name), `${name} is set for dark but not defined in :root`);
  }
  // Every colour token of ADR-0023 §3's table changes between the themes.
  for (const name of ['--bg', '--menu', '--surface', '--surface-2', '--fg', '--muted', '--line', '--line-soft', '--accent', '--accent-bg', '--accent-contrast', '--mark', '--on-mark', '--chart-gold', ...TAGS.flatMap(tag => [`--tag-${tag}-fg`, `--tag-${tag}-bg`])]) {
    assert.ok(light[name] && darkDevice[name] && light[name] !== darkDevice[name], `${name} has a light and a different dark value`);
  }
});

test('the theme follows the device unless the person chose: selectors and color-scheme', () => {
  // No choice: both schemes are offered and the media query decides.
  assert.equal(declarations(rootBody)['color-scheme'], 'light dark');
  // The media query steps aside for a chosen light theme, so light holds on a dark device; a chosen dark theme takes
  // the same values from its own rule, which wins over :root on a light device by its attribute.
  assert.equal(darkMediaSelector, ':root:not([data-theme="light"])');
  assert.equal(darkChosenBodies.length, 1, 'one rule for data-theme="dark"');
  // A chosen light theme sets nothing but the scheme: its values are the ones of :root.
  assert.equal(lightChosenBodies.length, 1, 'one rule for data-theme="light"');
  assert.deepEqual(declarations(lightChosenBodies[0]!), { 'color-scheme': 'light' });
  // Nowhere else does a stylesheet decide by the device's colour scheme or by the theme: every colour is a token, so
  // both ways into the dark theme reach every part. (CSS modules are read too.)
  const stylesheets = [css, ...moduleCss()];
  const mediaUses = stylesheets.reduce((n, sheet) => n + (sheet.match(/prefers-color-scheme/g)?.length ?? 0), 0);
  // globals.css names the query twice in its note and once in the rule.
  assert.equal(plainCss.match(/prefers-color-scheme/g)?.length, 1, 'one media query for the dark theme in globals.css');
  assert.equal(mediaUses - (css.match(/prefers-color-scheme/g)?.length ?? 0), 0, 'no CSS module has a colour-scheme media query of its own');
  assert.equal(stylesheets.reduce((n, sheet) => n + (sheet.replace(/\/\*[\s\S]*?\*\//g, '').match(/data-theme/g)?.length ?? 0), 0), 3, 'data-theme is used by the three token rules only');
});

test('reduced motion and forced colours are still answered, whatever the theme', () => {
  assert.match(plainCss, /@media \(prefers-reduced-motion: reduce\)/);
  // Forced colours are answered in two places (the menu in section 4, the rest in section 9): both are read.
  const forced = [...plainCss.matchAll(/@media \(forced-colors: active\)/g)].map(m => block(plainCss, m.index)).join('\n');
  assert.match(forced, /:focus-visible\s*\{[^}]*Highlight/, 'the focus ring takes a system colour');
  // Forced colours replace the tokens with system colours; nothing in that block may depend on the theme.
  assert.doesNotMatch(forced, /data-theme|prefers-color-scheme/);
});

test('the page frame and the shell carry no containment, transform or filter (a fixed sheet inside must stay on the screen)', () => {
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const frameRules = [...plain.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, selector]) => /\.page\b|\.app-shell\b|(^|[\s,>])main\b/.test(selector!));
  assert.ok(frameRules.length >= 3, 'found the frame rules');
  for (const [, selector, body] of frameRules) {
    assert.doesNotMatch(body!, /container(-type)?\s*:|\bcontain\s*:|transform\s*:|filter\s*:|perspective\s*:|will-change\s*:/, `${selector!.trim()} must not contain or transform`);
  }
});

test('every box a table scrolls in is positioned, so a hidden column label cannot escape it and widen a phone page', () => {
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const scrollBoxes = [...plain.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(
    ([selector, , body]) => /\btable\b|\.table-wrap\b/.test(selector!) && /overflow-x\s*:\s*auto/.test(body!),
  );
  assert.ok(scrollBoxes.length >= 2, 'found the .table-wrap and the phone table scroll boxes');
  for (const [, selector, body] of scrollBoxes) {
    assert.match(body!, /position\s*:\s*relative/, `${selector!.trim()} scrolls sideways, so it must be position: relative`);
  }
});

test('the menu: one label and one short word per item, the current page found from path and query', () => {
  const items = [newChatNav, ...primaryNav, settingsNav, ...moreNav, peopleNav, sharingNav, connectorNav, accountNav];
  assert.equal(new Set(items.map(i => i.href)).size, items.length, 'no address listed twice');
  // Every label in the menu is used once: the fixed items, the search field's and the line with today's AI spending.
  const labels = [...items, searchNav, spendingTodayNav].map(i => i.label);
  assert.equal(new Set(labels).size, labels.length, 'no label used twice');
  for (const item of [...items, searchNav, spendingTodayNav]) {
    assert.ok(item.label.toLowerCase().includes(item.short.toLowerCase()), `${item.label}: the short word is part of the name (WCAG 2.5.3)`);
  }
  const current = (path: string) => {
    const url = new URL(path, 'http://poii.test');
    return [...items, spendingTodayNav].filter(i => i.current(url.pathname, url.searchParams)).map(i => i.label);
  };
  assert.deepEqual(current('/'), ['Home']);
  assert.deepEqual(current('/start'), ['Home']);
  assert.deepEqual(current('/home'), ['Home']);
  assert.deepEqual(current('/files'), ['All files and folders']);
  assert.deepEqual(current('/files?view=waiting'), ['All files and folders']);
  assert.deepEqual(current('/sources/abc'), ['All files and folders']);
  assert.deepEqual(current('/sources/abc/read'), ['All files and folders']);
  assert.deepEqual(current('/sources/new'), ['All files and folders']);
  assert.deepEqual(current('/records?reviewState=candidate'), ['Waiting for review']);
  assert.deepEqual(current('/records?reviewState=confirmed'), ['All records']);
  assert.deepEqual(current('/records/abc/supersede'), ['All records']);
  assert.deepEqual(current('/export/agent-instructions'), ['Export']);
  assert.deepEqual(current('/account'), ['Account']);
  assert.deepEqual(current('/settings/people'), ['People']);
  // Settings is its own page (owner decision 18); the pages it gathers keep their own items.
  assert.deepEqual(current('/settings'), ['Settings']);
  // One page, one current item: the page's own item under the person, never also the line "AI spending today".
  assert.deepEqual(current('/settings/ai'), ['AI spending']);
  assert.deepEqual(current('/settings/connector'), ['Assistants']);
  assert.deepEqual(current('/sharing'), ['Shared links']);
  assert.deepEqual(current('/sharing/0b7a6c1e-2f3d-4a5b-8c9d-0e1f2a3b4c5d'), ['Shared links']);
  assert.deepEqual(current('/picture'), ['The current picture']);
  assert.deepEqual(current('/decisions'), ['Current decisions']);
  // ADR-0023 §5: /decisions folded into Records, filtered to the decisions that count now.
  assert.deepEqual(current('/records?kind=decision&current=true'), ['Current decisions']);
  assert.deepEqual(current('/records?current=true'), ['All records']);
  assert.deepEqual(current('/labels'), ['Topics and tags']);
  assert.deepEqual(current('/labels/abc'), ['Topics and tags']);
  assert.deepEqual(current('/rules'), ['Rules']);
  assert.deepEqual(current('/ask'), ['New chat']);
  assert.deepEqual(current('/ask/0b7a6c1e-2f3d-4a5b-8c9d-0e1f2a3b4c5d'), ['New chat']);
  assert.deepEqual(current('/signin'), []);
});

test('the menu\'s order and words are the decided ones (ADR-0023 §4); five labels changed, the rest are as they were', () => {
  // New chat; "Search or jump to"; Home; Waiting for review; The current picture; All files and folders; (Projects;
  // Recent;) AI spending today; then, under the person, the lists and setup pages with the labels they always had.
  assert.equal(newChatNav.label, 'New chat');
  assert.equal(newChatNav.href, '/ask');
  assert.equal(searchNav.label, 'Search or jump to');
  assert.equal(searchNav.href, '/search');
  assert.deepEqual(primaryNav.map(i => i.label), ['Home', 'Waiting for review', 'The current picture', 'All files and folders']);
  assert.equal(primaryNav[1], waitingNav);
  assert.equal(spendingTodayNav.label, 'AI spending today');
  assert.equal(spendingTodayNav.href, '/settings/ai');
  assert.deepEqual(
    [settingsNav, ...moreNav, peopleNav, sharingNav, connectorNav, accountNav].map(i => i.label),
    ['Settings', 'Sources', 'Current decisions', 'All records', 'Topics and tags', 'Rules', 'Import', 'Export', 'Backup', 'Tokens', 'AI spending', 'Glossary', 'People', 'Shared links', 'Assistants', 'Account'],
  );
  // The rarely needed ones stand last there, under "Advanced" (the owner's audit request of 2026-12-25): none left the menu.
  assert.deepEqual(
    [settingsNav, ...moreNav, peopleNav, sharingNav, connectorNav, accountNav].filter(i => i.advanced).map(i => i.label),
    ['Rules', 'Tokens', 'Glossary', 'Shared links', 'Assistants'],
  );
  // The rail of a tablet shows New chat and the ways in under their short words: few enough to fit a short screen, each
  // a short word that is part of its label. Everything else is one press away, in the drawer the rail's button opens
  // (every way in is reachable on every device: screens.spec.ts opens the drawer and reads its list).
  const rail = [newChatNav, ...primaryNav];
  assert.ok(rail.length <= 5, 'at most five ways in on the rail, under the menu button');
  for (const item of rail) assert.ok(item.short.length <= 8, `${item.label}: "${item.short}" fits under an icon on the rail`);
});

test('the count of what waits for review: a figure for the eye, words for the name, exact whatever the number', () => {
  // The menu button says the count in words, never a number alone (ADR-0023 §2).
  assert.equal(menuButtonName(12), 'Open the menu, 12 waiting for review');
  assert.equal(menuButtonName(1), 'Open the menu, 1 waiting for review');
  assert.equal(menuButtonName(0), 'Open the menu, nothing waiting for review');
  assert.equal(menuButtonName(199), 'Open the menu, 199 waiting for review');
  // The API counts the queue itself, so the figure is exact past the 200 a list gives at once: never "200+".
  assert.equal(menuButtonName(200), 'Open the menu, 200 waiting for review');
  assert.equal(menuButtonName(1234), 'Open the menu, 1234 waiting for review');
  // Not known (the API did not answer): no count is claimed.
  assert.equal(menuButtonName(null), 'Open the menu');
  assert.equal(waitingFigure(12), '12');
  assert.equal(waitingFigure(200), '200');
  assert.equal(waitingFigure(1234), '1234');
  assert.equal(waitingFigure(0), null);
  assert.equal(waitingFigure(null), null);
  assert.equal(waitingWords(12), '12 waiting');
  assert.equal(waitingWords(200), '200 waiting');
  assert.equal(waitingWords(0), null);
  assert.equal(waitingWords(null), null);
  // lib/menu asks the API for the count (one small answer a page); it does not read the queue to count it.
  const menuLib = readFileSync(join(__dirname, '..', 'src', 'lib', 'menu.ts'), 'utf8').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(menuLib, /'\/v1\/records\/count\?reviewState=candidate'/);
  assert.doesNotMatch(menuLib, /\/v1\/records\?/);
});

test('Home stays one step away whatever the opening screen: the menu leads to /start, never to "/"', () => {
  const home = primaryNav.find(i => i.label === 'Home');
  assert.equal(home?.href, '/home');
  assert.ok(primaryNav.some(i => i.href === '/files' && i.short === 'Files'), 'All files and folders is a way in');
  assert.equal(openingRedirect('files'), '/files');
  assert.equal(openingRedirect('start'), null);
  // Ask POII (ADR-0020 §9) opens /ask; anything unknown or a setting that could not be read opens on Start.
  assert.equal(openingRedirect('ask'), '/ask');
  assert.equal(openingRedirect('somewhere'), null);
  assert.equal(openingRedirect(undefined), null);
});

test('the sign-in and invitation pages show no menu; every other page does', () => {
  for (const path of ['/signin', '/signin/accesslobby/signed-out', '/invitations/poii_inv_x', '/reset-password/poii_rst_x', '/s/poii_shr_x']) assert.equal(showsMenu(path), false, path);
  for (const path of ['/', '/start', '/signing', '/files', '/tokens', '/account', '/settings/people', '/invitations', '/sharing', '/sources', '/search', '/s']) {
    assert.equal(showsMenu(path), true, path);
  }
});

test('each role is offered only the pages it can use: a viewer reads, an approver also asks and imports, the owner has the rest', () => {
  const items = [newChatNav, ...primaryNav, spendingTodayNav, ...moreNav, peopleNav, sharingNav, connectorNav];
  const menu = (allowed: Parameters<typeof offered>[1]) => items.filter(i => offered(i, allowed)).map(i => i.label);
  const waysIn = ['Home', 'Waiting for review', 'The current picture', 'All files and folders'];
  const reading = [...waysIn, 'Sources', 'Current decisions', 'All records', 'Topics and tags', 'Rules', 'Export', 'Glossary'];
  // The capabilities of each role, as apps/api/src/authorization/authorization.ts gives them. New chat needs `propose`.
  assert.deepEqual(menu(['read']), reading);
  assert.deepEqual(menu(['read', 'propose', 'confirm']), ['New chat', ...reading.slice(0, 9), 'Import', 'Export', 'Glossary']);
  // ADR-0022: an approver the owner allows AI also finds AI spending, with their own daily limits, and today's figure.
  assert.deepEqual(menu(['read', 'propose', 'confirm', 'ai_execute']), ['New chat', ...waysIn, 'AI spending today', ...reading.slice(4, 9), 'Import', 'Export', 'AI spending', 'Glossary']);
  const owner = menu(['read', 'propose', 'confirm', 'delete', 'ai_execute', 'backup', 'restore', 'manage_tokens', 'manage_people', 'oversee_work', 'manage_organising', 'share', 'manage_caps']);
  // ADR-0015 §13: Assistants only while the connector is on, when /v1/me also offers the owner manage_connectors.
  assert.deepEqual(owner, items.filter(i => i !== connectorNav).map(i => i.label));
  assert.deepEqual(menu(['read', 'propose', 'confirm', 'delete', 'ai_execute', 'backup', 'restore', 'manage_tokens', 'manage_people', 'oversee_work', 'manage_organising', 'share', 'manage_caps', 'manage_connectors']), items.map(i => i.label));
  // Not known (the API did not answer): only the reading pages, as the API fails closed.
  assert.deepEqual(menu([]), reading);
});

test('the three device classes switch where lib/navigation says, in every media query of the menu and the phone rules', () => {
  // ADR-0023 §2 and "Open points" 10: a phone under 700 px, a tablet from 700, a desktop from 1100. The stylesheet
  // writes them in em (px / 16), so they follow a larger text size; a media query cannot read a constant, so this
  // test holds the stylesheet to the one place the widths are written (DEVICE_WIDTHS).
  assert.deepEqual(DEVICE_WIDTHS, { tablet: 700, desktop: 1100 }, 'the decided widths');
  const [tablet, desktop] = [DEVICE_WIDTHS.tablet / 16, DEVICE_WIDTHS.desktop / 16];
  const between = (from: string, to: string) => css.slice(css.indexOf(from), css.indexOf(to));
  const widths = (part: string) => [...part.matchAll(/@media \(([^)]*width[^)]*)\)/g)].map(m => m[1]!);
  assert.deepEqual(
    widths(between('----- 4 navigation', '----- 5 components')),
    [`width >= ${tablet}em`, `${tablet}em <= width < ${desktop}em`, `width >= ${desktop}em`],
    'section 4: the menu as a column from the tablet width, the rail between the two, the side menu from the desktop width',
  );
  assert.ok(widths(between('----- 8 narrow screens', '----- 9 preferences')).includes(`width < ${tablet}em`), 'section 8: the phone rules end where the tablet begins');
});

test('the menu\'s own words are the decided ones, each written once (lib/navigation)', () => {
  assert.deepEqual(menuWords, {
    title: 'Menu', open: 'Open the menu', close: 'Close the menu', searchGo: 'Search', shortcutHint: 'moves here',
    projects: 'Projects', allProjects: 'All projects', recent: 'Recent', advanced: 'Advanced', noName: 'You',
  });
  // The component writes none of them itself.
  const appNav = readFileSync(join(__dirname, '..', 'src', 'components', 'AppNav.tsx'), 'utf8');
  const code = appNav.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const words of Object.values(menuWords)) assert.ok(!code.includes(`>${words}<`) && !code.includes(`'${words}'`), `"${words}" is written in lib/navigation only`);
});

test('no name in the menu is cut to one line with an ellipsis: a project or a recent source shows its whole name (WCAG 1.4.12)', () => {
  // Cut to one line, a name that fitted lost its end as soon as the reader spaced the text out; test/wcag22.spec.ts
  // finds that in the browser, this finds the rule that would bring it back.
  const menu = css.slice(css.indexOf('----- 4 navigation'), css.indexOf('----- 5 components')).replace(/\/\*[\s\S]*?\*\//g, '');
  const cutting = [...menu.matchAll(/([^{}]+)\{[^{}]*text-overflow\s*:\s*ellipsis[^{}]*\}/g)].map(m => m[1]!.trim());
  assert.deepEqual(cutting, []);
});

test("a project's or a recent item's name is one line of the menu, cut after a word and never inside a letter", () => {
  assert.equal(menuLine('Refine POII infrastructure'), undefined);
  const long = 'Delivery planning, summary for the depot team';
  assert.equal(menuLine(long), 'Delivery planning, summary for');
  // No space to cut at in the second half of the line: inside the word, never inside a letter or an emoji.
  assert.equal(menuLine('a'.repeat(MENU_LINE + 5)), 'a'.repeat(MENU_LINE));
  const family = '👩‍👩‍👧‍👦';
  assert.equal(menuLine(family.repeat(MENU_LINE + 1)), family.repeat(MENU_LINE));
  // The menu shows the rest from where the start ends: together they are always the whole name.
  for (const name of [long, family.repeat(40), 'é'.repeat(40)]) assert.ok(name.startsWith(menuLine(name)!));
});

test("the person's row says who they are and what it holds, and only what this person has", () => {
  assert.equal(initials('Sam Lee'), 'SL');
  assert.equal(initials(' sam '), 'S');
  assert.equal(underPerson(['manage_people', 'backup']), 'Settings, people, backup');
  assert.equal(underPerson(['propose']), 'Settings');
});
