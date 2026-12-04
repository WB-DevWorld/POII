'use client';

// The errors target (ADR-0015 Targets): starts lib/error-tracking-counts-browser's counts once the page has hydrated,
// and tells them when the address changes inside the app. The root layout renders it only on pages with the menu,
// that is for a signed-in person, next to PageTiming. Renders nothing; without JavaScript nothing happens.
import { usePathname } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { startErrorCounts, type ErrorCounts as Counts } from '@/lib/error-tracking-counts-browser';

export function ErrorCounts() {
  const pathname = usePathname();
  const counts = useRef<Counts | null>(null);

  useEffect(() => {
    try {
      counts.current = startErrorCounts(window);
    } catch {
      counts.current = null; // Counting is never worth an error on the page.
    }
    return () => {
      counts.current?.stop();
      counts.current = null;
    };
  }, []);

  useEffect(() => {
    if (pathname) counts.current?.navigated(pathname);
  }, [pathname]);

  return null;
}
