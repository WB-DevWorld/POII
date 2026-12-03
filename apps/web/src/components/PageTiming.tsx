'use client';

// Real-user page timing (ADR-0015 Targets, page speed): starts lib/page-timing's collector once the page has hydrated,
// and tells it when the address changes inside the app. The root layout renders it only on pages with the menu, that
// is for a signed-in person. Renders nothing; without JavaScript nothing happens.
import { usePathname } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { startPageTiming, type PageTimingCollector } from '@/lib/page-timing';

export function PageTiming() {
  const pathname = usePathname();
  const collector = useRef<PageTimingCollector | null>(null);

  useEffect(() => {
    try {
      collector.current = startPageTiming(window);
    } catch {
      collector.current = null; // Timing is never worth an error on the page.
    }
    return () => {
      collector.current?.stop();
      collector.current = null;
    };
  }, []);

  useEffect(() => {
    if (pathname) collector.current?.navigated(pathname);
  }, [pathname]);

  return null;
}
