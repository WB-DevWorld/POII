'use client';

// The page's title in the phone's top bar (ADR-0023 §2: the menu button, the title, New chat). Home's is its menu
// label ("Home"), from the address alone, so it shows without script too: Home's own heading is a sentence about what
// POII is for, not a name. Elsewhere the server sends "POII", as the bar says without script; once script runs, the
// bar takes the words of the page's own heading (the h1 in <main>), on every page and after every move to another
// page within the app. Hidden from assistive technology: the heading itself is just below, and reading it twice says
// nothing new.
// The bar never changes height for it (a late font or a long title would move the whole page: fonts.spec.ts): the
// title has room for two lines (globals.css .top-title), which the bar's 44 px buttons already give it. A title that
// needs more, at the person's text size or spacing or once the font arrives, is not shown at all rather than cut: the
// page's own heading has it whole. A ResizeObserver on the words decides, so it follows every such change.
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
  useEffect(() => {
    const room = box.current;
    const inside = words.current;
    if (!room || !inside || typeof ResizeObserver === 'undefined') return;
    // Set on the element itself, at once (React does not own this attribute), so the bar is right before it is drawn.
    const fit = () => room.toggleAttribute('data-long', inside.offsetHeight > room.clientHeight + 1);
    const watch = new ResizeObserver(fit);
    watch.observe(inside);
    watch.observe(room);
    fit();
    return () => watch.disconnect();
  }, []);
  return (
    <p ref={box} className="top-title" aria-hidden="true" data-testid="top-title">
      <span ref={words} className="top-title-words">{routeLabel ?? title ?? 'POII'}</span>
    </p>
  );
}
