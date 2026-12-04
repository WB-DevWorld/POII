import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { accountNav, connectorNav, moreNav, offered, openingRedirect, peopleNav, primaryNav, sharingNav, showsMenu } from '../src/lib/navigation';

// The design tokens in globals.css (ADR-0015 §7, WCAG 2.2 AA): every text colour reaches 4.5:1 on the surfaces it
// is used on, every line that carries meaning (record kinds and states, form-control borders, the focus ring)
// reaches 3:1, in the light and the dark theme. And the page frame stays free of anything that would trap a
// fixed sheet inside it.
const css = readFileSync(join(__dirname, '..', 'src', 'app', 'globals.css'), 'utf8');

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

const light = tokens(block(css, css.indexOf(':root {')));
const darkMedia = css.indexOf('@media (prefers-color-scheme: dark)');
const dark = { ...light, ...tokens(block(block(css, darkMedia), 0)) };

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
const SURFACES = ['--bg', '--surface'];

for (const [theme, t] of [['light', light], ['dark', dark]] as const) {
  const check = (fg: string, bg: string, min: number) => {
    assert.ok(t[fg] && t[bg], `${theme}: ${fg} and ${bg} are defined as hex colours`);
    const ratio = contrast(t[fg]!, t[bg]!);
    assert.ok(ratio >= min, `${theme}: ${fg} ${t[fg]} on ${bg} ${t[bg]} is ${ratio.toFixed(2)}:1, needs ${min}:1`);
  };

  test(`${theme} theme: text colours reach 4.5:1 on every surface`, () => {
    for (const fg of ['--fg', '--fg-2', '--muted', '--accent', '--warn', '--ok', '--danger']) {
      for (const bg of [...SURFACES, '--surface-2']) check(fg, bg, 4.5);
    }
    check('--on-action', '--action', 4.5);
    check('--on-danger', '--danger', 4.5);
    check('--accent-contrast', '--accent', 4.5);
    check('--warn', '--warn-bg', 4.5);
    check('--ok', '--ok-bg', 4.5);
    check('--danger', '--danger-bg', 4.5);
    check('--fg', '--mark', 4.5);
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

  test(`${theme} theme: focus ring and form-control borders reach 3:1`, () => {
    for (const bg of [...SURFACES, '--surface-2']) check('--focus', bg, 3);
    for (const bg of SURFACES) check('--line-strong', bg, 3);
  });
}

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

test('navigation: one label and one short word per item, the current page found from path and query', () => {
  const items = [...primaryNav, ...moreNav, peopleNav, sharingNav, connectorNav, accountNav];
  assert.equal(new Set(items.map(i => i.href)).size, items.length, 'no address listed twice');
  assert.equal(new Set(items.map(i => i.label)).size, items.length, 'no label used twice');
  for (const item of items) {
    assert.ok(item.label.toLowerCase().includes(item.short.toLowerCase()), `${item.label}: the short word is part of the name (WCAG 2.5.3)`);
  }
  const current = (path: string) => {
    const url = new URL(path, 'http://poii.test');
    return items.filter(i => i.current(url.pathname, url.searchParams)).map(i => i.label);
  };
  assert.deepEqual(current('/'), ['Start']);
  assert.deepEqual(current('/start'), ['Start']);
  assert.deepEqual(current('/files'), ['Files and folders']);
  assert.deepEqual(current('/files?view=waiting'), ['Files and folders']);
  assert.deepEqual(current('/sources/abc'), ['Sources']);
  assert.deepEqual(current('/records?reviewState=candidate'), ['Waiting for review']);
  assert.deepEqual(current('/records?reviewState=confirmed'), ['All records']);
  assert.deepEqual(current('/records/abc/supersede'), ['All records']);
  assert.deepEqual(current('/export/agent-instructions'), ['Export']);
  assert.deepEqual(current('/account'), ['Account']);
  assert.deepEqual(current('/settings/people'), ['People']);
  assert.deepEqual(current('/settings/ai'), ['AI spending']);
  assert.deepEqual(current('/settings/connector'), ['Assistants']);
  assert.deepEqual(current('/sharing'), ['Shared links']);
  assert.deepEqual(current('/sharing/0b7a6c1e-2f3d-4a5b-8c9d-0e1f2a3b4c5d'), ['Shared links']);
  assert.deepEqual(current('/picture'), ['The current picture']);
  assert.deepEqual(current('/decisions'), ['Current decisions']);
  assert.deepEqual(current('/labels'), ['Topics and tags']);
  assert.deepEqual(current('/labels/abc'), ['Topics and tags']);
  assert.deepEqual(current('/rules'), ['Rules']);
  assert.deepEqual(current('/ask'), ['Ask POII']);
  assert.deepEqual(current('/ask/0b7a6c1e-2f3d-4a5b-8c9d-0e1f2a3b4c5d'), ['Ask POII']);
  assert.deepEqual(current('/signin'), []);
  // Five ways in on a phone's bottom bar, with More (Search sits in the phone's top bar): ADR-0020 §9 adds Ask POII.
  assert.ok(primaryNav.filter(i => !i.inPhoneHeader).length <= 5, 'at most five ways in on the bottom bar');
});

test('Start stays one step away whatever the opening screen: the menu leads to /start, never to "/"', () => {
  const start = primaryNav.find(i => i.label === 'Start');
  assert.equal(start?.href, '/start');
  assert.ok(primaryNav.some(i => i.href === '/files' && i.short === 'Files'), 'Files and folders is a way in');
  assert.equal(openingRedirect('files'), '/files');
  assert.equal(openingRedirect('start'), null);
  // Ask POII (ADR-0020 §9) opens /ask; anything unknown or a setting that could not be read opens on Start.
  assert.equal(openingRedirect('ask'), '/ask');
  assert.equal(openingRedirect('somewhere'), null);
  assert.equal(openingRedirect(undefined), null);
});

test('the sign-in and invitation pages show no menu; every other page does', () => {
  for (const path of ['/signin', '/signin/accesslobby/signed-out', '/invitations/poii_inv_x', '/s/poii_shr_x']) assert.equal(showsMenu(path), false, path);
  for (const path of ['/', '/start', '/signing', '/files', '/tokens', '/account', '/settings/people', '/invitations', '/sharing', '/sources', '/search', '/s']) {
    assert.equal(showsMenu(path), true, path);
  }
});

test('each role is offered only the pages it can use: a viewer reads, an approver also imports, the owner has the rest', () => {
  const items = [...primaryNav, ...moreNav, peopleNav, sharingNav, connectorNav];
  const menu = (allowed: Parameters<typeof offered>[1]) => items.filter(i => offered(i, allowed)).map(i => i.label);
  const reading = ['Start', 'Files and folders', 'Waiting for review', 'The current picture', 'Search', 'Sources', 'Current decisions', 'All records', 'Topics and tags', 'Rules', 'Export', 'Glossary'];
  // The capabilities of each role, as apps/api/src/authorization/authorization.ts gives them. Ask POII needs `propose`.
  assert.deepEqual(menu(['read']), reading);
  assert.deepEqual(menu(['read', 'propose', 'confirm']), [...reading.slice(0, 4), 'Ask POII', ...reading.slice(4, 10), 'Import', 'Export', 'Glossary']);
  // ADR-0022: an approver the owner allows AI also finds AI spending, with their own daily limits.
  assert.deepEqual(menu(['read', 'propose', 'confirm', 'ai_execute']), [...reading.slice(0, 4), 'Ask POII', ...reading.slice(4, 10), 'Import', 'Export', 'AI spending', 'Glossary']);
  const owner = menu(['read', 'propose', 'confirm', 'delete', 'ai_execute', 'backup', 'restore', 'manage_tokens', 'manage_people', 'oversee_work', 'manage_organising', 'share', 'manage_caps']);
  // ADR-0015 §13: Assistants only while the connector is on, when /v1/me also offers the owner manage_connectors.
  assert.deepEqual(owner, items.filter(i => i !== connectorNav).map(i => i.label));
  assert.deepEqual(menu(['read', 'propose', 'confirm', 'delete', 'ai_execute', 'backup', 'restore', 'manage_tokens', 'manage_people', 'oversee_work', 'manage_organising', 'share', 'manage_caps', 'manage_connectors']), items.map(i => i.label));
  // Not known (the API did not answer): only the reading pages, as the API fails closed.
  assert.deepEqual(menu([]), reading);
});
