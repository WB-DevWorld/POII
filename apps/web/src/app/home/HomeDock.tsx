'use client';

// Home's message box on a phone (ADR-0023 §2, "the docked message box"). The docking itself is the stylesheet's
// (home.module.css, only while scripting is on). This adds the two things a stylesheet cannot do:
// - With the on-screen keyboard open, the box sits on top of the keyboard, not under it. Browsers shrink only the
//   visual viewport for a keyboard, and a box fixed to the foot of the window would stay behind it. The keyboard's
//   height goes into one custom property on the document element, set through the style object (the
//   Content-Security-Policy allows that; it forbids style attributes in markup, and none is written into the page).
// - The line on the button that opens "Look in" and "How POII answers" follows what is chosen there.
// It draws nothing. Without JavaScript the box is not docked at all and every choice is in view.
import { useEffect } from 'react';
import { keyboardInset } from '@/lib/home-dock';

const PROPERTY = '--home-keyboard';
/** The most characters of a file's title on the button of the docked box. */
const SCOPE_WORDS = 32;

type Props = {
  /** The id of the element that holds "Look in" and "How POII answers"; its form is the message box. */
  optionsId: string;
};

export function HomeDock({ optionsId }: Props) {
  useEffect(() => {
    const root = document.documentElement;
    const viewport = window.visualViewport;
    const follow = () => {
      if (!viewport) return;
      const inset = keyboardInset({ layoutHeight: window.innerHeight, height: viewport.height, offsetTop: viewport.offsetTop, scale: viewport.scale });
      if (inset > 0) root.style.setProperty(PROPERTY, `${inset}px`);
      else clear();
    };
    const clear = () => {
      root.style.removeProperty(PROPERTY);
      if (!root.getAttribute('style')) root.removeAttribute('style');
    };
    viewport?.addEventListener('resize', follow);
    viewport?.addEventListener('scroll', follow);
    follow();

    const form = document.getElementById(optionsId)?.closest('form') ?? null;
    const say = () => {
      if (!form) return;
      const scope = form.querySelector<HTMLSelectElement>('select[name="scopeSourceId"]');
      const how = form.querySelector<HTMLInputElement>('input[name="how"]:checked');
      const put = (name: string, words: string | null | undefined) => {
        const at = form.querySelector(`[data-summary="${name}"]`);
        const text = words?.replace(/\s+/g, ' ').trim();
        if (at && text) at.textContent = text;
      };
      // A long title is cut short here; the whole of it is in the list this button opens.
      const chosen = scope?.selectedOptions[0]?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
      put('scope', chosen.length > SCOPE_WORDS ? `${chosen.slice(0, SCOPE_WORDS - 1).trimEnd()}…` : chosen);
      put('how', how?.closest('label')?.textContent);
    };
    form?.addEventListener('change', say);
    say();

    return () => {
      viewport?.removeEventListener('resize', follow);
      viewport?.removeEventListener('scroll', follow);
      form?.removeEventListener('change', say);
      clear();
    };
  }, [optionsId]);
  return null;
}
