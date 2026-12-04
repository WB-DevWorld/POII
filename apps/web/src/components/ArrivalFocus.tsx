'use client';

import { usePathname, useSearchParams } from 'next/navigation';
import { useEffect } from 'react';

// Where focus goes after an action (ADR-0015 Targets: the whole journey works by keyboard alone; WCAG 2.4.3). A form
// sent with JavaScript comes back as a new page that replaces the button that had focus, so focus falls to the page
// itself: the next Tab starts wherever the browser guesses, and a screen reader says nothing about the outcome. This
// puts focus on what the action produced instead: its notice ("Saved for review…"), or a new context pack. Only when
// focus was lost: someone who has already moved on keeps their place. It looks again at every new address, since a
// page that stays (the reading view, confirming one mark after another) keeps this component too. The target needs
// tabIndex={-1}. Without JavaScript the page loads whole and the browser starts from the top (or the address's
// #fragment), as always.
export function ArrivalFocus({ target }: { target: string }) {
  const path = usePathname();
  const query = useSearchParams()?.toString();
  useEffect(() => {
    const active = document.activeElement;
    if (active && active !== document.body && active !== document.documentElement) return;
    document.getElementById(target)?.focus();
  }, [target, path, query]);
  return null;
}
