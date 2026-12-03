'use client';

import { useEffect } from 'react';
import { clearDevice } from '@/lib/offline-device';

// Rendered on the sign-in page (ADR-0015 §10: nothing remains after sign-out). Every sign-out ends there, and so does
// an expired session, or someone else about to sign in: the copies kept for reading offline go, whoever kept them.
// One of three layers: the response that ends a sign-out also carries Clear-Site-Data (lib/offline-sign-out.ts), and
// the service worker drops another person's copies on its own (public/sw.js).
export function ClearOfflineStore() {
  useEffect(() => {
    void clearDevice().catch(() => undefined);
  }, []);
  return null;
}
