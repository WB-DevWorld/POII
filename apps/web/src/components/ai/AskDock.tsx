'use client';

// A chat's message box on a phone (ADR-0023 §2, "the docked message box"). The docking itself is the stylesheet's
// (app/ask/[id]/chat.module.css, only while scripting is on). This adds what a stylesheet cannot do: with the on-screen
// keyboard open, the box sits on top of the keyboard, not under it. Browsers shrink only the visual viewport for a
// keyboard, so a box fixed to the foot of the window would stay behind it. The keyboard's height goes into one custom
// property on the document element, set through the style object (the Content-Security-Policy allows that; it forbids
// style attributes in markup, and none is written into the page). It draws nothing. Without JavaScript the box is not
// docked at all: it sits at the end of the chat.
import { useEffect } from 'react';

const PROPERTY = '--ask-keyboard';
/** Under this many pixels the visual viewport's change is a browser bar, not a keyboard. */
const KEYBOARD_MIN_PX = 120;

/** How much of the layout viewport the keyboard covers, in CSS pixels; 0 while zoomed in, or for a browser bar. */
export function keyboardCover(v: { layoutHeight: number; height: number; offsetTop: number; scale: number }): number {
  if (![v.layoutHeight, v.height, v.offsetTop, v.scale].every(Number.isFinite) || Math.abs(v.scale - 1) > 0.01) return 0;
  const covered = Math.round(v.layoutHeight - v.height - v.offsetTop);
  return covered >= KEYBOARD_MIN_PX ? covered : 0;
}

export function AskDock() {
  useEffect(() => {
    const root = document.documentElement;
    const viewport = window.visualViewport;
    if (!viewport) return;
    const clear = () => {
      root.style.removeProperty(PROPERTY);
      if (!root.getAttribute('style')) root.removeAttribute('style');
    };
    const follow = () => {
      const cover = keyboardCover({ layoutHeight: window.innerHeight, height: viewport.height, offsetTop: viewport.offsetTop, scale: viewport.scale });
      if (cover > 0) root.style.setProperty(PROPERTY, `${cover}px`);
      else clear();
    };
    viewport.addEventListener('resize', follow);
    viewport.addEventListener('scroll', follow);
    follow();
    return () => {
      viewport.removeEventListener('resize', follow);
      viewport.removeEventListener('scroll', follow);
      clear();
    };
  }, []);
  return null;
}
