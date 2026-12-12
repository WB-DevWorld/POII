// WCAG 2.2 AA criteria that are decided by what the web app's code does, not by how a page looks
// (docs/accessibility-audit.md): read from the source under src/, so a change that would break one fails here and
// has to be looked at. Each allowance below names the file and why it is fine; a new use elsewhere fails.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';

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
  // Ctrl+Enter (Cmd+Enter) sends the message, as Send does: it needs a modifier, so it is not a character key.
  assert.deepEqual(where(/['"]keydown['"]|onKeyDown|['"]keypress['"]|onKeyPress|['"]keyup['"]|onKeyUp/), [
    'components/ReaderKeys.tsx',
    'components/SelectToMark.tsx',
    'components/ai/AskMessageField.tsx',
    'lib/page-timing.ts',
  ]);
  const keys = sources.find(s => s.file === 'components/ReaderKeys.tsx')!.text;
  assert.match(keys, /!singleKeysOn\(\)\) return;/, 'the single keys check the switch first');
  assert.match(keys, /data-testid="reader-single-keys"/, 'the list of keys has the switch');
});

test('3.2.1 and 3.2.2: no change of context on focus or on input; only on a press the person makes', () => {
  // ReaderKeys: a key the person pressed follows a link the page shows. ExportUploader: after the person pressed
  // "Start" and the files arrived, the library opens. AskMessageField: Ctrl+Enter (Cmd+Enter), a press the person
  // makes, sends the form as the Send button does.
  assert.deepEqual(where(/location\.assign|location\.replace|location\.href\s*=|router\.(push|replace)|requestSubmit|\.submit\(\)/), [
    'components/ExportUploader.tsx',
    'components/ReaderKeys.tsx',
    'components/ai/AskMessageField.tsx',
  ]);
  assert.deepEqual(where(/http-equiv/i), []);
});

test('1.2 and 2.2.2: no sound, video or content that moves, blinks or scrolls by itself', () => {
  assert.deepEqual(where(/<video|<audio|<iframe|<embed|<object\b|autoPlay|<marquee|<blink/), []);
  assert.deepEqual(where(/infinite/), []);
});

test('2.2.1: nothing on a timer hides content or ends a session', () => {
  // Polling a job, a short wait between upload retries, keeping a typed draft, waiting for a selection to settle,
  // and giving up on a slow answer from the API (the person can send again): none takes anything away. Ask POII's
  // send waits a short while for the answer before showing the chat; the chat shows the turn either way.
  assert.deepEqual(where(/setTimeout|setInterval/), [
    'app/ask/actions.ts',
    'app/backup/BackupJob.tsx',
    'app/backup/RestoreForm.tsx',
    'app/backup/files/[id]/route.ts',
    'app/labels/topics.ttl/route.ts',
    'app/offline/DraftForm.tsx',
    'components/ExportUploader.tsx',
    'components/JobWatcher.tsx',
    'components/SpanPicker.tsx',
    'lib/error-tracking.ts',
  ]);
});
