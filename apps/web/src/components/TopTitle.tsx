'use client';

// The page's title in the phone's top bar (ADR-0023 §2: the menu button, the title, New chat). Home's is its menu
// label ("Home"), from the address alone, so it shows without script too: Home's own heading is a sentence about what
// POII is for, not a name. Elsewhere the server sends "POII", as the bar says without script; once script runs, the
// bar takes the words of the page's own heading (the h1 in <main>), on every page and after every move to another
// page within the app. Hidden from assistive technology: the heading itself is just below, and reading it twice says
// nothing new.
// The bar never changes height for it (a late font or a long title would move the whole page: fonts.spec.ts): the
// title has room for two lines (globals.css .top-title), which the bar's 44 px buttons already give it. A title that
// needs more, at the person's text size or spacing or once the font arrives, ends after a whole word with "…": the
// page's own heading has it whole. One whose first word alone does not fit is not shown. A ResizeObserver on the words
// decides, so it follows every such change.
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { primaryNav } from '@/lib/navigation';

const home = primaryNav[0]!;

export function TopTitle() {
  const pathname = usePathname();
  const routeLabel = home.current(pathname, new URLSearchParams()) ? home.label : null;
  const [title, setTitle] = useState<string | null>(null);
  const box = useRef<HTMLParagraphElement>(null);
  const words = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (routeLabel) return;
    const heading = document.querySelector('main h1');
    setTitle(heading?.textContent?.replace(/\s+/g, ' ').trim() || null);
  }, [pathname, routeLabel]);
  const full = routeLabel ?? title ?? 'POII';
  useEffect(() => {
    const room = box.current;
    const inside = words.current;
    if (!room || !inside || typeof ResizeObserver === 'undefined') return;
    // Set on the elements themselves, at once, so the bar is right before it is drawn. React writes the words again only
    // when the title changes, and then this runs again.
    const parts = full.split(' ');
    const fits = (count: number) => {
      const text = count === parts.length ? full : `${parts.slice(0, count).join(' ').replace(/[\s,;:.(–-]+$/, '')}…`;
      if (inside.textContent !== text) inside.textContent = text;
      return inside.offsetHeight <= room.clientHeight + 1;
    };
    const fit = () => {
      let count = parts.length;
      if (!fits(count)) {
        // The most words that fit, by halves: `low` always fits, or is the one word tried last.
        let low = 1;
        while (count - low > 1) {
          const middle = Math.floor((low + count) / 2);
          if (fits(middle)) low = middle;
          else count = middle;
        }
        count = low;
      }
      room.toggleAttribute('data-long', !fits(count));
    };
    const watch = new ResizeObserver(fit);
    watch.observe(inside);
    watch.observe(room);
    fit();
    return () => watch.disconnect();
  }, [full]);
  return (
    <p ref={box} className="top-title" aria-hidden="true" data-testid="top-title">
      <span ref={words} className="top-title-words">{full}</span>
    </p>
  );
}
