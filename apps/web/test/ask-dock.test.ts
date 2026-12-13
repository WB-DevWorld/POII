import assert from 'node:assert/strict';
import { test } from 'node:test';
import { keyboardCover } from '../src/components/ai/AskDock';

// ADR-0023 §2: a chat's message box docked on a phone sits on top of the on-screen keyboard. How much of the window the
// keyboard covers, from the visual viewport (components/ai/AskDock.tsx).

test('the keyboard covers what the visual viewport lost at the foot of the window', () => {
  assert.equal(keyboardCover({ layoutHeight: 740, height: 400, offsetTop: 0, scale: 1 }), 340);
  assert.equal(keyboardCover({ layoutHeight: 740, height: 400, offsetTop: 40, scale: 1 }), 300, 'the page scrolled inside the visual viewport');
});

test('a browser bar, zooming in or a value that is not a number is no keyboard', () => {
  assert.equal(keyboardCover({ layoutHeight: 740, height: 684, offsetTop: 0, scale: 1 }), 0, 'a bar under 120 px');
  assert.equal(keyboardCover({ layoutHeight: 740, height: 300, offsetTop: 0, scale: 2 }), 0, 'zoomed in');
  assert.equal(keyboardCover({ layoutHeight: Number.NaN, height: 300, offsetTop: 0, scale: 1 }), 0);
  assert.equal(keyboardCover({ layoutHeight: 740, height: 800, offsetTop: 0, scale: 1 }), 0);
});
