import { cache } from 'react';
import type { VisitResponse } from '@poii/contracts';
import { apiJson } from './api';

/**
 * Notes this page as part of the person's visit (ADR-0015 §3, "what changed since your last visit"), once per
 * request: the root layout calls it for every page, and Start reads the same answer. Never throws and never sends
 * anyone to sign in: signed out, on the sign-in page itself, or with the API away, it is simply null.
 */
export const recordVisit = cache(async (): Promise<VisitResponse | null> => {
  try {
    return await apiJson<VisitResponse>('/v1/me/visit', { method: 'POST', body: {} });
  } catch (error) {
    const { unstable_rethrow } = await import('next/navigation');
    unstable_rethrow(error);
    return null;
  }
});
