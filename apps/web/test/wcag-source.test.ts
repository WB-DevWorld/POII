// WCAG 2.2 AA criteria that are decided by what the web app's code does, not by how a page looks
// (docs/accessibility-audit.md): read from the source under src/, so a change that would break one fails here and
// has to be looked at. Each allowance below names the file and why it is fine; a new use elsewhere fails.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { DEVICE_WIDTHS } from '../src/lib/navigation';

const SRC = join(__dirname, '..', 'src');

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return filesUnder(path);
    return /\.(tsx?|css)$/.test(name) ? [path] : [];
  });
}

const sources = filesUnder(SRC).map(path => ({ file: relative(SRC, path).replace(/\\/g, '/'), text: readFileSync(path, 'utf8') }));

/** Every file (relative to src/) where `pattern` occurs, sorted. */
function where(pattern: RegExp): string[] {
  return sources.filter(s => pattern.test(s.text)).map(s => s.file).sort();
}

test('the source is there to read', () => {
  assert.ok(sources.length > 100, `${sources.length} files under src/`);
});

test('2.5.1 and 2.5.7: nothing is worked by dragging or by a path or a gesture', () => {
  // Marking a passage uses the browser's own text selection (a drag, a double click, or the keys of SelectToMark),
  // and the record form on a source's page takes the passage by its start and end positions: no drag is needed.
  assert.deepEqual(where(/draggable|onDrag|ondrag|['"]drag(start|over|end)?['"]|onDrop|['"]drop['"]|touchmove|onTouchMove|pointermove|onPointerMove|mousemove|onMouseMove|gesture(start|change)/i), []);
});

test('2.5.4: nothing reacts to moving or tilting the device', () => {
  assert.deepEqual(where(/devicemotion|deviceorientation|DeviceMotionEvent|DeviceOrientationEvent/i), []);
});

test('2.5.2: nothing acts on the press of a pointer; only on its release (a click)', () => {
  // SelectToMark: pressing the bar for marking keeps the selection (preventDefault); nothing is done on the press.
  assert.deepEqual(where(/onMouseDown|onPointerDown|onTouchStart|['"](mousedown|pointerdown|touchstart)['"]/), ['components/SelectToMark.tsx']);
});

test('1.4.13: no script shows content on hover or focus', () => {
  // Hover in style sheets is checked in the browser (wcag22.spec.ts). The fields that select their own value on focus
  // (a new link, token or assistant's id and secret, to copy) show nothing new.
  assert.deepEqual(where(/onMouseEnter|onMouseOver|onPointerEnter|onPointerOver|['"](mouseenter|mouseover|pointerenter|pointerover|focusin)['"]/), []);
  assert.deepEqual(where(/onFocus=/), ['app/settings/connector/RegisterForm.tsx', 'app/settings/people/InviteForm.tsx', 'app/sharing/ShareForm.tsx', 'app/tokens/CreateTokenForm.tsx']);
  for (const file of where(/onFocus=/)) {
    assert.match(sources.find(s => s.file === file)!.text, /onFocus=\{e => e\.currentTarget\.select\(\)\}/, `${file}: on focus, only select the value`);
  }
});

test('3.3.8: a password can be pasted and filled in by a password manager, and nothing blocks copying', () => {
  assert.deepEqual(where(/onPaste|onCopy|onCut|addEventListener\(\s*['"](paste|copy|cut)['"]/), []);
  const fields = sources.flatMap(s =>
    Array.from(s.text.matchAll(/<input\b[^>]*?type="password"[^>]*?>/gs), m => ({ file: s.file, tag: m[0] })),
  );
  assert.ok(fields.length >= 5, `${fields.length} password fields`);
  for (const { file, tag } of fields) {
    assert.match(tag, /autoComplete="(current-password|new-password)"/, `${file}: a password field says which password it wants`);
  }
});

test('1.3.5: the fields that ask about the person say what they ask, so a browser can fill them in', () => {
  // The only fields about the person are signing in, and joining from an invitation: a name, a login, a password.
  const fields = sources.flatMap(s =>
    Array.from(s.text.matchAll(/<input\b[^>]*?name="(login|displayName|password|again)"[^>]*?>/gs), m => ({ file: s.file, name: m[1], tag: m[0] })),
  );
  assert.ok(fields.length >= 7, `${fields.length} fields about the person`);
  const wanted: Record<string, RegExp> = {
    login: /autoComplete="username"/,
    displayName: /autoComplete="name"/,
    password: /autoComplete="(current-password|new-password)"/,
    again: /autoComplete="new-password"/,
  };
  for (const { file, name, tag } of fields) assert.match(tag, wanted[name!]!, `${file}: the ${name} field says what it asks`);
});

test('2.1.4: the only single-character keys are the reading view\'s, and they can be turned off', () => {
  // SelectToMark reads the arrow keys, Home, End, Tab and Escape, on the text only: none is a character key.
  // page-timing only listens (INP). ReaderKeys: J, K, [, ] and ?, with a switch to turn them off. AskMessageField:
  // Enter sends the message, as Send does, and Shift+Enter starts a new line (owner decision 35): Enter is not a
  // character key, and it acts only in the field that has focus.
  // AppNav: Ctrl K (Cmd K) moves to "Search or jump to" in the menu: it needs a modifier too, and it is switched off
  // with the reading view's keys all the same (ADR-0023 §4).
  assert.deepEqual(where(/['"]keydown['"]|onKeyDown|['"]keypress['"]|onKeyPress|['"]keyup['"]|onKeyUp/), [
    'components/AppNav.tsx',
    'components/ReaderKeys.tsx',
    'components/SelectToMark.tsx',
    'components/ai/AskMessageField.tsx',
    'lib/page-timing.ts',
  ]);
  const keys = sources.find(s => s.file === 'components/ReaderKeys.tsx')!.text;
  assert.match(keys, /!singleKeysOn\(\)\) return;/, 'the single keys check the switch first');
  assert.match(keys, /data-testid="reader-single-keys"/, 'the list of keys has the switch');
  const menu = sources.find(s => s.file === 'components/AppNav.tsx')!.text;
  assert.match(menu, /if \(!\(event\.ctrlKey \|\| event\.metaKey\) \|\| event\.key\.toLowerCase\(\) !== 'k' \|\| !shortcutsOn\(\)\) return;/, 'Ctrl K needs Ctrl or Cmd, and checks the switch');
  // The same switch as the reading view's: one setting turns every shortcut off.
  const setting = /const KEYS_SETTING = '([^']+)'/.exec(keys)?.[1];
  assert.ok(setting, 'the reading view names its setting');
  assert.match(menu, new RegExp(`const SHORTCUTS_SETTING = '${setting}'`), "the menu reads the reading view's setting");
});

test("2.5.1, 2.5.7 and 1.4.13: the menu opens by a button and closes by a button, never by a swipe or on hover; the rail's icons carry words", () => {
  // The drawer is a native popover (ADR-0023 §2): its button opens it, "Close the menu", Escape and a tap beside it
  // close it, with no script. No drag, touch or pointer listener anywhere in src/ (the tests above), so no swipe.
  const menu = sources.find(s => s.file === 'components/AppNav.tsx')!.text;
  assert.match(menu, /<button[^>]*popoverTarget=\{MENU_ID\}[^>]*data-testid="menu-open"/, 'the menu button opens the menu by itself');
  assert.match(menu, /<div[^>]*id=\{MENU_ID\} popover="auto"/, 'the menu is a native popover');
  assert.match(menu, /<button[^>]*popoverTarget=\{MENU_ID\} popoverTargetAction="hide"[^>]*>\s*<Icon name="close" \/>\s*<span className="visually-hidden">\{menuWords\.close\}<\/span>/, 'the drawer has its own button to close it');
  // Script never opens the drawer on its own: only on Ctrl K, a press the person makes.
  assert.equal(menu.match(/showPopover\(\)/g)?.length, 1, 'the one scripted opening is Ctrl K');
  // Every link shows its words: the full label, or on the rail a short word under the icon, with the full label as
  // the link's name. No item is an icon alone, and nothing shows a name only on hover.
  assert.match(menu, /<span className="nav-label">\{item\.label\}<\/span>\s*\{short \? <span className="nav-short" aria-hidden="true">\{item\.short\}<\/span> : null\}/, 'a menu link carries its label and its short word');
  const css = sources.find(s => s.file === 'app/globals.css')!.text;
  const [tablet, desktop] = [DEVICE_WIDTHS.tablet / 16, DEVICE_WIDTHS.desktop / 16];
  const railStart = css.indexOf(`@media (${tablet}em <= width < ${desktop}em)`);
  assert.notEqual(railStart, -1, 'the rail has its media query, at the widths of lib/navigation');
  const rail = css.slice(railStart, css.indexOf(`@media (width >= ${desktop}em)`, railStart));
  assert.match(rail, /\.menu-open \.nav-short, \.menu:not\(:popover-open\) \.nav-short \{ display: block;/, 'the rail shows the short word under each icon');
  assert.doesNotMatch(css.slice(css.indexOf('----- 4 navigation'), css.indexOf('----- 5 components')), /:hover/, 'nothing in the menu depends on hover');
});

test('3.2.1 and 3.2.2: no change of context on focus or on input; only on a press the person makes', () => {
  // ReaderKeys: a key the person pressed follows a link the page shows. ExportUploader: after the person pressed
  // "Start" and the files arrived, the library opens. AskMessageField: Enter, a press the person makes in the field,
  // sends the form as the Send button does (the line under the box says so); never while an input method is
  // composing, so the Enter that ends a word there sends nothing. FileSendField (ADR-0025 §5): after the person sent
  // the form and the file arrived, the page that waits on its job opens; a file that is not kept as a file is sent on
  // as the form the person sent, with the button they pressed.
  assert.deepEqual(where(/location\.assign|location\.replace|location\.href\s*=|router\.(push|replace)|requestSubmit|\.submit\(\)/), [
    'components/ExportUploader.tsx',
    'components/FileSendField.tsx',
    'components/ReaderKeys.tsx',
    'components/ai/AskMessageField.tsx',
  ]);
  const field = sources.find(src => src.file === 'components/ai/AskMessageField.tsx')!.text;
  assert.match(field, /if \(!enterSends\(\{ key, shiftKey, altKey, isComposing, keyCode \}\)\) return;/, 'the field sends only on the press enterSends allows');
  assert.deepEqual(where(/http-equiv/i), []);
});

test('1.2 and 2.2.2: no sound, video or content that moves, blinks or scrolls by itself', () => {
  assert.deepEqual(where(/<video|<audio|<iframe|<embed|<object\b|autoPlay|<marquee|<blink/), []);
  assert.deepEqual(where(/infinite/), []);
});

test('2.2.1: nothing on a timer hides content or ends a session', () => {
  // Polling a job, a short wait between upload retries (the recorder's too), keeping a typed draft, waiting for a selection to settle,
  // and giving up on a slow answer from the API (the person can send again): none takes anything away. Ask POII's
  // send waits a short while for the answer before showing the chat; the chat shows the turn either way. A file brought in
  // (ADR-0025): a short wait between an upload's retries and while the API puts it together, and the original's download
  // gives up on a slow API.
  assert.deepEqual(where(/setTimeout|setInterval/), [
    'app/ask/actions.ts',
    'app/backup/BackupJob.tsx',
    'app/backup/RestoreForm.tsx',
    'app/backup/files/[id]/route.ts',
    'app/labels/topics.ttl/route.ts',
    'app/meetings/record/Recorder.tsx',
    'app/offline/DraftForm.tsx',
    'app/settings/audit/export/route.ts',
    'app/sources/[id]/original/route.ts',
    'components/ExportUploader.tsx',
    'components/FileSendField.tsx',
    'components/JobWatcher.tsx',
    'components/SpanPicker.tsx',
    'lib/error-tracking.ts',
    'lib/file-bring-in.ts',
  ]);
});
