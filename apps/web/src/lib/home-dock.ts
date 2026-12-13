// The docked message box on a phone (ADR-0023 §2): the one sum its script does, kept apart from lib/home.ts so the
// browser loads no labels with it. Unit-tested in test/home.test.ts.

/**
 * The on-screen keyboard's height, from the visual viewport (ADR-0023 §2, the docked message box): how much of the
 * window's foot the keyboard covers, in CSS pixels. 0 when there is none, when the page is zoomed by pinching (then
 * the visual viewport is smaller for another reason), or when the difference is too small to be a keyboard (a
 * browser's own bar sliding in or out).
 */
export function keyboardInset(v: { layoutHeight: number; height: number; offsetTop: number; scale: number }): number {
  if (!Number.isFinite(v.layoutHeight) || !Number.isFinite(v.height) || !Number.isFinite(v.offsetTop)) return 0;
  if (Math.abs(v.scale - 1) > 0.01) return 0;
  const covered = Math.round(v.layoutHeight - v.height - v.offsetTop);
  return covered >= KEYBOARD_MIN_PX ? covered : 0;
}
/** Under this many pixels the visual viewport's change is a browser bar, not a keyboard. */
export const KEYBOARD_MIN_PX = 120;
