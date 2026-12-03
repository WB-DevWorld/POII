// Who is asking (GET /v1/me), read once per request and shared by the menu and the pages that need it.
import { cache } from 'react';
import type { MeResponse } from '@poii/contracts';
import { apiJson } from './api';

/**
 * The signed-in person or token, or null when nobody is signed in or the API cannot say. Never redirects: the menu
 * and the invitation page use it while nobody is signed in, and a page that needs someone asks with apiTry itself.
 */
export const currentMe = cache(async (): Promise<MeResponse | null> => {
  try {
    return await apiJson<MeResponse>('/v1/me');
  } catch (error) {
    const { unstable_rethrow } = await import('next/navigation');
    unstable_rethrow(error);
    return null;
  }
});
