import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connectorNav, moreNav, peopleNav, settingsNav } from '../src/lib/navigation';
import { SETTINGS_CRUMB, SETTINGS_ROWS, settingsRows } from '../src/lib/settings-page';

// Settings (owner decision 18, 15 Dec 2026): one page gathering AI spending, People, Assistants, Backup and Tokens
// (and the theme, which is on the page itself), each kept at its own address with its menu label.

test('Settings gathers AI spending, People, Assistants, Backup and Tokens, in that order, by their menu labels', () => {
  assert.deepEqual(SETTINGS_ROWS.map(r => r.item.label), ['AI spending', 'People', 'Assistants', 'Backup', 'Tokens']);
  assert.deepEqual(SETTINGS_ROWS.map(r => r.item.href), ['/settings/ai', '/settings/people', '/settings/connector', '/backup', '/tokens']);
  // The very items of the menu: one label per page, whichever way a person comes to it.
  const menu = [...moreNav, peopleNav, connectorNav];
  for (const row of SETTINGS_ROWS) assert.ok(menu.includes(row.item), `${row.item.label} is the menu's own item`);
  for (const row of SETTINGS_ROWS) assert.match(row.line, /^[A-Z].*\.$/, `${row.item.label}: one sentence that says what it is for`);
});

test('Settings lists only the pages a role can use, like the menu; with nothing known, none', () => {
  assert.deepEqual(settingsRows([]).map(r => r.item.label), []);
  assert.deepEqual(settingsRows(['read', 'propose']).map(r => r.item.label), []);
  assert.deepEqual(settingsRows(['read', 'ai_execute']).map(r => r.item.label), ['AI spending']);
  assert.deepEqual(
    settingsRows(['read', 'ai_execute', 'manage_people', 'manage_connectors', 'backup', 'manage_tokens']).map(r => r.item.label),
    ['AI spending', 'People', 'Assistants', 'Backup', 'Tokens'],
  );
});

test('Settings is its own page, first under the person, and every gathered page leads back to it', () => {
  assert.equal(settingsNav.href, '/settings');
  assert.equal(settingsNav.label, 'Settings');
  assert.equal(settingsNav.needs, undefined, 'everyone gets it: the theme is everyone\'s');
  assert.deepEqual(SETTINGS_CRUMB, { href: '/settings', label: 'Settings' });
  const current = (path: string) => settingsNav.current(path, new URLSearchParams());
  assert.equal(current('/settings'), true);
  for (const path of ['/settings/ai', '/settings/people', '/settings/connector', '/account']) assert.equal(current(path), false, path);
});
