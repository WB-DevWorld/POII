'use client';

// The page's title in the phone's top bar (ADR-0023 §2: the menu button, the title, New chat). Home's is its menu
// label ("Home"), from the address alone, so it shows without script too: Home's own heading is a sentence about what
// POII is for, not a name. Elsewhere the server sends "POII", as the bar says without script; once script runs, the
// bar takes the words of the page's own heading (the h1 in <main>), on every page and after every move to another
// page within the app. The bar keeps its size, so nothing moves. Hidden from assistive technology: the heading itself
// is just below, and reading it twice says nothing new. A long title takes a second line (globals.css .top-title),
// which the bar holds within the height its 44 px buttons give it.
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { primaryNav } from '@/lib/navigation';

const home = primaryNav[0]!;

export function TopTitle() {
  const pathname = usePathname();
  const routeLabel = home.current(pathname, new URLSearchParams()) ? home.label : null;
  const [title, setTitle] = useState<string | null>(null);
  useEffect(() => {
    if (routeLabel) return;
    const heading = document.querySelector('main h1');
    setTitle(heading?.textContent?.replace(/\s+/g, ' ').trim() || null);
  }, [pathname, routeLabel]);
  return (
    <p className="top-title" aria-hidden="true" data-testid="top-title">
      {routeLabel ?? title ?? 'POII'}
    </p>
  );
}
