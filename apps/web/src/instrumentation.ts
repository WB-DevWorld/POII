// Next.js instrumentation (ADR-0015 §8 error tracking). Next calls onRequestError for every server-side error of a
// page, route handler, server action or the proxy. Only the method and Next's route template (`/sources/[id]`) are
// passed on, with the error, to lib/error-tracking.ts, which reports from an allowlist and sends nothing while
// POII_ERROR_TRACKING_DSN is unset. The request's path, query, headers and cookies are never read.
import type { Instrumentation } from 'next';

export async function register(): Promise<void> {
  // At start, so a bad setting is logged once when the server comes up rather than at the first error.
  if (process.env.NEXT_RUNTIME === 'nodejs') (await import('./lib/error-tracking')).webReporter();
}

export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  try {
    const { reportRequestError } = await import('./lib/error-tracking');
    reportRequestError(error, { method: request.method, routePath: context.routePath, routeType: context.routeType });
  } catch {
    // Reporting must never add an error of its own.
  }
};
