'use client';

// The page's title in the phone's top bar (ADR-0023 §2: the menu button, the title, New chat). The server sends "POII",
// as the bar says without script; once script runs, the bar takes the words of the page's own heading (the h1 in
// <main>), on every page and after every move to another page within the app. The bar keeps its size, so nothing moves. Hidden from
// assistive technology: the heading itself is just below, and reading it twice says nothing new.
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';

export function TopTitle() {
  const pathname = usePathname();
  const [title, setTitle] = useState<string | null>(null);
  useEffect(() => {
    const heading = document.querySelector('main h1');
    setTitle(heading?.textContent?.replace(/\s+/g, ' ').trim() || null);
  }, [pathname]);
  return (
    <p className="top-title" aria-hidden="true" data-testid="top-title">
      {title ?? 'POII'}
    </p>
  );
}
