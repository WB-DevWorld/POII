import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

// The shared parts of the New look (ADR-0023 §3, "Type" and "Parts"), read from globals.css: the rules every page
// takes its look from. The browser specs judge the pages (screens.spec.ts, a11y.spec.ts, wcag22.spec.ts); this file
// keeps the decided values from drifting in the stylesheet itself.
const css = readFileSync(join(__dirname, '..', 'src', 'app', 'globals.css'), 'utf8');
const icon = readFileSync(join(__dirname, '..', 'src', 'components', 'Icon.tsx'), 'utf8');
const plain = css.replace(/\/\*[\s\S]*?\*\//g, '');

/** The declarations of the first rule whose selector list is exactly `selector`. */
function rule(selector: string): string {
  for (const [, selectors, body] of plain.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (selectors!.trim().replace(/\s+/g, ' ') === selector) return body!;
  }
  throw new Error(`no rule for: ${selector}`);
}

/** Sections 2, 5, 6, 7 and 9: base, components, record kinds and states, panes, preferences. */
function sharedSections(): string {
  const at = (n: number) => css.indexOf(`/* ----- ${n} `);
  for (const n of [2, 3, 5, 8, 9]) assert.ok(at(n) > 0, `section ${n} is marked`);
  return (css.slice(at(2), at(3)) + css.slice(at(5), at(8)) + css.slice(at(9))).replace(/\/\*[\s\S]*?\*\//g, '');
}

test('type: sizes come from the tokens, in rem, and nothing is under 12 px', () => {
  const sizes = [...sharedSections().matchAll(/font-size\s*:\s*([^;}]+)/g)].map(m => m[1]!.trim());
  assert.ok(sizes.length >= 20, `${sizes.length} font sizes found`);
  for (const size of sizes) {
    // A token, or the 16 px floor of a field on a touch screen.
    assert.match(size, /^var\(--text-[a-z0-9-]+\)$|^max\(1rem, 16px\)$/, `font-size: ${size} is a type token`);
  }
  const tokens = Object.fromEntries([...css.matchAll(/(--text-[a-z0-9-]+)\s*:\s*([\d.]+)rem/g)].map(m => [m[1]!, Number(m[2])]));
  for (const [name, rem] of Object.entries(tokens)) assert.ok(rem >= 0.75, `${name} is ${rem * 16} px, at least 12`);
  assert.equal(tokens['--text-md'], 0.9375, 'body text is 15 px');
  assert.equal(tokens['--text-sm'], 0.8125, 'small text and code are 13 px');
  assert.match(rule('body'), /font-size\s*:\s*var\(--text-md\)/, 'the body is set in the body size');
  assert.match(rule('code, samp, pre, .mono'), /font-family\s*:\s*var\(--font-mono\).*font-size\s*:\s*var\(--text-sm\)/s, 'raw text and code: mono, 13 px');
  // A key to press is small words in the body's family, in a box with a line edge (ADR-0023 §3 "kbd").
  assert.match(rule('kbd'), /border\s*:\s*1px solid var\(--line\).*font\s*:\s*400 var\(--text-xs\) \/ 1 var\(--font-sans\)/s, 'a key: 12 px in the body family');
});

test('type: the page title is 42, 56 and 68 px with line height 1 and weight 400; a section heading is 24 and 28 px', () => {
  const title = rule('body h1');
  assert.match(title, /font-size\s*:\s*var\(--text-title-phone\)/);
  assert.match(title, /font-weight\s*:\s*400/);
  assert.match(title, /line-height\s*:\s*var\(--leading-title\)/);
  assert.match(title, /letter-spacing\s*:\s*var\(--tracking-title\)/);
  assert.doesNotMatch(title, /font-family/, 'headings take their family where the fonts are declared');
  assert.match(plain, /@media \(width >= [\d.]+em\) \{\s*body h1 \{ font-size: var\(--text-title-tablet\); \}\s*h2 \{ font-size: var\(--text-2xl\); \}\s*\}/, 'tablet: 56 px, and 28 px headings');
  assert.match(plain, /@media \(width >= [\d.]+em\) \{\s*body h1 \{ font-size: var\(--text-title\); \}\s*\}/, 'desktop: 68 px');
  // A small window (a small phone, a phone on its side, 200% text size): the title is the size of a section heading.
  assert.match(plain, /@media \(width < 22\.5em\), \(height < 25em\) \{\s*body h1 \{ font-size: var\(--text-2xl\); \}\s*\}/);
  assert.match(rule('h2'), /font-size\s*:\s*var\(--text-xl\).*font-weight\s*:\s*400/s, 'a section heading on a phone: 24 px, weight 400');
  for (const [name, rem] of [['--text-title-phone', 2.625], ['--text-title-tablet', 3.5], ['--text-title', 4.25], ['--text-xl', 1.5], ['--text-2xl', 1.75]] as const) {
    assert.match(css, new RegExp(`${name}: ${rem}rem;`), `${name} is ${rem * 16} px`);
  }
});

test('parts: controls are 44 px tall; buttons and chips are pills; the main button is the accent', () => {
  assert.match(css, /--control-height: 2\.75rem;/, '44 px');
  assert.match(css, /--target: 2\.75rem;/, '44 px');
  const button = rule('button, .button');
  assert.match(button, /min-height\s*:\s*var\(--control-height\)/);
  assert.match(button, /border-radius\s*:\s*var\(--radius-pill\)/);
  assert.match(button, /background\s*:\s*var\(--accent\)\s*;\s*color\s*:\s*var\(--accent-contrast\)/);
  // Buttons and chips have the soft line, as the New look draws them; only a text field keeps the 3:1 edge
  // (--line-strong, checked in tokens.test.ts), for WCAG 1.4.11 (the owner's decision of 2026-12-15).
  assert.match(rule('button.secondary, .button.secondary'), /border-color\s*:\s*var\(--line\)/);
  assert.doesNotMatch(rule('button.compact'), /min-height/, 'a compact button is still 44 px tall');
  const chip = rule('.chip');
  assert.match(chip, /min-height\s*:\s*var\(--target\)/);
  assert.match(chip, /border-radius\s*:\s*var\(--radius-pill\)/);
  assert.match(chip, /border\s*:\s*1px solid var\(--line\)/);
  assert.match(rule('input:not([type="checkbox"], [type="radio"], [type="file"]), select'), /min-height\s*:\s*var\(--control-height\)/);
  assert.match(rule('input, textarea, select'), /border\s*:\s*1px solid var\(--line-strong\)/, 'a field has a 3:1 edge');
  for (const selector of ['details > summary', 'label.check']) {
    assert.match(rule(selector), /padding-block\s*:\s*max\(var\(--space-1\), calc\(\(var\(--target\) - 1lh\) \/ 2\)\)/, `${selector} is a 44 px target`);
  }
});

test('parts: cards, the message box, the marker and the focus ring', () => {
  const card = rule('.card');
  assert.match(card, /border\s*:\s*1px solid var\(--line\)/);
  assert.match(card, /border-radius\s*:\s*var\(--radius-card\)/);
  assert.match(card, /background\s*:\s*var\(--surface\)/);
  assert.match(card, /box-shadow\s*:\s*var\(--shadow-card\)/);
  const box = rule('.message-box');
  assert.match(box, /border-radius\s*:\s*var\(--radius-box\)/);
  assert.match(box, /box-shadow\s*:\s*var\(--shadow-box\)/);
  assert.match(rule('mark'), /background\s*:\s*var\(--mark\)\s*;\s*color\s*:\s*var\(--on-mark\)/, 'the marker has its own text colour');
  assert.match(rule(':focus-visible'), /outline\s*:\s*var\(--focus-width\) solid var\(--focus\)/);
  assert.match(css, /--focus-width: 3px;/, 'the focus ring is at least 2 px');
});

test('parts: tags are on the tag pairs, and a state is never shown by dimming', () => {
  assert.match(rule('.tag'), /background\s*:\s*var\(--tag-source-bg\)\s*;\s*color\s*:\s*var\(--tag-source-fg\)/);
  assert.match(rule('.tag.ok'), /var\(--tag-confirmed-bg\).*var\(--tag-confirmed-fg\)/s);
  assert.match(rule('.tag.warn'), /var\(--tag-waiting-bg\).*var\(--tag-waiting-fg\)/s);
  assert.match(rule('.tag[data-code="candidate"]'), /border-style\s*:\s*dashed/, 'awaiting review keeps its dashed edge');
  // Not available: a quieter surface and the muted colour (4.5:1 on it, tokens.test.ts), never opacity.
  assert.match(rule('button:disabled'), /background\s*:\s*var\(--surface-2\).*color\s*:\s*var\(--muted\)/s);
  assert.doesNotMatch(sharedSections().replace(/::placeholder \{[^}]*\}/, ''), /opacity\s*:/, 'nothing in the shared parts is dimmed with opacity');
});

test('colours: the shared parts take every colour from a token, and hold no rule for a colour scheme or a theme', () => {
  const shared = sharedSections();
  // Light, dark and a chosen theme are decided in section 1 alone, by the tokens.
  assert.doesNotMatch(shared, /prefers-color-scheme|data-theme|light-dark\(|color-scheme/);
  assert.doesNotMatch(shared, /#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(|\boklch\(/i, 'no colour is written out in the shared parts');
});

test('icons: a 1.6 px stroke, set once in the stylesheet and the same in the Icon component', () => {
  assert.match(css, /--icon-stroke: 1\.6;/);
  assert.match(rule('.icon'), /width/, 'the icon has its size rule');
  assert.match(plain, /\.icon \{ stroke-width: var\(--icon-stroke\); stroke-linecap: round; stroke-linejoin: round; \}/);
  assert.equal(/className="icon"[\s\S]*?strokeWidth="([\d.]+)"/.exec(icon)?.[1], '1.6');
});
